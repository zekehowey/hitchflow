// Webflow Ecommerce for the mock: products with variants (SKUs), stock levels, orders and the
// site's settings. Sites without a shop answer 409 ecommerce_not_enabled, as Webflow does. Shop
// sites also list Products and SKUs collections in the CMS, as Webflow does (the SKUs collection's
// id addresses stock levels).
import type { MockCollection, MockField } from './cms.ts';

type Json = (status: number, body: unknown, headers?: Record<string, string>) => Response;
type Fail = (
	status: number,
	code: string,
	message: string,
	headers?: Record<string, string>
) => Response;

export interface MockShopSite {
	id: string;
	shop?: { currency: string } | null;
}

interface Product {
	id: string;
	siteId: string;
	cmsLocaleId: string;
	createdOn: string;
	lastUpdated: string;
	lastPublished: string | null;
	isDraft: boolean;
	isArchived: boolean;
	fieldData: Record<string, unknown> & { name: string; slug: string };
}
interface Sku {
	id: string;
	productId: string;
	cmsLocaleId: string;
	createdOn: string;
	lastUpdated: string;
	lastPublished: string | null;
	fieldData: Record<string, unknown> & { name: string; slug: string };
}
interface Stock {
	inventoryType: 'infinite' | 'finite';
	quantity: number;
}
type Order = Record<string, unknown> & { orderId: string; siteId: string; status: string };

let counter = 0;
const oid = (prefix: string) => (prefix + (++counter).toString(16).padStart(23, '0')).slice(0, 24);
const day = (i: number) => new Date(Date.UTC(2026, 9, 1) + i * 86_400_000).toISOString();
const slugify = (s: string) =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/(^-|-$)/g, '');
const PHYSICAL = 'ff42fee0113744f693a764e3431a9cc2';
const DIGITAL = 'f22027db68002190aef89a4a2b7ac8a1';
const ADVANCED = 'b6ccc1830db4b1babeb06a9ac5f6dd76';

const field = (slug: string, displayName: string, type: string): MockField => ({
	id: oid('f'),
	slug,
	displayName,
	type,
	isRequired: slug === 'name' || slug === 'slug',
	isEditable: true,
	helpText: null,
	validations: null
});

