// Webflow's Ecommerce API: products and their SKUs (variants), inventory, orders and the site's
// ecommerce settings. Worker-safe, so the sync Workflow can tell whether a site has a shop.
import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { WebflowApiError, type WebflowClient } from '../webflow/client';
import type { OrderStatus, SiteShop } from '../../ecommerce';

type Db = DrizzleD1Database<typeof schema>;

/** Whether a site has a shop rarely changes; re-read it at most this often. */
export const SHOP_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export interface SkuProperty {
	id: string;
	name: string;
	enum: { id: string; name: string; slug?: string }[];
}

export interface WebflowProduct {
	id: string;
	cmsLocaleId?: string;
	lastPublished?: string | null;
	lastUpdated?: string;
	createdOn?: string;
	isArchived?: boolean;
	isDraft?: boolean;
	fieldData: {
		name?: string;
		slug?: string;
		description?: string;
		shippable?: boolean;
		'sku-properties'?: SkuProperty[];
		category?: string[];
		'tax-category'?: string;
		'default-sku'?: string;
		'ec-product-type'?: string;
		[key: string]: unknown;
	};
}

export interface Money {
	value?: number;
	unit?: string;
	currency?: string;
}

export interface WebflowSku {
	id: string;
	cmsLocaleId?: string;
	lastPublished?: string | null;
	lastUpdated?: string;
	createdOn?: string;
	fieldData: {
		name?: string;
		slug?: string;
		price?: Money;
		'compare-at-price'?: Money | null;
		'sku-values'?: Record<string, string>;
		'main-image'?: string | { url?: string } | null;
		sku?: string;
		'ec-sku-billing-method'?: 'one-time' | 'subscription';
		[key: string]: unknown;
	};
}

export interface ProductWithSkus {
	product: WebflowProduct;
	skus: WebflowSku[];
}

export interface Inventory {
	id: string;
	quantity?: number;
	inventoryType: 'infinite' | 'finite';
}

export interface OrderAmount {
	unit?: string;
	value?: string | number;
	string?: string;
}

export interface OrderAddress {
	type?: 'shipping' | 'billing';
	addressee?: string;
	line1?: string;
	line2?: string;
	city?: string;
	state?: string;
	country?: string;
	postalCode?: string;
}

export interface WebflowOrder {
	orderId: string;
	status: OrderStatus;
	comment?: string;
	orderComment?: string;
	acceptedOn?: string | null;
	fulfilledOn?: string | null;
	refundedOn?: string | null;
	disputedOn?: string | null;
	disputeLastStatus?: string | null;
	customerPaid?: OrderAmount;
	netAmount?: OrderAmount;
	shippingAddress?: OrderAddress | null;
	billingAddress?: OrderAddress | null;
	shippingProvider?: string | null;
	shippingTracking?: string | null;
	shippingTrackingURL?: string | null;
	customerInfo?: { fullName?: string; email?: string };
	purchasedItems?: {
		count?: number;
		rowTotal?: OrderAmount;
		productId?: string;
		productName?: string;
		variantId?: string;
		variantName?: string;
		variantSKU?: string;
		variantImage?: { url?: string } | null;
		variantPrice?: OrderAmount;
	}[];
	purchasedItemsCount?: number;
	stripeCard?: { last4?: string; brand?: string; ownerName?: string } | null;
	stripeDetails?: { refundReason?: string | null } | null;
	paypalDetails?: { refundReason?: string } | null;
	paymentProcessor?: string;
	isShippingRequired?: boolean;
	isCustomerDeleted?: boolean;
	totals?: {
		subtotal?: OrderAmount;
		extras?: { type?: string; name?: string; description?: string; price?: OrderAmount }[];
		total?: OrderAmount;
	};
	downloadFiles?: { id?: string; name?: string; url?: string }[];
	customData?: Record<string, unknown>[];
}

export interface Paged<T> {
	list: T[];
	total: number;
	offset: number;
	limit: number;
}

const site = (webflowSiteId: string) => `/sites/${encodeURIComponent(webflowSiteId)}`;

