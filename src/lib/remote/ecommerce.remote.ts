// The shop (Webflow Ecommerce): products and their variants, stock levels, and orders. Read live
// from Webflow. Edits send only what changed with the values they started from, so two people
// editing the same product or order can't silently overwrite each other; stock changes by a
// difference, so sales made meanwhile still count.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError, type WebflowClient } from '#lib/server/webflow/client.js';
import { mayChangeLocale, requireLocale } from '#lib/server/locale-guard.js';
import { productPolicy } from '#lib/permissions/policy.js';
import {
	createProduct,
	fulfillOrder,
	getInventory,
	getOrder,
	getProduct,
	listOrders,
	listProducts,
	refundOrder,
	siteShop,
	skuCollectionId,
	unfulfillOrder,
	updateInventory,
	updateOrder,
	updateProduct,
	updateSku,
	type Inventory,
	type OrderNotes,
	type ProductWithSkus,
	type WebflowOrder
} from '#lib/server/ecommerce/webflow.js';
import {
	parseKey,
	planSave,
	productValues,
	skuImage,
	skuKey,
	stockValue,
	variantLabel
} from '#lib/server/ecommerce/products.js';
import {
	fromPriceInput,
	ORDER_STATUSES,
	PRODUCT_TYPES,
	REFUND_REASONS,
	type RefundReason
} from '#lib/ecommerce.js';
import { topics } from '#lib/realtime/protocol.js';

const SiteId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const WfId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const OrderId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9-]{1,40}$/));
const Page = v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10_000)), 0);
const Values = v.pipe(
	v.record(v.pipe(v.string(), v.maxLength(120)), v.pipe(v.string(), v.maxLength(10_000))),
	v.check((r) => Object.keys(r).length <= 500, 'Too many changes at once.')
);
const PAGE_SIZE = 100;
/** Most variants whose stock is read when a product opens (one Webflow call each). */
const MAX_STOCK_READS = 50;

const db = () => getRequestEvent().locals.db;

type Part = 'products' | 'orders';

/**
 * The shop, for someone whose role allows `level` on `part`; refused when the site has no shop
 * or the token can't read it.
 */
async function requireShop(siteId: string, part: Part, level: 'view' | 'edit' = 'view') {
	const access = await requireSite(siteId);
	const rights = access.policy.ecommerce;
	const words = part === 'products' ? 'the shop’s products' : 'the shop’s orders';
	if (rights[part] === 'none') error(403, `Your role does not include ${words}.`);
	if (level === 'edit' && rights[part] !== 'edit') {
		error(403, `Your role can see ${words} but not change them.`);
	}
	const client = await clientForSite(access.site);
	const shop = await siteShop(db(), access.site, async () => client).catch(explain);
	if (!shop.enabled) {
		if (shop.reason === 'scope') {
			error(
				403,
				"This site's Webflow token can't read Ecommerce. Reconnect it with ecommerce:read and ecommerce:write."
			);
		}
		error(404, 'This site doesn’t have Webflow Ecommerce switched on.');
	}
	return { ...access, client, shop, currency: shop.currency };
}

function rightsOf(policy: Awaited<ReturnType<typeof requireSite>>['policy']) {
	const e = policy.ecommerce;
	return {
		products: e.products !== 'none',
		editProducts: e.products === 'edit',
		stock: e.products !== 'none' && e.stock,
		orders: e.orders !== 'none',
		editOrders: e.orders === 'edit',
		refund: e.orders !== 'none' && e.refunds
	};
}

function explain(e: unknown, what = 'item'): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(
				403,
				"This site's Webflow token can't change the shop. Reconnect it with ecommerce:read and ecommerce:write."
			);
		}
		if (e.code === 'ecommerce_not_enabled') {
			error(404, 'This site doesn’t have Webflow Ecommerce switched on.');
		}
		if (e.status === 404) error(404, `That ${what} is gone from Webflow.`);
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		const details = (e.details ?? [])
			.map((d) =>
				d && typeof d === 'object' ? String((d as { description?: string }).description ?? '') : ''
			)
			.filter(Boolean);
		error(e.status >= 500 ? 502 : 400, `Webflow said: ${[e.message, ...details].join(' — ')}`);
	}
	throw e;
}

// ---- Products ---------------------------------------------------------------------------------

