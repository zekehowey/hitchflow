// Webflow Ecommerce: the role rights, prices, the product editor's save plan, and the calls
// against the mock's shop (products, stock, orders) and a site without one.
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '../../src/lib/server/db/schema';
import { createWebflowClient } from '../../src/lib/server/webflow/client';
import { createMockWebflow } from '../mock-webflow/mock';
import { database } from './cms-fixture';
import {
	mergePolicies,
	normalizePolicy,
	presetPolicy,
	seesShop
} from '../../src/lib/permissions/policy';
import { formatMoney, fromPriceInput, orderMoney, toPriceInput } from '../../src/lib/ecommerce';
import {
	fulfillOrder,
	getInventory,
	getOrder,
	getProduct,
	listOrders,
	listProducts,
	readShop,
	refundOrder,
	skuCollectionId,
	unfulfillOrder,
	updateInventory,
	updateOrder,
	updateSku
} from '../../src/lib/server/ecommerce/webflow';
import {
	planSave,
	productValues,
	skuKey,
	variantLabel
} from '../../src/lib/server/ecommerce/products';

const SHOP = '6407f0b1a6d5cba5bd2a1e84';
const PLAIN = '6407f0b1a6d5cba5bd2a1e83';

function setup(scopes = ['sites:read', 'cms:read', 'ecommerce:read', 'ecommerce:write']) {
	const mock = createMockWebflow({
		sites: [
			{ id: PLAIN, displayName: 'Acme' },
			{ id: SHOP, displayName: 'Globex', shop: { currency: 'USD' } }
		],
		tokens: { t: { scopes, siteIds: [PLAIN, SHOP], rateLimit: 10_000 } }
	});
	const client = createWebflowClient({
		token: 't',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: mock.fetch as typeof fetch,
		gate: { acquire: () => ({ ok: true as const, retryInMs: 0 }), report: () => {} }
	});
	return { mock, client };
}

describe('ecommerce rights', () => {
	it('gives presets sensible rights, and keeps orders to managers', () => {
		expect(presetPolicy('manager').ecommerce).toEqual({
			products: 'edit',
			stock: true,
			orders: 'edit',
			refunds: true
		});
		expect(presetPolicy('editor').ecommerce).toMatchObject({ products: 'edit', orders: 'none' });
		expect(presetPolicy('viewer').ecommerce.products).toBe('view');
		expect(seesShop(presetPolicy('author'))).toBe(false);
		expect(seesShop(presetPolicy('reviewer'))).toBe(false);
	});

	it('reads roles saved before Ecommerce as their preset, and never allows more than it can see', () => {
		const old = presetPolicy('manager') as Partial<ReturnType<typeof presetPolicy>>;
		delete old.ecommerce;
		expect(normalizePolicy(old, 'editor').ecommerce).toEqual(presetPolicy('editor').ecommerce);
		expect(
			normalizePolicy(
				{
					...presetPolicy('viewer'),
					ecommerce: { products: 'none', stock: true, orders: 'none', refunds: true }
				},
				'viewer'
			).ecommerce
		).toEqual({ products: 'none', stock: false, orders: 'none', refunds: false });
		expect(
			normalizePolicy({ ...presetPolicy('viewer'), ecommerce: { orders: 'bogus' } }, 'viewer')
				.ecommerce.orders
		).toBe('none');
	});

	it('merges roles by taking whatever either allows', () => {
		const a = {
			...presetPolicy('viewer'),
			ecommerce: { products: 'view' as const, stock: true, orders: 'none' as const, refunds: false }
		};
		const b = {
			...presetPolicy('viewer'),
			ecommerce: {
				products: 'none' as const,
				stock: false,
				orders: 'edit' as const,
				refunds: false
			}
		};
		expect(mergePolicies([a, b]).ecommerce).toEqual({
			products: 'view',
			stock: true,
			orders: 'edit',
			refunds: false
		});
	});
});

