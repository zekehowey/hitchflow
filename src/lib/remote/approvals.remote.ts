// Change requests: changes made by roles whose changes go live "after approval", waiting for
// someone who could make them directly. Approving applies the change with the approver's rights.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, desc, eq, inArray } from 'drizzle-orm';
import * as v from 'valibot';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { recordRevision, changedFields } from '#lib/server/cms/history.js';
import { applyItemAction, createItem, publishLocale, saveItem } from '#lib/server/cms/write.js';
import { findLocale } from '#lib/server/locale-guard.js';
import { isTranslatable } from '#lib/locales.js';
import { writer } from '#lib/server/cms/guard.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';
import { notify } from '#lib/server/notifications.js';
import { sameValue } from '#lib/cms/values.js';
import {
	canCms,
	collectionRule,
	itemFieldModes,
	itemInScope,
	mayApprove,
	requestRight,
	type Policy,
	type ScopedItem
} from '#lib/permissions/policy.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const r = schema.changeRequests;

type Request = schema.ChangeRequest;

/** Fields of the proposal that changed in Webflow (or by someone else) since it was made. */
function staleFields(req: Request, current: Record<string, unknown> | null) {
	if (req.kind !== 'edit' || !current) return [];
	return Object.keys(req.fieldData).filter((k) => !sameValue(current[k], req.base[k]));
}

type Scoped = ScopedItem | null;

/**
 * Whether the person's roles reach the request's item: the item as it is (`item`), or, for a new
 * item (or one that is gone), the item as proposed, created by the requester.
 */
function reaches(policy: Policy, userId: string, req: Request, item: Scoped) {
	const rule = collectionRule(policy, req.collectionId);
	const scoped = item ?? { createdBy: req.requestedBy, fieldData: req.fieldData };
	return policy.modules.cms && rule.access !== 'none' && itemInScope(rule.items, scoped, userId);
}

function canDecide(policy: Policy, userId: string, req: Request, item: Scoped) {
	return (
		mayApprove(policy, req.kind, req.collectionId, Object.keys(req.fieldData)) &&
		reaches(policy, userId, req, item)
	);
}

/** The primary version of requests' items, for their scopes. */
async function scopedItems(reqs: Request[]) {
	const ids = [...new Set(reqs.map((q) => q.itemId).filter((x): x is string => !!x))];
	const rows = ids.length
		? await db()
				.select({
					id: schema.wfItems.id,
					collectionId: schema.wfItems.collectionId,
					createdBy: schema.wfItems.createdBy,
					fieldData: schema.wfItems.fieldData
				})
				.from(schema.wfItems)
				.where(and(inArray(schema.wfItems.id, ids), eq(schema.wfItems.localeId, '')))
		: [];
	return (req: Request): Scoped =>
		rows.find((i) => i.id === req.itemId && i.collectionId === req.collectionId) ?? null;
}

async function requireRequest(siteId: string, requestId: string) {
	const access = await requireSite(siteId);
	const req = await db()
		.select()
		.from(r)
		.where(and(eq(r.id, requestId), eq(r.siteId, siteId)))
		.get();
	if (!req) error(404, 'Request not found.');
	const mine = req.requestedBy === access.user.id;
	const item = (await scopedItems([req]))(req);
	const { policy, user } = access;
	if (
		!mine &&
		!(canCms(policy, 'view', req.collectionId).ok && reaches(policy, user.id, req, item))
	) {
		error(404, 'Request not found.');
	}
	return { ...access, req, mine, item, decide: canDecide(policy, user.id, req, item) };
}

/** The item as it is now: the primary version, or a translation's for `localeId`. */
async function currentItem(collectionId: string, itemId: string | null, localeId = '') {
	if (!itemId) return null;
	return (
		(await db()
			.select({ fieldData: schema.wfItems.fieldData, name: schema.wfItems.name })
			.from(schema.wfItems)
			.where(
				and(
					eq(schema.wfItems.collectionId, collectionId),
					eq(schema.wfItems.id, itemId),
					eq(schema.wfItems.localeId, localeId)
				)
			)
			.get()) ?? null
	);
}