function productRow({ product, skus }: ProductWithSkus) {
	const f = product.fieldData;
	const prices = skus
		.map((s) => s.fieldData.price?.value)
		.filter((x): x is number => typeof x === 'number');
	const main = skus.find((s) => s.id === f['default-sku']) ?? skus[0];
	return {
		id: product.id,
		name: f.name ?? 'Untitled',
		slug: f.slug ?? '',
		state: product.isArchived ? 'archived' : product.isDraft ? 'draft' : 'active',
		type: PRODUCT_TYPES[f['ec-product-type'] ?? ''] ?? null,
		variants: skus.length,
		minPrice: prices.length ? Math.min(...prices) : null,
		maxPrice: prices.length ? Math.max(...prices) : null,
		image: skuImage(main),
		lastUpdated: product.lastUpdated ?? null,
		published: !!product.lastPublished
	};
}

export const shopProducts = query(
	v.object({ siteId: SiteId, page: Page }),
	async ({ siteId, page }) => {
		const { site, client, currency, policy } = await requireShop(siteId, 'products');
		const res = await listProducts(client, site.webflowSiteId, page * PAGE_SIZE, PAGE_SIZE).catch(
			(e: unknown) => explain(e, 'product')
		);
		return {
			currency,
			total: res.total,
			page,
			pageSize: PAGE_SIZE,
			products: res.list.map(productRow),
			rights: {
				...rightsOf(policy),
				canChangeLanguage: await mayChangeLocale({ policy: productPolicy(policy), site })
			}
		};
	}
);

/** Stock per variant; null where Webflow has none to give (or the SKUs collection is unknown). */
async function readStock(
	client: WebflowClient,
	siteId: string,
	webflowSiteId: string,
	skuIds: string[]
): Promise<{ collection: string | null; stock: Record<string, Inventory | null> }> {
	const collection = await skuCollectionId(db(), siteId, client, webflowSiteId).catch(() => null);
	const stock: Record<string, Inventory | null> = {};
	if (!collection) return { collection, stock };
	await Promise.all(
		skuIds.slice(0, MAX_STOCK_READS).map(async (id) => {
			stock[id] = await getInventory(client, collection, id).catch(() => null);
		})
	);
	return { collection, stock };
}

export const shopProduct = query(
	v.object({ siteId: SiteId, productId: WfId }),
	async ({ siteId, productId }) => {
		const access = await requireShop(siteId, 'products');
		const { site, client, currency, policy } = access;
		const current = await getProduct(client, site.webflowSiteId, productId).catch((e: unknown) =>
			explain(e, 'product')
		);
		const { collection, stock } = await readStock(
			client,
			site.id,
			site.webflowSiteId,
			current.skus.map((s) => s.id)
		);
		const p = current.product;
		const rights = rightsOf(policy);
		const canChangeLanguage = await mayChangeLocale({ ...access, policy: productPolicy(policy) });
		return {
			currency,
			product: {
				id: p.id,
				name: p.fieldData.name ?? 'Untitled',
				type: PRODUCT_TYPES[p.fieldData['ec-product-type'] ?? ''] ?? null,
				lastUpdated: p.lastUpdated ?? null,
				lastPublished: p.lastPublished ?? null,
				options: (p.fieldData['sku-properties'] ?? []).map((o) => ({
					name: o.name,
					values: o.enum.map((e) => e.name)
				})),
				defaultSku: p.fieldData['default-sku'] ?? null
			},
			variants: current.skus.map((s) => ({
				id: s.id,
				label: variantLabel(p, s) || s.fieldData.name || 'Default',
				image: skuImage(s),
				subscription: s.fieldData['ec-sku-billing-method'] === 'subscription',
				stockKnown: s.id in stock && stock[s.id] !== null
			})),
			values: productValues(current, currency, stock),
			stockAvailable: !!collection,
			rights: {
				...rights,
				editProducts: rights.editProducts && canChangeLanguage,
				why: !rights.editProducts
					? 'Your role can see products but not change them.'
					: !canChangeLanguage
						? 'Your role can only change translations, not the original product.'
						: null
			}
		};
	}
);

