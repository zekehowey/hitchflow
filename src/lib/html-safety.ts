// Shared pieces for checking HTML that people type and that goes onto a live site: what a
// browser would read once character references are decoded, and the patterns for code in it.

/**
 * Character references decoded, as a browser reads an attribute (so `java&#115;cript:` is
 * `javascript:`). Only for checking: never store or show the result.
 */
export function decodeForCheck(html: string) {
	return html
		.replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) =>
			String.fromCodePoint(parseInt(hex, 16) % 0x110000)
		)
		.replace(/&#(\d+);?/g, (_, dec: string) => String.fromCodePoint(Number(dec) % 0x110000))
		.replace(/&colon;/gi, ':')
		.replace(/&tab;/gi, '\t')
		.replace(/&newline;/gi, '\n');
}

/** A word as a browser reads it in a URL, where tabs and newlines inside it are skipped. */
export const spaced = (word: string) =>
	[...word].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('[\\t\\n\\r]*');

/** An event handler attribute, however it's separated from what comes before. */
export const HANDLER = String.raw`<[^>]*[\s/"']on[a-z]{3,}\s*=`;

/** An attribute whose value is an address that runs code (or, with `data`, any data: address). */
export const scriptAddress = (schemes: string[]) =>
	String.raw`<[^>]*=\s*["']?\s*(?:${schemes.map(spaced).join('|')})`;