export const listRequests = query(
	v.object({
		siteId: Id,
		status: v.optional(v.picklist(['pending', 'approved', 'rejected', 'withdrawn']), 'pending')
	}),
	async ({ siteId, status }) => {
		const { user, policy } = await requireSite(siteId);
		const rows = await db()
			.select({
				req: r,
				requester: schema.users.name,
				collection: schema.wfCollections.displayName
			})
			.from(r)
			.leftJoin(schema.users, eq(schema.users.id, r.requestedBy))
			.leftJoin(schema.wfCollections, eq(schema.wfCollections.id, r.collectionId))
			.where(and(eq(r.siteId, siteId), eq(r.status, status)))
			.orderBy(desc(r.createdAt))
			.limit(200);
		const scoped = await scopedItems(rows.map((x) => x.req));
		const decides = (req: Request) => canDecide(policy, user.id, req, scoped(req));
		const visible = rows.filter(({ req }) => req.requestedBy === user.id || decides(req));
		const items = visible.length
			? await db()
					.select({
						id: schema.wfItems.id,
						collectionId: schema.wfItems.collectionId,
						localeId: schema.wfItems.localeId,
						fieldData: schema.wfItems.fieldData
					})
					.from(schema.wfItems)
					.where(
						inArray(
							schema.wfItems.id,
							visible.map((v) => v.req.itemId).filter((x): x is string => !!x)
						)
					)
			: [];
		return visible.map(({ req, requester, collection }) => {
			const current =
				items.find(
					(i) =>
						i.id === req.itemId &&
						i.collectionId === req.collectionId &&
						i.localeId === req.localeId
				)?.fieldData ?? null;
			return {
				id: req.id,
				kind: req.kind,
				itemId: req.itemId,
				itemName: req.itemName,
				collectionId: req.collectionId,
				collection: collection ?? 'Collection',
				requester: requester ?? 'Someone',
				fields: Object.keys(req.fieldData).length,
				/** A change to a translation rather than the primary language. */
				translation: !!req.localeId,
				stale: staleFields(req, current).length > 0,
				mine: req.requestedBy === user.id,
				canDecide: decides(req),
				note: req.note,
				createdAt: req.createdAt.toISOString(),
				decidedAt: req.decidedAt?.toISOString() ?? null
			};
		});
	}
);

/** For the sidebar badge: requests this person can decide, plus their own still pending. */
export const approvalsSummary = query(Id, async (siteId) => {
	const { user, policy } = await requireSite(siteId);
	const pending = await db()
		.select()
		.from(r)
		.where(and(eq(r.siteId, siteId), eq(r.status, 'pending')));
	const scoped = await scopedItems(pending);
	return {
		toDecide: pending.filter((req) => canDecide(policy, user.id, req, scoped(req))).length,
		mine: pending.filter((req) => req.requestedBy === user.id).length
	};
});

/** Pending requests for one item, for the banner on its page. */
export const itemRequests = query(
	v.object({ siteId: Id, collectionId: Id, itemId: Id }),
	async ({ siteId, collectionId, itemId }) => {
		const { user, policy } = await requireSite(siteId);
		const rows = await db()
			.select({ req: r, requester: schema.users.name })
			.from(r)
			.leftJoin(schema.users, eq(schema.users.id, r.requestedBy))
			.where(
				and(
					eq(r.siteId, siteId),
					eq(r.collectionId, collectionId),
					eq(r.itemId, itemId),
					eq(r.status, 'pending')
				)
			)
			.orderBy(desc(r.createdAt));
		const scoped = await scopedItems(rows.map((x) => x.req));
		const decides = (req: Request) => canDecide(policy, user.id, req, scoped(req));
		return rows
			.filter(({ req }) => req.requestedBy === user.id || decides(req))
			.map(({ req, requester }) => ({
				id: req.id,
				kind: req.kind,
				requester: requester ?? 'Someone',
				mine: req.requestedBy === user.id,
				canDecide: decides(req),
				fields: Object.keys(req.fieldData),
				createdAt: req.createdAt.toISOString()
			}));
	}
);

export const getRequest = query(
	v.object({ siteId: Id, requestId: Id }),
	async ({ siteId, requestId }) => {
		const { req, mine, policy, site, user, item, decide } = await requireRequest(siteId, requestId);
		const collection = await db()
			.select()
			.from(schema.wfCollections)
			.where(eq(schema.wfCollections.id, req.collectionId))
			.get();
		const current = await currentItem(req.collectionId, req.itemId, req.localeId);
		const language = req.localeId
			? await findLocale(site, { cmsLocaleId: req.localeId })
					.then(({ locale }) => locale)
					.catch(() => null)
			: null;
		const requester = req.requestedBy
			? await db()
					.select({ name: schema.users.name })
					.from(schema.users)
					.where(eq(schema.users.id, req.requestedBy))
					.get()
			: null;
		const decider = req.decidedBy
			? await db()
					.select({ name: schema.users.name })
					.from(schema.users)
					.where(eq(schema.users.id, req.decidedBy))
					.get()
			: null;
		// The fields this person may see on the item (the requester: the ones they proposed).
		const slugs = Object.keys(req.fieldData);
		const modes = itemFieldModes(
			policy,
			req.collectionId,
			slugs,
			item ?? { createdBy: req.requestedBy, fieldData: req.fieldData },
			user.id
		);
		const fields = (collection?.fields ?? []).filter(
			(f) => f.slug in req.fieldData && (mine || modes[f.slug] !== 'hidden')
		);
		const shown = <T>(values: Record<string, T>) =>
			Object.fromEntries(
				fields.filter((f) => f.slug in values).map((f) => [f.slug, values[f.slug]])
			);
		return {
			id: req.id,
			kind: req.kind,
			status: req.status,
			itemId: req.itemId,
			itemName: req.itemName,
			collectionId: req.collectionId,
			collection: collection?.displayName ?? 'Collection',
			/** The translation this changes ("French"), or null for the primary language. */
			language: req.localeId ? (language?.displayName ?? 'Another language') : null,
			/** Its tag ("fr"), to link to the translation; null for the primary or an unknown one. */
			languageTag: language?.tag ?? null,
			fields,
			proposed: shown(req.fieldData),
			base: shown(req.base),
			current: current ? shown(current.fieldData) : null,
			stale: staleFields(req, current?.fieldData ?? null).filter((slug) =>
				fields.some((f) => f.slug === slug)
			),
			itemGone: !!req.itemId && !current,
			requester: requester?.name ?? 'Someone',
			decider: decider?.name ?? null,
			note: req.note,
			mine,
			canDecide: req.status === 'pending' && decide,
			createdAt: req.createdAt.toISOString(),
			decidedAt: req.decidedAt?.toISOString() ?? null
		};
	}
);