export const saveProduct = command(
	v.object({
		siteId: SiteId,
		productId: WfId,
		values: Values,
		base: Values,
		force: v.optional(v.pipe(v.array(v.pipe(v.string(), v.maxLength(120))), v.maxLength(500)), []),
		publish: v.optional(v.boolean(), false)
	}),
	async ({ siteId, productId, values, base, force, publish: goLive }) => {
		const keys = Object.keys(values);
		const contentKeys = keys.filter((k) => !k.endsWith(':stock'));
		const stockKeys = keys.filter((k) => k.endsWith(':stock'));
		const access = await requireShop(siteId, 'products', contentKeys.length ? 'edit' : 'view');
		const { site, client, currency, user, policy } = access;
		// Product text is in the primary language, which the roles that change products must cover.
		if (contentKeys.length) await requireLocale({ ...access, policy: productPolicy(policy) });
		if (stockKeys.length && !rightsOf(policy).stock) {
			error(403, 'Your role can’t change stock levels.');
		}
		if (!keys.length) return { ok: true as const, stock: {} };

		const current = await getProduct(client, site.webflowSiteId, productId).catch((e: unknown) =>
			explain(e, 'product')
		);
		// Someone else changed a value this person changed too: show theirs, unless kept.
		const now = productValues(current, currency);
		const conflicts = contentKeys
			.filter(
				(k) => !(k in now) || (base[k] !== now[k] && values[k] !== now[k] && !force.includes(k))
			)
			.map((k) => ({ key: k, theirs: now[k] ?? '' }));
		if (conflicts.length) return { ok: false as const, conflicts };

		const planned = planSave(current, values, base, currency);
		if ('problem' in planned) error(400, planned.problem);
		const { plan } = planned;
		const status = goLive ? 'live' : 'staging';
		try {
			if (plan.product) {
				await updateProduct(
					client,
					site.webflowSiteId,
					productId,
					plan.product.fieldData,
					plan.product.flags,
					status
				);
			}
			for (const s of plan.skus) {
				await updateSku(client, site.webflowSiteId, productId, s.skuId, s.fieldData, status);
			}
		} catch (e) {
			explain(e, 'product');
		}
		const stock: Record<string, string> = {};
		if (plan.stock.length) {
			const collection = await skuCollectionId(db(), site.id, client, site.webflowSiteId);
			if (!collection) error(400, 'Webflow didn’t say where this site keeps stock levels.');
			for (const change of plan.stock) {
				const from = /^\d+$/.test(change.from) ? Number(change.from) : null;
				const body =
					change.to === 'unlimited'
						? ({ inventoryType: 'infinite' } as const)
						: from === null
							? ({ inventoryType: 'finite', quantity: change.to } as const)
							: ({ inventoryType: 'finite', updateQuantity: change.to - from } as const);
				const result = await updateInventory(client, collection, change.skuId, body).catch(
					(e: unknown) => explain(e, 'variant')
				);
				stock[skuKey(change.skuId, 'stock')] = stockValue(result);
			}
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'product.update',
			siteId,
			target: productId,
			data: {
				product: current.product.fieldData.name ?? productId,
				fields: keys.map((k) => {
					const at = parseKey(k);
					return at?.kind === 'sku' ? `variant ${at.field}` : k;
				}),
				published: goLive
			}
		});
		await publish(`site:${siteId}`, [topics.shop(siteId)], user.id);
		void shopProduct({ siteId, productId }).refresh();
		return { ok: true as const, stock };
	}
);

export const createShopProduct = command(
	v.object({
		siteId: SiteId,
		name: v.pipe(
			v.string(),
			v.trim(),
			v.minLength(1, 'Give the product a name.'),
			v.maxLength(256)
		),
		price: v.pipe(v.string(), v.maxLength(20)),
		shippable: v.boolean(),
		publish: v.optional(v.boolean(), false)
	}),
	async ({ siteId, name, price, shippable, publish: goLive }) => {
		const access = await requireShop(siteId, 'products', 'edit');
		await requireLocale({ ...access, policy: productPolicy(access.policy) });
		const { site, client, currency, user } = access;
		const minor = fromPriceInput(price, currency);
		if (minor === null) error(400, 'Enter a price like 19.99.');
		const slug =
			name
				.toLowerCase()
				.normalize('NFKD')
				.replace(/[̀-ͯ]/g, '')
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-+|-+$/g, '')
				.slice(0, 80) || 'product';
		const created = await createProduct(
			client,
			site.webflowSiteId,
			{ name, slug, shippable },
			{ name, slug, price: { value: minor, unit: currency ?? 'USD' } },
			goLive ? 'live' : 'staging'
		).catch((e: unknown) => explain(e, 'product'));
		await audit(db(), {
			actorUserId: user.id,
			action: 'product.create',
			siteId,
			target: created.product.id,
			data: { product: name }
		});
		await publish(`site:${siteId}`, [topics.shop(siteId)], user.id);
		return { id: created.product.id };
	}
);

