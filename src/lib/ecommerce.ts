// Webflow Ecommerce: types and helpers shared by the server and the browser. Prices on SKUs are
// whole numbers in the currency's smallest unit (cents); order amounts come with Webflow's own
// display string.

/** Whether a site has Webflow Ecommerce, as last read. */
export interface SiteShop {
	enabled: boolean;
	/** Three-letter ISO code, e.g. USD. */
	currency: string | null;
	/** Why it isn't available: Ecommerce is off on the site, or the token can't read it. */
	reason?: 'off' | 'scope';
}

export const ORDER_STATUSES = [
	'pending',
	'unfulfilled',
	'fulfilled',
	'disputed',
	'dispute-lost',
	'refunded'
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
	pending: 'Pending',
	unfulfilled: 'Unfulfilled',
	fulfilled: 'Fulfilled',
	disputed: 'Disputed',
	'dispute-lost': 'Dispute lost',
	refunded: 'Refunded'
};

export const REFUND_REASONS = {
	requested: 'The customer asked for it',
	duplicate: 'Duplicate order',
	fraudulent: 'Fraudulent order'
} as const;
export type RefundReason = keyof typeof REFUND_REASONS;

/** Webflow's product types, by the ids its API uses. */
export const PRODUCT_TYPES: Record<string, string> = {
	ff42fee0113744f693a764e3431a9cc2: 'Physical',
	f22027db68002190aef89a4a2b7ac8a1: 'Digital',
	c599e43b1a1c34d5a323aedf75d3adf6: 'Service',
	b6ccc1830db4b1babeb06a9ac5f6dd76: 'Advanced'
};

export const TAX_CATEGORIES = [
	['standard-taxable', 'Standard (taxable)'],
	['standard-exempt', 'Tax exempt'],
	['books-religious', 'Books: religious'],
	['books-textbook', 'Books: textbooks'],
	['clothing', 'Clothing'],
	['clothing-swimwear', 'Clothing: swimwear'],
	['digital-goods', 'Digital goods'],
	['digital-service', 'Digital services'],
	['drugs-non-prescription', 'Medicines: non-prescription'],
	['drugs-prescription', 'Medicines: prescription'],
	['food-bottled-water', 'Food: bottled water'],
	['food-candy', 'Food: candy'],
	['food-groceries', 'Food: groceries'],
	['food-prepared', 'Food: prepared'],
	['food-soda', 'Food: soda'],
	['food-supplements', 'Food: supplements'],
	['magazine-individual', 'Magazines: single issues'],
	['magazine-subscription', 'Magazines: subscriptions'],
	['service-admission', 'Services: admission'],
	['service-advertising', 'Services: advertising'],
	['service-dry-cleaning', 'Services: dry cleaning'],
	['service-hairdressing', 'Services: hairdressing'],
	['service-installation', 'Services: installation'],
	['service-miscellaneous', 'Services: other'],
	['service-parking', 'Services: parking'],
	['service-printing', 'Services: printing'],
	['service-professional', 'Services: professional'],
	['service-repair', 'Services: repair'],
	['service-training', 'Services: training']
] as const;

/** Digits after the decimal point in a currency (2 for USD, 0 for JPY). */
export function currencyDigits(currency: string): number {
	try {
		return (
			new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
				.maximumFractionDigits ?? 2
		);
	} catch {
		return 2;
	}
}

/** A price in the smallest unit, for people to read: 1999 USD → $19.99. */
export function formatMoney(minor: number | null | undefined, currency: string | null): string {
	if (minor === null || minor === undefined || !Number.isFinite(minor)) return '—';
	const code = currency || 'USD';
	const digits = currencyDigits(code);
	try {
		return new Intl.NumberFormat(undefined, { style: 'currency', currency: code }).format(
			minor / 10 ** digits
		);
	} catch {
		return `${(minor / 10 ** digits).toFixed(digits)} ${code}`;
	}
}

/** The amount as typed in a price box: 1999 → "19.99". */
export const toPriceInput = (minor: number | null | undefined, currency: string | null) =>
	minor === null || minor === undefined
		? ''
		: (minor / 10 ** currencyDigits(currency || 'USD')).toFixed(currencyDigits(currency || 'USD'));

/** A typed price back to the smallest unit: "19.99" → 1999; null when it isn't a price. */
export function fromPriceInput(text: string, currency: string | null): number | null {
	const t = text.trim().replace(/[\s,]/g, '');
	if (!/^\d+(\.\d+)?$/.test(t)) return null;
	const digits = currencyDigits(currency || 'USD');
	const [whole, frac = ''] = t.split('.');
	if (frac.length > digits) return null;
	return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, '0') || 0);
}

/** An order amount as Webflow sends it, for people to read. */
export function orderMoney(
	amount: { unit?: string; value?: string | number; string?: string } | null | undefined
): string {
	if (!amount) return '—';
	if (amount.string) return amount.string;
	const n = Number(amount.value);
	return Number.isFinite(n) ? formatMoney(n, amount.unit ?? null) : '—';
}
