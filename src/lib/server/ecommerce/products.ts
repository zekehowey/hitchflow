// A product and its variants as the editor sees them: every editable value as a string under a
// key, so saves can send only what changed with the value it started from (as the page and CMS
// editors do), and Webflow's current values can be compared key by key.
//
// Keys: name, slug, description, shippable (yes|no), tax, state (active|draft|archived), and per
// variant sku:<id>:name, sku:<id>:price, sku:<id>:compare, sku:<id>:code, sku:<id>:stock
// (a whole number, or "unlimited").
import { fromPriceInput, toPriceInput } from '../../ecommerce';
import type { Inventory, ProductWithSkus, WebflowProduct, WebflowSku } from './webflow';

export const PRODUCT_KEYS = ['name', 'slug', 'description', 'shippable', 'tax', 'state'] as const;
export const SKU_FIELDS = ['name', 'price', 'compare', 'code', 'stock'] as const;
export type SkuField = (typeof SKU_FIELDS)[number];

export const skuKey = (skuId: string, field: SkuField) => `sku:${skuId}:${field}`;

export function parseKey(
	key: string
):
	| { kind: 'product'; field: (typeof PRODUCT_KEYS)[number] }
	| { kind: 'sku'; skuId: string; field: SkuField }
	| null {
	if ((PRODUCT_KEYS as readonly string[]).includes(key)) {
		return { kind: 'product', field: key as (typeof PRODUCT_KEYS)[number] };
	}
	const m = /^sku:([A-Za-z0-9_-]{1,64}):(name|price|compare|code|stock)$/.exec(key);
	return m ? { kind: 'sku', skuId: m[1], field: m[2] as SkuField } : null;
}

const stateOf = (p: WebflowProduct) => (p.isArchived ? 'archived' : p.isDraft ? 'draft' : 'active');

export function stockValue(inv: Inventory | null | undefined): string {
	if (!inv) return '';
	return inv.inventoryType === 'infinite' ? 'unlimited' : String(inv.quantity ?? 0);
}

/** Every editable value. Stock is '' where it couldn't be read. */
export function productValues(
	{ product, skus }: ProductWithSkus,
	currency: string | null,
	inventory: Record<string, Inventory | null> = {}
): Record<string, string> {
	const f = product.fieldData;
	const out: Record<string, string> = {
		name: f.name ?? '',
		slug: f.slug ?? '',
		description: typeof f.description === 'string' ? f.description : '',
		shippable: f.shippable ? 'yes' : 'no',
		tax: f['tax-category'] ?? '',
		state: stateOf(product)
	};
	for (const sku of skus) {
		const s = sku.fieldData;
		out[skuKey(sku.id, 'name')] = s.name ?? '';
		out[skuKey(sku.id, 'price')] = toPriceInput(s.price?.value, currency);
		out[skuKey(sku.id, 'compare')] = toPriceInput(s['compare-at-price']?.value ?? null, currency);
		out[skuKey(sku.id, 'code')] = s.sku ?? '';
		out[skuKey(sku.id, 'stock')] = stockValue(inventory[sku.id]);
	}
	return out;
}