// ---- Orders -----------------------------------------------------------------------------------

const Status = v.optional(v.nullable(v.picklist(ORDER_STATUSES)), null);

function orderRow(o: WebflowOrder) {
	return {
		id: o.orderId,
		status: o.status,
		placed: o.acceptedOn ?? null,
		customer: o.customerInfo?.fullName || o.billingAddress?.addressee || null,
		email: o.customerInfo?.email ?? null,
		items: o.purchasedItemsCount ?? o.purchasedItems?.reduce((n, i) => n + (i.count ?? 0), 0) ?? 0,
		total: o.customerPaid ?? o.totals?.total ?? null,
		shipping: !!o.isShippingRequired
	};
}

export const shopOrders = query(
	v.object({ siteId: SiteId, status: Status, page: Page }),
	async ({ siteId, status, page }) => {
		const { site, client, policy, currency } = await requireShop(siteId, 'orders');
		const res = await listOrders(
			client,
			site.webflowSiteId,
			status,
			page * PAGE_SIZE,
			PAGE_SIZE
		).catch((e: unknown) => explain(e, 'order'));
		return {
			currency,
			total: res.total,
			page,
			pageSize: PAGE_SIZE,
			orders: res.list.map(orderRow),
			rights: rightsOf(policy)
		};
	}
);

const NOTE_KEYS = [
	'comment',
	'shippingProvider',
	'shippingTracking',
	'shippingTrackingURL'
] as const;
type NoteKey = (typeof NOTE_KEYS)[number];
const notesOf = (o: WebflowOrder): Record<NoteKey, string> => ({
	comment: o.comment ?? '',
	shippingProvider: o.shippingProvider ?? '',
	shippingTracking: o.shippingTracking ?? '',
	shippingTrackingURL: o.shippingTrackingURL ?? ''
});

function orderView(o: WebflowOrder) {
	return {
		...orderRow(o),
		orderComment: o.orderComment ?? '',
		fulfilledOn: o.fulfilledOn ?? null,
		refundedOn: o.refundedOn ?? null,
		disputedOn: o.disputedOn ?? null,
		disputeLastStatus: o.disputeLastStatus ?? null,
		refundReason: o.stripeDetails?.refundReason ?? o.paypalDetails?.refundReason ?? null,
		shippingAddress: o.shippingAddress ?? null,
		billingAddress: o.billingAddress ?? null,
		customerDeleted: !!o.isCustomerDeleted,
		payment: o.stripeCard?.last4
			? `${o.stripeCard.brand ?? 'Card'} ending ${o.stripeCard.last4}`
			: o.paymentProcessor
				? o.paymentProcessor.charAt(0).toUpperCase() + o.paymentProcessor.slice(1)
				: null,
		lines: (o.purchasedItems ?? []).map((i) => ({
			productId: i.productId ?? null,
			name: i.productName ?? 'Product',
			variant: i.variantName && i.variantName !== i.productName ? i.variantName : null,
			sku: i.variantSKU ?? null,
			image: i.variantImage?.url ?? null,
			count: i.count ?? 1,
			price: i.variantPrice ?? null,
			total: i.rowTotal ?? null
		})),
		totals: {
			subtotal: o.totals?.subtotal ?? null,
			extras: (o.totals?.extras ?? []).map((x) => ({
				type: x.type ?? null,
				name: x.name ?? x.type ?? 'Extra',
				price: x.price ?? null
			})),
			total: o.totals?.total ?? null,
			paid: o.customerPaid ?? null,
			net: o.netAmount ?? null
		},
		downloads: (o.downloadFiles ?? []).map((f) => ({ name: f.name ?? 'File', url: f.url ?? null })),
		notes: notesOf(o)
	};
}

export const shopOrder = query(
	v.object({ siteId: SiteId, orderId: OrderId }),
	async ({ siteId, orderId }) => {
		const { site, client, policy } = await requireShop(siteId, 'orders');
		const order = await getOrder(client, site.webflowSiteId, orderId).catch((e: unknown) =>
			explain(e, 'order')
		);
		return { order: orderView(order), rights: rightsOf(policy) };
	}
);