/** Ecommerce isn't switched on for the site (Webflow answers 409 ecommerce_not_enabled). */
export const isShopOff = (e: unknown) =>
	e instanceof WebflowApiError &&
	(e.code === 'ecommerce_not_enabled' || e.status === 409 || e.status === 404);

/** Reads whether the site has a shop from Webflow and keeps it on the site row. */
export async function readShop(
	db: Db,
	siteId: string,
	client: WebflowClient,
	webflowSiteId: string
) {
	let shop: SiteShop;
	try {
		const settings = await client.request<{ defaultCurrency?: string }>(
			'GET',
			`${site(webflowSiteId)}/ecommerce/settings`,
			{ priority: 'background' }
		);
		shop = { enabled: true, currency: settings.defaultCurrency || null };
	} catch (e) {
		if (isShopOff(e)) shop = { enabled: false, currency: null, reason: 'off' };
		else if (e instanceof WebflowApiError && e.isForbidden) {
			shop = { enabled: false, currency: null, reason: 'scope' };
		} else throw e;
	}
	await db
		.update(schema.sites)
		.set({ shopCache: shop, shopAt: new Date() })
		.where(eq(schema.sites.id, siteId));
	return shop;
}

/** The site's shop, re-read when the copy is old (or `fresh`); the copy if Webflow fails. */
export async function siteShop(
	db: Db,
	s: Pick<schema.Site, 'id' | 'webflowSiteId' | 'shopCache' | 'shopAt'>,
	client: () => Promise<WebflowClient>,
	options: { fresh?: boolean } = {}
): Promise<SiteShop> {
	const age = s.shopAt ? Date.now() - s.shopAt.getTime() : Infinity;
	if (s.shopCache && !options.fresh && age < SHOP_MAX_AGE_MS) return s.shopCache;
	try {
		return await readShop(db, s.id, await client(), s.webflowSiteId);
	} catch (e) {
		if (s.shopCache) return s.shopCache;
		throw e;
	}
}

export async function listProducts(
	client: WebflowClient,
	webflowSiteId: string,
	offset: number,
	limit = 100
): Promise<Paged<ProductWithSkus>> {
	const res = await client.request<{
		items?: ProductWithSkus[];
		pagination?: { total?: number; offset?: number; limit?: number };
	}>('GET', `${site(webflowSiteId)}/products`, { query: { offset, limit } });
	return {
		list: res.items ?? [],
		total: res.pagination?.total ?? res.items?.length ?? 0,
		offset: res.pagination?.offset ?? offset,
		limit: res.pagination?.limit ?? limit
	};
}

export const getProduct = (client: WebflowClient, webflowSiteId: string, productId: string) =>
	client.request<ProductWithSkus>(
		'GET',
		`${site(webflowSiteId)}/products/${encodeURIComponent(productId)}`
	);

export type PublishStatus = 'staging' | 'live';

export const updateProduct = (
	client: WebflowClient,
	webflowSiteId: string,
	productId: string,
	fieldData: Partial<WebflowProduct['fieldData']>,
	flags: { isDraft?: boolean; isArchived?: boolean },
	publishStatus: PublishStatus
) =>
	client.request<WebflowProduct>(
		'PATCH',
		`${site(webflowSiteId)}/products/${encodeURIComponent(productId)}`,
		{ body: { publishStatus, product: { ...flags, fieldData } } }
	);

export const updateSku = (
	client: WebflowClient,
	webflowSiteId: string,
	productId: string,
	skuId: string,
	fieldData: Partial<WebflowSku['fieldData']>,
	publishStatus: PublishStatus
) =>
	client.request<WebflowSku>(
		'PATCH',
		`${site(webflowSiteId)}/products/${encodeURIComponent(productId)}/skus/${encodeURIComponent(skuId)}`,
		{ body: { publishStatus, sku: { fieldData } } }
	);

export const createProduct = (
	client: WebflowClient,
	webflowSiteId: string,
	product: Partial<WebflowProduct['fieldData']>,
	sku: Partial<WebflowSku['fieldData']>,
	publishStatus: PublishStatus
) =>
	client.request<ProductWithSkus>('POST', `${site(webflowSiteId)}/products`, {
		body: { publishStatus, product: { fieldData: product }, sku: { fieldData: sku } }
	});

