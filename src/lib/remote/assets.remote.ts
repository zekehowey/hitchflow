// The site's Webflow Assets, read live from Webflow (one request per page of 100).
import { query } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';

interface WebflowAsset {
	id: string;
	contentType?: string;
	size?: number;
	hostedUrl: string;
	originalFileName?: string;
	displayName?: string;
	altText?: string | null;
	createdOn?: string;
}

export const listAssets = query(
	v.object({
		siteId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/)),
		offset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
		images: v.optional(v.boolean(), false)
	}),
	async ({ siteId, offset, images }) => {
		const { site, policy } = await requireSite(siteId);
		const canPick =
			policy.modules.assets ||
			(policy.modules.cms &&
				[policy.cms.default, ...Object.values(policy.cms.collections)].some(
					(r) => r.access === 'edit'
				));
		if (!canPick) error(403, "Your role can't use this site's assets.");
		let page: { assets: WebflowAsset[]; pagination?: { total?: number } };
		try {
			page = await (
				await clientForSite(site)
			).request('GET', `/sites/${encodeURIComponent(site.webflowSiteId)}/assets`, {
				query: { offset, limit: 100 }
			});
		} catch (e) {
			if (e instanceof WebflowApiError && e.isForbidden) {
				error(403, "This site's Webflow token can't read assets. Reconnect it with assets:read.");
			}
			throw e;
		}
		const assets = (page.assets ?? [])
			.filter(
				(a) =>
					!images ||
					(a.contentType ?? '').startsWith('image/') ||
					/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(a.originalFileName ?? '')
			)
			.map((a) => ({
				id: a.id,
				url: a.hostedUrl,
				name: a.displayName ?? a.originalFileName ?? a.id,
				contentType: a.contentType ?? null,
				size: a.size ?? null,
				alt: a.altText ?? null,
				createdOn: a.createdOn ?? null
			}));
		return { assets, total: page.pagination?.total ?? assets.length, offset };
	}
);