function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isForbidden) error(403, "This site's Webflow token can't write to the CMS.");
		error(e.status >= 500 ? 502 : 400, `Webflow said: ${e.message}`);
	}
	throw e;
}

async function decided(
	siteId: string,
	req: Request,
	by: string,
	status: Request['status'],
	note: string | null
) {
	await db()
		.update(r)
		.set({ status, decidedBy: by, decidedAt: new Date(), note })
		.where(eq(r.id, req.id));
	await publish(`site:${siteId}`, [topics.approvals(siteId)], by);
	if ((status === 'approved' || status === 'rejected') && req.requestedBy) {
		const decider = await db()
			.select({ name: schema.users.name })
			.from(schema.users)
			.where(eq(schema.users.id, by))
			.get();
		await notify(db(), {
			userIds: [req.requestedBy],
			kind: 'approval_decided',
			siteId,
			title: `${decider?.name ?? 'Someone'} ${status} your change to “${req.itemName}”`,
			body: note,
			href: `/s/${siteId}/approvals/${req.id}`,
			actorId: by,
			origin: getRequestEvent().url.origin
		});
	}
	void listRequests({ siteId, status: 'pending' }).refresh();
	void getRequest({ siteId, requestId: req.id }).refresh();
}

export const approveRequest = command(
	v.object({
		siteId: Id,
		requestId: Id,
		/** Approver's edits to the proposed values ("edit, then approve"). */
		fieldData: v.optional(
			v.record(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,100}$/)), v.unknown())
		),
		/** Publish straight away instead of queueing for the next site publish. */
		publishNow: v.optional(v.boolean(), false)
	}),
	async ({ siteId, requestId, fieldData: edited, publishNow }) => {
		const { req, user, policy } = await requireRequest(siteId, requestId);
		if (req.status !== 'pending') error(400, 'This request was already decided.');
		const fieldData = edited ? { ...req.fieldData, ...edited } : req.fieldData;
		if (!mayApprove(policy, req.kind, req.collectionId, Object.keys(fieldData))) {
			error(403, "Your role can't approve this change.");
		}
		// The approver makes the change, so one of their roles must allow all of it directly: the
		// action (and publishing, to publish now), the item, the fields, their formatting, and the
		// request's language.
		const before =
			req.kind === 'edit'
				? ((await currentItem(req.collectionId, req.itemId, req.localeId))?.fieldData ?? {})
				: {};
		const need = requestRight(req.kind);
		const { client, way, collection } = await writer(
			siteId,
			req.collectionId,
			publishNow && need !== 'publish' ? [need, 'publish'] : need,
			req.localeId ? { cmsLocaleId: req.localeId } : {},
			{
				itemIds: req.itemId ? [req.itemId] : [],
				...(req.kind === 'edit' || req.kind === 'create' ? { fieldData, base: before } : {}),
				live: true,
				// The item counts as the requester's, so the approver's own limit doesn't apply.
				limits: false
			}
		);
		if (req.localeId) {
			// Only text differs between languages: an approver's edits can't add other fields.
			const same = collection.fields.filter((f) => f.slug in fieldData && !isTranslatable(f));
			if (same.length) {
				error(400, `${same.map((f) => f.displayName).join(', ')} can't differ between languages.`);
			}
		}
		// Approving queues the change for the next publish only if the approver may publish;
		// otherwise a new item is a draft and a changed one keeps its draft state.
		const mayQueue = canCms(way, 'publish', req.collectionId).ok;
		const { db: database } = getRequestEvent().locals;
		let itemId = req.itemId;
		try {
			if (req.kind === 'edit') {
				const current = await currentItem(req.collectionId, req.itemId, req.localeId);
				if (!current) error(400, 'This item no longer exists.');
				const base = Object.fromEntries(
					Object.keys(fieldData).map((k) => [k, current.fieldData[k] ?? null])
				);
				const result = await saveItem(database, client, {
					siteId,
					collectionId: req.collectionId,
					itemId: req.itemId!,
					fieldData,
					base,
					// The approver saw the current values in the comparison.
					force: Object.keys(fieldData),
					isDraft: mayQueue ? false : undefined,
					cmsLocaleId: req.localeId
				});
				if (!result.ok) error(400, 'This item no longer exists.');
				const diff = changedFields(
					Object.fromEntries(
						Object.keys(fieldData).map((k) => [k, result.previous.fieldData?.[k] ?? null])
					),
					Object.fromEntries(
						Object.keys(fieldData).map((k) => [k, result.item.fieldData?.[k] ?? null])
					)
				);
				if (diff) {
					await recordRevision(database, {
						siteId,
						collectionId: req.collectionId,
						itemId: req.itemId!,
						actorUserId: req.requestedBy,
						kind: 'edit',
						requestId: req.id,
						...(req.localeId ? { localeId: req.localeId } : {}),
						...diff
					});
				}
			} else if (req.kind === 'create') {
				const item = await createItem(database, client, {
					siteId,
					collectionId: req.collectionId,
					fieldData,
					isDraft: !mayQueue,
					createdBy: req.requestedBy ?? undefined
				});
				itemId = item.id;
				await recordRevision(database, {
					siteId,
					collectionId: req.collectionId,
					itemId: item.id,
					actorUserId: req.requestedBy,
					kind: 'create',
					requestId: req.id,
					after: fieldData
				});
			} else {
				const { errors } = await applyItemAction(database, client, {
					siteId,
					collectionId: req.collectionId,
					itemIds: [req.itemId!],
					action: req.kind
				});
				if (errors.length) error(400, errors.join(' '));
				await recordRevision(database, {
					siteId,
					collectionId: req.collectionId,
					itemId: req.itemId!,
					actorUserId: req.requestedBy,
					kind: req.kind,
					requestId: req.id
				});
			}
			if (
				publishNow &&
				itemId &&
				req.kind !== 'delete' &&
				req.kind !== 'publish' &&
				req.kind !== 'unpublish'
			) {
				if (req.localeId) {
					await publishLocale(database, client, {
						siteId,
						collectionId: req.collectionId,
						itemIds: [itemId],
						cmsLocaleId: req.localeId
					});
				} else {
					await applyItemAction(database, client, {
						siteId,
						collectionId: req.collectionId,
						itemIds: [itemId],
						action: 'publish'
					});
				}
			}
		} catch (e) {
			explain(e);
		}
		if (edited) {
			await database.update(r).set({ fieldData, itemId }).where(eq(r.id, req.id));
		} else if (itemId !== req.itemId) {
			await database.update(r).set({ itemId }).where(eq(r.id, req.id));
		}
		await audit(database, {
			actorUserId: user.id,
			action: 'request.approve',
			siteId,
			target: req.id,
			data: { kind: req.kind, item: req.itemName, edited: !!edited }
		});
		await decided(siteId, req, user.id, 'approved', null);
		await publish(
			`site:${siteId}`,
			[topics.cms(siteId), ...(itemId ? [topics.item(siteId, req.collectionId, itemId)] : [])],
			user.id
		);
		return { itemId };
	}
);

export const rejectRequest = command(
	v.object({ siteId: Id, requestId: Id, note: v.pipe(v.string(), v.trim(), v.maxLength(1000)) }),
	async ({ siteId, requestId, note }) => {
		const { req, user, decide } = await requireRequest(siteId, requestId);
		if (req.status !== 'pending') error(400, 'This request was already decided.');
		if (!decide) error(403, "Your role can't decide this request.");
		await audit(db(), {
			actorUserId: user.id,
			action: 'request.reject',
			siteId,
			target: req.id,
			data: { note }
		});
		await decided(siteId, req, user.id, 'rejected', note || null);
	}
);

export const withdrawRequest = command(
	v.object({ siteId: Id, requestId: Id }),
	async ({ siteId, requestId }) => {
		const { req, user, mine } = await requireRequest(siteId, requestId);
		if (!mine) error(403, 'Only the person who asked can withdraw a request.');
		if (req.status !== 'pending') error(400, 'This request was already decided.');
		await audit(db(), { actorUserId: user.id, action: 'request.withdraw', siteId, target: req.id });
		await decided(siteId, req, user.id, 'withdrawn', null);
	}
);