/** The site's SKUs collection (stock levels are addressed through it). */
export async function skuCollectionId(
	db: Db,
	siteId: string,
	client: WebflowClient,
	webflowSiteId: string
): Promise<string | null> {
	const mirrored = await db
		.select({ id: schema.wfCollections.id, slug: schema.wfCollections.slug })
		.from(schema.wfCollections)
		.where(eq(schema.wfCollections.siteId, siteId));
	const hit = mirrored.find((c) => c.slug === 'sku' || c.slug === 'skus');
	if (hit) return hit.id;
	const res = await client.request<{
		collections?: { id: string; slug?: string; displayName?: string }[];
	}>('GET', `${site(webflowSiteId)}/collections`);
	return (
		res.collections?.find((c) => c.slug === 'sku' || c.slug === 'skus' || c.displayName === 'SKUs')
			?.id ?? null
	);
}

export const getInventory = (client: WebflowClient, skuCollection: string, skuId: string) =>
	client.request<Inventory>(
		'GET',
		`/collections/${encodeURIComponent(skuCollection)}/items/${encodeURIComponent(skuId)}/inventory`
	);

/**
 * Changes stock. A finite level changes by a difference rather than to a number, so sales made
 * while someone was editing still count.
 */
export const updateInventory = (
	client: WebflowClient,
	skuCollection: string,
	skuId: string,
	change:
		| { inventoryType: 'infinite' }
		| { inventoryType: 'finite'; updateQuantity: number }
		| { inventoryType: 'finite'; quantity: number }
) =>
	client.request<Inventory>(
		'PATCH',
		`/collections/${encodeURIComponent(skuCollection)}/items/${encodeURIComponent(skuId)}/inventory`,
		{ body: change }
	);

export async function listOrders(
	client: WebflowClient,
	webflowSiteId: string,
	status: OrderStatus | null,
	offset: number,
	limit = 100
): Promise<Paged<WebflowOrder>> {
	const res = await client.request<{
		orders?: WebflowOrder[];
		pagination?: { total?: number; offset?: number; limit?: number };
	}>('GET', `${site(webflowSiteId)}/orders`, {
		query: { offset, limit, ...(status ? { status } : {}) }
	});
	return {
		list: res.orders ?? [],
		total: res.pagination?.total ?? res.orders?.length ?? 0,
		offset: res.pagination?.offset ?? offset,
		limit: res.pagination?.limit ?? limit
	};
}

const orderPath = (webflowSiteId: string, orderId: string) =>
	`${site(webflowSiteId)}/orders/${encodeURIComponent(orderId)}`;

export const getOrder = (client: WebflowClient, webflowSiteId: string, orderId: string) =>
	client.request<WebflowOrder>('GET', orderPath(webflowSiteId, orderId));

export interface OrderNotes {
	comment?: string;
	shippingProvider?: string;
	shippingTracking?: string;
	shippingTrackingURL?: string;
}

export const updateOrder = (
	client: WebflowClient,
	webflowSiteId: string,
	orderId: string,
	notes: OrderNotes
) => client.request<WebflowOrder>('PATCH', orderPath(webflowSiteId, orderId), { body: notes });

export const fulfillOrder = (
	client: WebflowClient,
	webflowSiteId: string,
	orderId: string,
	sendOrderFulfilledEmail: boolean
) =>
	client.request<WebflowOrder>('POST', `${orderPath(webflowSiteId, orderId)}/fulfill`, {
		body: { sendOrderFulfilledEmail }
	});

export const unfulfillOrder = (client: WebflowClient, webflowSiteId: string, orderId: string) =>
	client.request<WebflowOrder>('POST', `${orderPath(webflowSiteId, orderId)}/unfulfill`, {
		body: {}
	});

export const refundOrder = (
	client: WebflowClient,
	webflowSiteId: string,
	orderId: string,
	reason: 'duplicate' | 'fraudulent' | 'requested'
) =>
	client.request<WebflowOrder>('POST', `${orderPath(webflowSiteId, orderId)}/refund`, {
		body: { reason }
	});