const NoteValues = v.object(
	Object.fromEntries(
		NOTE_KEYS.map((k) => [k, v.optional(v.pipe(v.string(), v.maxLength(2000)))])
	) as Record<
		NoteKey,
		v.OptionalSchema<
			v.SchemaWithPipe<
				readonly [v.StringSchema<undefined>, v.MaxLengthAction<string, 2000, undefined>]
			>,
			undefined
		>
	>
);

export const saveOrderNotes = command(
	v.object({
		siteId: SiteId,
		orderId: OrderId,
		values: NoteValues,
		base: NoteValues,
		force: v.optional(v.array(v.picklist(NOTE_KEYS)), [])
	}),
	async ({ siteId, orderId, values, base, force }) => {
		const { site, client, user } = await requireShop(siteId, 'orders', 'edit');
		const url = values.shippingTrackingURL?.trim();
		if (url && !/^https?:\/\/[^\s]+$/i.test(url)) {
			error(400, 'The tracking link must start with https:// or http://.');
		}
		const current = await getOrder(client, site.webflowSiteId, orderId).catch((e: unknown) =>
			explain(e, 'order')
		);
		const now = notesOf(current);
		const changed = NOTE_KEYS.filter((k) => values[k] !== undefined);
		const conflicts = changed
			.filter((k) => base[k] !== now[k] && values[k] !== now[k] && !force.includes(k))
			.map((k) => ({ key: k, theirs: now[k] }));
		if (conflicts.length) return { ok: false as const, conflicts };
		if (!changed.length) return { ok: true as const };
		const body: OrderNotes = {};
		for (const k of changed) body[k] = values[k]!.trim();
		await updateOrder(client, site.webflowSiteId, orderId, body).catch((e: unknown) =>
			explain(e, 'order')
		);
		await audit(db(), {
			actorUserId: user.id,
			action: 'order.update',
			siteId,
			target: orderId,
			data: { fields: changed }
		});
		await publish(`site:${siteId}`, [topics.shop(siteId)], user.id);
		void shopOrder({ siteId, orderId }).refresh();
		return { ok: true as const };
	}
);

export const fulfilShopOrder = command(
	v.object({ siteId: SiteId, orderId: OrderId, fulfilled: v.boolean(), email: v.boolean() }),
	async ({ siteId, orderId, fulfilled, email }) => {
		const { site, client, user } = await requireShop(siteId, 'orders', 'edit');
		await (
			fulfilled
				? fulfillOrder(client, site.webflowSiteId, orderId, email)
				: unfulfillOrder(client, site.webflowSiteId, orderId)
		).catch((e: unknown) => explain(e, 'order'));
		await audit(db(), {
			actorUserId: user.id,
			action: fulfilled ? 'order.fulfill' : 'order.unfulfill',
			siteId,
			target: orderId,
			data: fulfilled ? { emailed: email } : {}
		});
		await publish(`site:${siteId}`, [topics.shop(siteId)], user.id);
		void shopOrder({ siteId, orderId }).refresh();
	}
);

export const refundShopOrder = command(
	v.object({
		siteId: SiteId,
		orderId: OrderId,
		reason: v.picklist(Object.keys(REFUND_REASONS) as RefundReason[]),
		/** The order number typed again, so a refund is never one stray click. */
		confirm: v.string()
	}),
	async ({ siteId, orderId, reason, confirm }) => {
		const { site, client, user, policy } = await requireShop(siteId, 'orders');
		if (!rightsOf(policy).refund) error(403, 'Your role can’t refund orders.');
		if (confirm.trim().replace(/^#/, '').toLowerCase() !== orderId.toLowerCase()) {
			error(400, 'Type the order number to confirm the refund.');
		}
		const order = await getOrder(client, site.webflowSiteId, orderId).catch((e: unknown) =>
			explain(e, 'order')
		);
		if (order.status === 'refunded') error(409, 'This order has already been refunded.');
		await refundOrder(client, site.webflowSiteId, orderId, reason).catch((e: unknown) =>
			explain(e, 'order')
		);
		await audit(db(), {
			actorUserId: user.id,
			action: 'order.refund',
			siteId,
			target: orderId,
			data: { reason, amount: order.customerPaid?.string ?? null }
		});
		await publish(`site:${siteId}`, [topics.shop(siteId)], user.id);
		void shopOrder({ siteId, orderId }).refresh();
	}
);