export interface SavePlan {
	/** Product fields to send, or null when none changed. */
	product: {
		fieldData: Partial<WebflowProduct['fieldData']>;
		flags: { isDraft?: boolean; isArchived?: boolean };
	} | null;
	/** Per variant: the fields to send (always with name, slug and price, which Webflow requires). */
	skus: { skuId: string; fieldData: Partial<WebflowSku['fieldData']> }[];
	/** Stock changes: to a number or unlimited, from what the editor started with. */
	stock: { skuId: string; to: number | 'unlimited'; from: string }[];
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * What to send to Webflow for some changed values, or the first problem with them in words.
 * `base` holds the values the editor started from (for stock, which changes by a difference).
 */
export function planSave(
	current: ProductWithSkus,
	changes: Record<string, string>,
	base: Record<string, string>,
	currency: string | null
): { plan: SavePlan } | { problem: string } {
	const plan: SavePlan = { product: null, skus: [], stock: [] };
	const skuById = new Map(current.skus.map((s) => [s.id, s]));
	const skuChanges = new Map<string, Partial<WebflowSku['fieldData']>>();
	const product = (): NonNullable<SavePlan['product']> =>
		(plan.product ??= { fieldData: {}, flags: {} });

	for (const [key, raw] of Object.entries(changes)) {
		const at = parseKey(key);
		if (!at) return { problem: 'Something in this save isn’t a product field.' };
		const value = raw.trim();
		if (at.kind === 'product') {
			switch (at.field) {
				case 'name':
					if (!value) return { problem: 'Give the product a name.' };
					if (value.length > 256) return { problem: 'The name is too long.' };
					product().fieldData.name = value;
					break;
				case 'slug':
					if (!SLUG.test(value)) {
						return { problem: 'Use lowercase letters, numbers and dashes for the address.' };
					}
					product().fieldData.slug = value;
					break;
				case 'description':
					if (raw.length > 10_000) return { problem: 'The description is too long.' };
					product().fieldData.description = raw;
					break;
				case 'shippable':
					if (value !== 'yes' && value !== 'no') return { problem: 'Choose whether it ships.' };
					product().fieldData.shippable = value === 'yes';
					break;
				case 'tax':
					if (!/^[a-z-]{0,40}$/.test(value)) return { problem: 'Choose a tax category.' };
					if (value) product().fieldData['tax-category'] = value;
					break;
				case 'state':
					if (value !== 'active' && value !== 'draft' && value !== 'archived') {
						return { problem: 'Choose whether the product is shown.' };
					}
					product().flags = { isDraft: value === 'draft', isArchived: value === 'archived' };
					break;
			}
			continue;
		}
		const sku = skuById.get(at.skuId);
		if (!sku) return { problem: 'One of these variants is gone from Webflow. Reload the product.' };
		if (at.field === 'stock') {
			if (value === 'unlimited')
				plan.stock.push({ skuId: sku.id, to: 'unlimited', from: base[key] ?? '' });
			else if (/^\d{1,9}$/.test(value)) {
				plan.stock.push({ skuId: sku.id, to: Number(value), from: base[key] ?? '' });
			} else return { problem: 'Stock is a whole number, or unlimited.' };
			continue;
		}
		const fd = skuChanges.get(sku.id) ?? {};
		skuChanges.set(sku.id, fd);
		const unit = sku.fieldData.price?.unit ?? currency ?? 'USD';
		switch (at.field) {
			case 'name':
				if (!value) return { problem: 'Give every variant a name.' };
				fd.name = value;
				break;
			case 'price': {
				const minor = fromPriceInput(value, currency);
				if (minor === null) return { problem: `Enter prices like 19.99.` };
				fd.price = { value: minor, unit };
				break;
			}
			case 'compare': {
				if (!value) {
					fd['compare-at-price'] = null;
					break;
				}
				const minor = fromPriceInput(value, currency);
				if (minor === null)
					return { problem: 'Enter the compare-at price like 24.99, or leave it empty.' };
				fd['compare-at-price'] = { value: minor, unit };
				break;
			}
			case 'code':
				if (value.length > 100) return { problem: 'The SKU code is too long.' };
				fd.sku = value;
				break;
		}
	}
	for (const [skuId, fd] of skuChanges) {
		const now = skuById.get(skuId)!.fieldData;
		plan.skus.push({
			skuId,
			fieldData: {
				name: now.name,
				slug: now.slug,
				price: now.price,
				...fd
			}
		});
	}
	return { plan };
}

/** The variant's options in words, e.g. "Red / Large", from the product's option lists. */
export function variantLabel(product: WebflowProduct, sku: WebflowSku): string {
	const values = sku.fieldData['sku-values'] ?? {};
	const props = product.fieldData['sku-properties'] ?? [];
	const parts = props
		.map((p) => p.enum.find((e) => e.id === values[p.id])?.name)
		.filter((x): x is string => !!x);
	return parts.join(' / ');
}

/** The image URL a variant shows, if any. */
export function skuImage(sku: WebflowSku | undefined): string | null {
	const img = sku?.fieldData['main-image'];
	if (!img) return null;
	if (typeof img === 'string') return img;
	return typeof img.url === 'string' ? img.url : null;
}