export function shopOps(
	json: Json,
	fail: Fail,
	sites: MockShopSite[],
	collections: Map<string, MockCollection>,
	notify: (siteId: string, triggerType: string, payload: Record<string, unknown>) => void,
	now: () => number
) {
	const products = new Map<string, Product>();
	const skus = new Map<string, Sku>();
	const stock = new Map<string, Stock>();
	const orders = new Map<string, Order>();
	const skuCollection = new Map<string, string>();
	const currency = new Map<string, string>();

	const money = (value: number, unit: string) => ({
		unit,
		value: String(value),
		string: `${new Intl.NumberFormat('en-US', { style: 'currency', currency: unit }).format(value / 100)} ${unit}`
	});

	for (const site of sites) {
		if (!site.shop) continue;
		const unit = site.shop.currency;
		currency.set(site.id, unit);
		const locale = oid('1');
		const add = (
			name: string,
			options: { type?: string; shippable?: boolean; draft?: boolean; description?: string },
			variants: {
				name: string;
				price: number;
				compare?: number;
				sku: string;
				values?: Record<string, string>;
				stock: Stock;
			}[],
			props: { id: string; name: string; enum: { id: string; name: string; slug: string }[] }[] = []
		) => {
			const id = oid('p');
			const skuIds = variants.map(() => oid('5'));
			products.set(id, {
				id,
				siteId: site.id,
				cmsLocaleId: locale,
				createdOn: day(0),
				lastUpdated: day(5),
				lastPublished: options.draft ? null : day(6),
				isDraft: !!options.draft,
				isArchived: false,
				fieldData: {
					name,
					slug: slugify(name),
					description: options.description ?? `${name}, made with care.`,
					shippable: options.shippable ?? true,
					'sku-properties': props,
					'tax-category': 'standard-taxable',
					'default-sku': skuIds[0],
					'ec-product-type': options.type ?? PHYSICAL
				}
			});
			variants.forEach((v, i) => {
				skus.set(skuIds[i], {
					id: skuIds[i],
					productId: id,
					cmsLocaleId: locale,
					createdOn: day(0),
					lastUpdated: day(5),
					lastPublished: options.draft ? null : day(6),
					fieldData: {
						name: v.name,
						slug: slugify(v.name),
						price: { value: v.price, unit },
						...(v.compare ? { 'compare-at-price': { value: v.compare, unit } } : {}),
						sku: v.sku,
						'sku-values': v.values ?? {},
						'main-image': `https://picsum.photos/seed/${slugify(v.name)}/400/400`,
						'ec-sku-billing-method': 'one-time'
					}
				});
				stock.set(skuIds[i], { ...v.stock });
			});
			return { id, skuIds };
		};
		const finite = (quantity: number): Stock => ({ inventoryType: 'finite', quantity });
		const unlimited: Stock = { inventoryType: 'infinite', quantity: 0 };
		const tote = add('Canvas Tote', {}, [
			{ name: 'Canvas Tote', price: 2400, compare: 3000, sku: 'TOTE-01', stock: finite(12) }
		]);
		const color = {
			id: oid('e'),
			name: 'Color',
			enum: [
				{ id: oid('e'), name: 'Black', slug: 'black' },
				{ id: oid('e'), name: 'White', slug: 'white' }
			]
		};
		const size = {
			id: oid('e'),
			name: 'Size',
			enum: ['S', 'M', 'L'].map((s) => ({ id: oid('e'), name: s, slug: s.toLowerCase() }))
		};
		const tee = add(
			'Logo T-shirt',
			{ type: ADVANCED },
			color.enum.flatMap((c) =>
				size.enum.map((s) => ({
					name: `Logo T-shirt ${c.name} ${s.name}`,
					price: 2800,
					sku: `TEE-${c.slug.slice(0, 3).toUpperCase()}-${s.name}`,
					values: { [color.id]: c.id, [size.id]: s.id },
					stock: c.slug === 'white' && s.name === 'L' ? finite(0) : finite(5 + s.name.length)
				}))
			),
			[color, size]
		);
		add('Gift card', { type: DIGITAL, shippable: false }, [
			{ name: 'Gift card', price: 5000, sku: 'GIFT-50', stock: unlimited }
		]);
		add('Winter poster', { draft: true }, [
			{ name: 'Winter poster', price: 1800, sku: 'POSTER-W', stock: finite(30) }
		]);

		// Collections as Webflow lists them for a shop.
		const productCollection: MockCollection = {
			id: oid('c'),
			siteId: site.id,
			displayName: 'Products',
			singularName: 'Product',
			slug: 'product',
			createdOn: day(0),
			lastUpdated: day(5),
			cmsLocaleId: locale,
			fields: [field('name', 'Name', 'PlainText'), field('slug', 'Slug', 'PlainText')],
			items: []
		};
		const skusCollection: MockCollection = {
			...productCollection,
			id: oid('c'),
			displayName: 'SKUs',
			singularName: 'SKU',
			slug: 'sku',
			fields: [field('name', 'Name', 'PlainText'), field('slug', 'Slug', 'PlainText')],
			items: []
		};
		for (const p of products.values()) {
			if (p.siteId !== site.id) continue;
			productCollection.items.push({
				id: p.id,
				cmsLocaleId: locale,
				createdOn: p.createdOn,
				lastUpdated: p.lastUpdated,
				lastPublished: p.lastPublished,
				isDraft: p.isDraft,
				isArchived: false,
				fieldData: { name: p.fieldData.name, slug: p.fieldData.slug }
			});
		}
		for (const s of skus.values()) {
			if (products.get(s.productId)?.siteId !== site.id) continue;
			skusCollection.items.push({
				id: s.id,
				cmsLocaleId: locale,
				createdOn: s.createdOn,
				lastUpdated: s.lastUpdated,
				lastPublished: s.lastPublished,
				isDraft: false,
				isArchived: false,
				fieldData: { name: s.fieldData.name, slug: s.fieldData.slug }
			});
		}
		collections.set(productCollection.id, productCollection);
		collections.set(skusCollection.id, skusCollection);
		skuCollection.set(site.id, skusCollection.id);

		// Orders, newest first.
		const people = [
			['Ada Lovelace', 'ada@example.com', 'London', 'GB'],
			['Grace Hopper', 'grace@example.com', 'Arlington', 'US'],
			['Alan Kay', 'alan@example.com', 'Boston', 'US'],
			['Margaret Hamilton', 'margaret@example.com', 'Paoli', 'US'],
			['Katherine Johnson', 'katherine@example.com', 'Hampton', 'US'],
			['Edsger Dijkstra', 'edsger@example.com', 'Rotterdam', 'NL'],
			['Barbara Liskov', 'barbara@example.com', 'Los Angeles', 'US'],
			['Tim Berners-Lee', 'tim@example.com', 'Geneva', 'CH']
		];
		const statuses = [
			'unfulfilled',
			'unfulfilled',
			'fulfilled',
			'unfulfilled',
			'refunded',
			'fulfilled',
			'disputed',
			'pending'
		];
		people.forEach(([fullName, email, city, country], i) => {
			const orderId = (0xa1b2c0 + i).toString(16);
			const lines =
				i % 3 === 0
					? [{ sku: tote.skuIds[0], count: 1 }]
					: i % 3 === 1
						? [
								{ sku: tee.skuIds[i % tee.skuIds.length], count: 2 },
								{ sku: tote.skuIds[0], count: 1 }
							]
						: [{ sku: tee.skuIds[(i + 2) % tee.skuIds.length], count: 1 }];
			orders.set(
				orderId,
				makeOrder(site.id, orderId, statuses[i], lines, {
					fullName,
					email,
					city,
					country,
					placed: new Date(now() - (i * 26 + 3) * 3600_000).toISOString()
				})
			);
		});
	}

	function makeOrder(
		siteId: string,
		orderId: string,
		status: string,
		lines: { sku: string; count: number }[],
		who: { fullName: string; email: string; city: string; country: string; placed: string }
	): Order {
		const unit = currency.get(siteId) ?? 'USD';
		const purchasedItems = lines.map(({ sku: skuId, count }) => {
			const sku = skus.get(skuId)!;
			const product = products.get(sku.productId)!;
			const price = (sku.fieldData.price as { value: number }).value;
			return {
				count,
				rowTotal: money(price * count, unit),
				productId: product.id,
				productName: product.fieldData.name,
				productSlug: product.fieldData.slug,
				variantId: sku.id,
				variantName: sku.fieldData.name,
				variantSlug: sku.fieldData.slug,
				variantSKU: sku.fieldData.sku,
				variantImage: { url: sku.fieldData['main-image'] },
				variantPrice: money(price, unit),
				weight: null,
				width: null,
				height: null,
				length: null
			};
		});
		const subtotal = purchasedItems.reduce((n, l) => n + Number(l.rowTotal.value), 0);
		const shipping = 500;
		const tax = Math.round(subtotal * 0.08);
		const total = subtotal + shipping + tax;
		const address = (type: string) => ({
			type,
			addressee: who.fullName,
			line1: `${10 + who.fullName.length} Market Street`,
			line2: '',
			city: who.city,
			state: '',
			country: who.country,
			postalCode: '10001'
		});
		return {
			orderId,
			siteId,
			status,
			comment: '',
			orderComment:
				status === 'unfulfilled' && who.fullName.startsWith('Ada') ? 'Gift wrap, please.' : '',
			acceptedOn: who.placed,
			fulfilledOn: status === 'fulfilled' ? who.placed : null,
			refundedOn: status === 'refunded' ? who.placed : null,
			disputedOn: status === 'disputed' ? who.placed : null,
			disputeUpdatedOn: null,
			disputeLastStatus: status === 'disputed' ? 'needs_response' : null,
			customerPaid: money(total, unit),
			netAmount: money(Math.round(total * 0.97), unit),
			applicationFee: money(Math.round(total * 0.02), unit),
			allAddresses: [address('shipping'), address('billing')],
			shippingAddress: address('shipping'),
			billingAddress: address('billing'),
			shippingProvider: status === 'fulfilled' ? 'UPS' : null,
			shippingTracking: status === 'fulfilled' ? '1Z999AA10123456784' : null,
			shippingTrackingURL: null,
			customerInfo: { fullName: who.fullName, email: who.email },
			purchasedItems,
			purchasedItemsCount: lines.reduce((n, l) => n + l.count, 0),
			stripeDetails: {
				paymentIntentId: `pi_${orderId}`,
				chargeId: `ch_${orderId}`,
				refundId: status === 'refunded' ? `re_${orderId}` : null,
				refundReason: status === 'refunded' ? 'requested_by_customer' : null
			},
			stripeCard: {
				last4: '4242',
				brand: 'Visa',
				ownerName: who.fullName,
				expires: { year: 2030, month: 4 }
			},
			customData: [],
			metadata: { isBuyNow: false },
			isCustomerDeleted: false,
			isShippingRequired: true,
			hasDownloads: false,
			paymentProcessor: 'stripe',
			totals: {
				subtotal: money(subtotal, unit),
				extras: [
					{
						type: 'shipping',
						name: 'Standard shipping',
						description: '',
						price: money(shipping, unit)
					},
					{ type: 'tax', name: 'Sales tax', description: '', price: money(tax, unit) }
				],
				total: money(total, unit)
			},
			downloadFiles: []
		};
	}

	const productJson = (p: Product) => {
		const { siteId: _s, ...rest } = p;
		return rest;
	};
	const skuJson = (s: Sku) => {
		const { productId: _p, ...rest } = s;
		return rest;
	};
	const withSkus = (p: Product) => ({
		product: productJson(p),
		skus: [...skus.values()].filter((s) => s.productId === p.id).map(skuJson)
	});
	const orderJson = (o: Order) => {
		const { siteId: _s, ...rest } = o;
		return rest;
	};
	const stamp = () => new Date(now()).toISOString();

	async function body(request: Request): Promise<Record<string, unknown>> {
		try {
			return (await request.json()) as Record<string, unknown>;
		} catch {
			return {};
		}
	}

	/** Stock for a SKU of a site the token can reach, or a refusal. */
	function stockFor(collectionId: string, skuId: string, siteIds: string[]) {
		const sku = skus.get(skuId);
		const product = sku && products.get(sku.productId);
		if (!sku || !product || !siteIds.includes(product.siteId)) return null;
		if (skuCollection.get(product.siteId) !== collectionId) return null;
		return { sku, product };
	}

	async function handle(
		request: Request,
		url: URL,
		template: string,
		params: Record<string, string>,
		grant: { siteIds: string[] },
		headers: Record<string, string>
	): Promise<Response | null> {
		const m = request.method;
		const inventory = template === '/collections/{sku_collection_id}/items/{sku_id}/inventory';
		if (inventory) {
			const hit = stockFor(params.sku_collection_id, params.sku_id, grant.siteIds);
			if (!hit) return fail(404, 'resource_not_found', 'Item not found', headers);
			const s = stock.get(hit.sku.id)!;
			if (m === 'PATCH') {
				const b = await body(request);
				if (b.inventoryType !== 'infinite' && b.inventoryType !== 'finite') {
					return fail(400, 'validation_error', 'inventoryType is required', headers);
				}
				s.inventoryType = b.inventoryType;
				if (typeof b.quantity === 'number') s.quantity = b.quantity;
				else if (typeof b.updateQuantity === 'number') s.quantity += b.updateQuantity;
				if (s.quantity < 0) s.quantity = 0;
				notify(hit.product.siteId, 'ecomm_inventory_changed', {
					id: hit.sku.id,
					quantity: s.quantity,
					inventoryType: s.inventoryType
				});
			}
			return json(
				200,
				{
					id: hit.sku.id,
					quantity: s.inventoryType === 'infinite' ? 0 : s.quantity,
					inventoryType: s.inventoryType
				},
				headers
			);
		}

		const siteId = params.site_id;
		const isShop =
			template.startsWith('/sites/{site_id}/products') ||
			template.startsWith('/sites/{site_id}/orders') ||
			template === '/sites/{site_id}/ecommerce/settings';
		if (!isShop) return null;
		const unit = currency.get(siteId);
		if (!unit) {
			return fail(409, 'ecommerce_not_enabled', 'Ecommerce is not enabled for this site', headers);
		}

		if (template === '/sites/{site_id}/ecommerce/settings') {
			return json(200, { siteId, createdOn: day(0), defaultCurrency: unit }, headers);
		}

		const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0);
		const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 100) || 100));

		if (template === '/sites/{site_id}/products' && m === 'GET') {
			const list = [...products.values()].filter((p) => p.siteId === siteId);
			return json(
				200,
				{
					items: list.slice(offset, offset + limit).map(withSkus),
					pagination: { limit, offset, total: list.length }
				},
				headers
			);
		}
		if (template === '/sites/{site_id}/products' && m === 'POST') {
			const b = await body(request);
			const pf = (b.product as { fieldData?: Record<string, unknown> } | undefined)?.fieldData;
			const sf = (b.sku as { fieldData?: Record<string, unknown> } | undefined)?.fieldData;
			if (
				typeof pf?.name !== 'string' ||
				typeof pf.slug !== 'string' ||
				typeof sf?.name !== 'string' ||
				typeof sf.slug !== 'string' ||
				!sf.price
			) {
				return fail(400, 'validation_error', 'product and sku need name, slug and price', headers);
			}
			const id = oid('p');
			const skuId = oid('5');
			const at = stamp();
			const live = b.publishStatus === 'live';
			products.set(id, {
				id,
				siteId,
				cmsLocaleId: oid('1'),
				createdOn: at,
				lastUpdated: at,
				lastPublished: live ? at : null,
				isDraft: false,
				isArchived: false,
				fieldData: {
					...pf,
					name: pf.name,
					slug: pf.slug,
					'default-sku': skuId,
					'ec-product-type': PHYSICAL,
					'sku-properties': []
				}
			});
			skus.set(skuId, {
				id: skuId,
				productId: id,
				cmsLocaleId: oid('1'),
				createdOn: at,
				lastUpdated: at,
				lastPublished: live ? at : null,
				fieldData: { ...sf, name: sf.name, slug: sf.slug }
			});
			stock.set(skuId, { inventoryType: 'infinite', quantity: 0 });
			return json(200, withSkus(products.get(id)!), headers);
		}

		const productId = params.product_id;
		if (productId !== undefined) {
			const product = products.get(productId);
			if (!product || product.siteId !== siteId) {
				return fail(404, 'resource_not_found', 'Product not found', headers);
			}
			const live = (b: Record<string, unknown>) => b.publishStatus === 'live';
			if (template === '/sites/{site_id}/products/{product_id}' && m === 'GET') {
				return json(200, withSkus(product), headers);
			}
			if (template === '/sites/{site_id}/products/{product_id}' && m === 'PATCH') {
				const b = await body(request);
				const p = (b.product ?? {}) as {
					fieldData?: Record<string, unknown>;
					isDraft?: boolean;
					isArchived?: boolean;
				};
				Object.assign(product.fieldData, p.fieldData ?? {});
				if (typeof p.isDraft === 'boolean') product.isDraft = p.isDraft;
				if (typeof p.isArchived === 'boolean') product.isArchived = p.isArchived;
				product.fieldData['ec-product-type'] = ADVANCED;
				product.lastUpdated = stamp();
				if (live(b)) product.lastPublished = product.lastUpdated;
				return json(200, productJson(product), headers);
			}
			if (template === '/sites/{site_id}/products/{product_id}/skus/{sku_id}' && m === 'PATCH') {
				const sku = skus.get(params.sku_id);
				if (!sku || sku.productId !== productId) {
					return fail(404, 'resource_not_found', 'SKU not found', headers);
				}
				const b = await body(request);
				const fd = (b.sku as { fieldData?: Record<string, unknown> } | undefined)?.fieldData;
				if (!fd?.name || !fd.slug || !fd.price) {
					return fail(400, 'validation_error', 'sku.fieldData needs name, slug and price', headers);
				}
				for (const [k, v] of Object.entries(fd)) {
					if (v === null) delete sku.fieldData[k];
					else sku.fieldData[k] = v;
				}
				sku.lastUpdated = stamp();
				if (live(b)) sku.lastPublished = sku.lastUpdated;
				return json(200, skuJson(sku), headers);
			}
			return null;
		}

		if (template === '/sites/{site_id}/orders' && m === 'GET') {
			const status = url.searchParams.get('status');
			const list = [...orders.values()]
				.filter((o) => o.siteId === siteId && (!status || o.status === status))
				.sort((a, b) => String(b.acceptedOn).localeCompare(String(a.acceptedOn)));
			return json(
				200,
				{
					orders: list.slice(offset, offset + limit).map(orderJson),
					pagination: { limit, offset, total: list.length }
				},
				headers
			);
		}
		const orderId = params.order_id;
		if (orderId !== undefined) {
			const order = orders.get(orderId);
			if (!order || order.siteId !== siteId) {
				return fail(404, 'resource_not_found', 'Order not found', headers);
			}
			const changed = () => notify(siteId, 'ecomm_order_changed', orderJson(order));
			if (template === '/sites/{site_id}/orders/{order_id}' && m === 'GET') {
				return json(200, orderJson(order), headers);
			}
			if (template === '/sites/{site_id}/orders/{order_id}' && m === 'PATCH') {
				const b = await body(request);
				for (const k of [
					'comment',
					'shippingProvider',
					'shippingTracking',
					'shippingTrackingURL'
				]) {
					if (typeof b[k] === 'string') order[k] = b[k];
				}
				changed();
				return json(200, orderJson(order), headers);
			}
			if (template.endsWith('/fulfill') && m === 'POST') {
				if (order.status !== 'unfulfilled') {
					return fail(409, 'conflict', `Order is ${order.status}, not unfulfilled`, headers);
				}
				order.status = 'fulfilled';
				order.fulfilledOn = stamp();
				changed();
				return json(200, orderJson(order), headers);
			}
			if (template.endsWith('/unfulfill') && m === 'POST') {
				if (order.status !== 'fulfilled') {
					return fail(409, 'conflict', `Order is ${order.status}, not fulfilled`, headers);
				}
				order.status = 'unfulfilled';
				order.fulfilledOn = null;
				changed();
				return json(200, orderJson(order), headers);
			}
			if (template.endsWith('/refund') && m === 'POST') {
				if (order.status === 'refunded') {
					return fail(409, 'conflict', 'Order has already been refunded', headers);
				}
				const b = await body(request);
				order.status = 'refunded';
				order.refundedOn = stamp();
				const details = order.stripeDetails as Record<string, unknown>;
				details.refundId = `re_${orderId}`;
				details.refundReason = typeof b.reason === 'string' ? b.reason : null;
				changed();
				return json(200, orderJson(order), headers);
			}
		}
		return null;
	}

	/** A new order, as if a visitor checked out (for tests: webhooks and notifications). */
	function placeOrder(
		siteId: string,
		who = { fullName: 'Test Buyer', email: 'buyer@example.com' }
	) {
		const firstSku = [...skus.values()].find((s) => products.get(s.productId)?.siteId === siteId);
		if (!firstSku || !currency.has(siteId)) return null;
		const orderId = (0xb00000 + orders.size).toString(16);
		const order = makeOrder(siteId, orderId, 'unfulfilled', [{ sku: firstSku.id, count: 1 }], {
			...who,
			city: 'Springfield',
			country: 'US',
			placed: stamp()
		});
		orders.set(orderId, order);
		const s = stock.get(firstSku.id);
		if (s?.inventoryType === 'finite') s.quantity = Math.max(0, s.quantity - 1);
		notify(siteId, 'ecomm_new_order', orderJson(order));
		return orderJson(order);
	}

	return { handle, placeOrder, products, skus, stock, orders, skuCollection };
}