describe('prices', () => {
	it('converts between typed prices and whole cents', () => {
		expect(fromPriceInput('19.99', 'USD')).toBe(1999);
		expect(fromPriceInput('20', 'USD')).toBe(2000);
		expect(fromPriceInput('1,250.5', 'USD')).toBe(125050);
		expect(fromPriceInput('19.999', 'USD')).toBeNull();
		expect(fromPriceInput('-3', 'USD')).toBeNull();
		expect(fromPriceInput('abc', 'USD')).toBeNull();
		expect(fromPriceInput('500', 'JPY')).toBe(500);
		expect(fromPriceInput('5.5', 'JPY')).toBeNull();
		expect(toPriceInput(1999, 'USD')).toBe('19.99');
		expect(toPriceInput(null, 'USD')).toBe('');
		expect(formatMoney(2400, 'USD')).toMatch(/24\.00/);
		expect(orderMoney({ unit: 'USD', value: '3000', string: '$30.00 USD' })).toBe('$30.00 USD');
		expect(orderMoney(null)).toBe('—');
	});
});

describe('the shop against the mock', () => {
	it('tells a site with a shop from one without, and a token without the scope', async () => {
		const { db } = database();
		const { client } = setup();
		for (const [id, wf] of [
			['shop', SHOP],
			['plain', PLAIN]
		]) {
			await db.insert(schema.sites).values({
				id,
				webflowSiteId: wf,
				name: id,
				tokenCiphertext: 'x',
				tokenFingerprint: id,
				scopes: []
			});
		}
		expect(await readShop(db, 'shop', client, SHOP)).toEqual({ enabled: true, currency: 'USD' });
		expect(await readShop(db, 'plain', client, PLAIN)).toMatchObject({
			enabled: false,
			reason: 'off'
		});
		const row = await db.select().from(schema.sites).where(eq(schema.sites.id, 'shop')).get();
		expect(row?.shopCache).toEqual({ enabled: true, currency: 'USD' });
		expect(row?.shopAt).toBeInstanceOf(Date);

		const noScope = setup(['sites:read', 'cms:read']).client;
		expect(await readShop(db, 'shop', noScope, SHOP)).toMatchObject({
			enabled: false,
			reason: 'scope'
		});
	});

	it('edits a product and its variants with a plan that sends only what changed', async () => {
		const { client } = setup();
		const list = await listProducts(client, SHOP, 0);
		expect(list.total).toBe(4);
		const tee = list.list.find((p) => p.product.fieldData.name === 'Logo T-shirt')!;
		expect(tee.skus).toHaveLength(6);
		expect(variantLabel(tee.product, tee.skus[0])).toBe('Black / S');

		const values = productValues(tee, 'USD');
		const sku = tee.skus[1];
		expect(values[skuKey(sku.id, 'price')]).toBe('28.00');
		expect(values.state).toBe('active');

		const bad = planSave(tee, { [skuKey(sku.id, 'price')]: '28.999' }, values, 'USD');
		expect(bad).toEqual({ problem: 'Enter prices like 19.99.' });
		expect(planSave(tee, { slug: 'Not A Slug' }, values, 'USD')).toHaveProperty('problem');
		expect(planSave(tee, { 'sku:nope:price': '1' }, values, 'USD')).toHaveProperty('problem');

		const planned = planSave(
			tee,
			{
				name: 'Logo tee',
				state: 'draft',
				[skuKey(sku.id, 'price')]: '30',
				[skuKey(sku.id, 'compare')]: '35.50',
				[skuKey(sku.id, 'stock')]: '20'
			},
			{ ...values, [skuKey(sku.id, 'stock')]: '7' },
			'USD'
		);
		if (!('plan' in planned)) throw new Error(planned.problem);
		expect(planned.plan.product).toEqual({
			fieldData: { name: 'Logo tee' },
			flags: { isDraft: true, isArchived: false }
		});
		expect(planned.plan.skus).toHaveLength(1);
		expect(planned.plan.skus[0]).toMatchObject({
			skuId: sku.id,
			fieldData: {
				name: sku.fieldData.name,
				slug: sku.fieldData.slug,
				price: { value: 3000, unit: 'USD' },
				'compare-at-price': { value: 3550, unit: 'USD' }
			}
		});
		expect(planned.plan.stock).toEqual([{ skuId: sku.id, to: 20, from: '7' }]);

		await updateSku(
			client,
			SHOP,
			tee.product.id,
			sku.id,
			planned.plan.skus[0].fieldData,
			'staging'
		);
		const after = await getProduct(client, SHOP, tee.product.id);
		expect(after.skus.find((s) => s.id === sku.id)?.fieldData.price?.value).toBe(3000);
		expect(after.skus[0].fieldData.price?.value).toBe(2800);

		// Clearing the compare-at price removes it.
		const cleared = planSave(
			after,
			{ [skuKey(sku.id, 'compare')]: '' },
			productValues(after, 'USD'),
			'USD'
		);
		if (!('plan' in cleared)) throw new Error(cleared.problem);
		expect(cleared.plan.skus[0].fieldData['compare-at-price']).toBeNull();
	});

	it('changes stock by a difference, so sales made meanwhile still count', async () => {
		const { db } = database();
		const { client, mock } = setup();
		const tote = (await listProducts(client, SHOP, 0)).list.find(
			(p) => p.product.fieldData.name === 'Canvas Tote'
		)!;
		const skuId = tote.skus[0].id;
		const collection = await skuCollectionId(db, 'nowhere', client, SHOP);
		expect(collection).toBe(mock.shop.skuCollection.get(SHOP));
		expect(await getInventory(client, collection!, skuId)).toEqual({
			id: skuId,
			quantity: 12,
			inventoryType: 'finite'
		});
		// Someone opens the product at 12; a sale happens; they set 20.
		mock.shop.placeOrder(SHOP);
		const result = await updateInventory(client, collection!, skuId, {
			inventoryType: 'finite',
			updateQuantity: 20 - 12
		});
		expect(result.quantity).toBe(19);
		const unlimited = await updateInventory(client, collection!, skuId, {
			inventoryType: 'infinite'
		});
		expect(unlimited.inventoryType).toBe('infinite');
		// A SKU of another collection or site isn't reachable.
		await expect(getInventory(client, 'c000', skuId)).rejects.toMatchObject({ status: 404 });
	});

	it('lists, notes, fulfils, unfulfils and refunds orders', async () => {
		const { client } = setup();
		const all = await listOrders(client, SHOP, null, 0);
		expect(all.total).toBe(8);
		const open = await listOrders(client, SHOP, 'unfulfilled', 0);
		expect(open.list.every((o) => o.status === 'unfulfilled')).toBe(true);
		const id = open.list[0].orderId;

		await updateOrder(client, SHOP, id, { shippingProvider: 'DHL', shippingTracking: 'JD0001' });
		expect(await getOrder(client, SHOP, id)).toMatchObject({
			shippingProvider: 'DHL',
			shippingTracking: 'JD0001'
		});
		expect((await fulfillOrder(client, SHOP, id, false)).status).toBe('fulfilled');
		await expect(fulfillOrder(client, SHOP, id, false)).rejects.toMatchObject({ status: 409 });
		expect((await unfulfillOrder(client, SHOP, id)).status).toBe('unfulfilled');
		expect((await refundOrder(client, SHOP, id, 'requested')).status).toBe('refunded');
		await expect(refundOrder(client, SHOP, id, 'requested')).rejects.toMatchObject({ status: 409 });

		await expect(listOrders(client, PLAIN, null, 0)).rejects.toMatchObject({
			status: 409,
			code: 'ecommerce_not_enabled'
		});
		const readOnly = setup(['sites:read', 'ecommerce:read']).client;
		await expect(updateOrder(readOnly, SHOP, id, { comment: 'x' })).rejects.toMatchObject({
			status: 403
		});
	});
});
