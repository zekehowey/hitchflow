// Static content (page and component text) as translatable strings, shared by the server and the
// app. Webflow returns a page's or component's content as DOM nodes; translators work on the
// strings in them. Each string has a stable key, so a locale's version pairs up with the primary's
// and a save can say exactly which strings it changes.

import { decodeForCheck, HANDLER, scriptAddress } from '#lib/html-safety.js';

/** A node from GET /pages/{id}/dom or /sites/{id}/components/{id}/dom. */
export interface DomNode {
	id: string;
	type: string;
	text?: { html?: string | null; text?: string | null } | null;
	image?: { alt?: string | null; assetId?: string | null } | null;
	componentId?: string;
	propertyOverrides?: {
		propertyId: string;
		type?: string;
		label?: string;
		text?: { html?: string | null; text?: string | null } | null;
	}[];
	placeholder?: string;
	choices?: { value: string; text: string }[];
	value?: string;
	waitingText?: string;
}

/** A component's default property value, from GET /sites/{id}/components/{id}/properties. */
export interface ComponentProperty {
	propertyId: string;
	type?: string;
	label?: string;
	text?: { html?: string | null; text?: string | null } | null;
}

export type StringKind =
	'text' | 'property' | 'placeholder' | 'choice' | 'button' | 'waiting' | 'search' | 'default';

/** One translatable string. `html`: the value is HTML (a text node, or a rich text property). */
export interface ContentString {
	key: string;
	kind: StringKind;
	label: string;
	value: string;
	html: boolean;
	/** The component an override belongs to. */
	componentId?: string;
}

const KIND_LABELS: Record<StringKind, string> = {
	text: 'Text',
	property: 'Component text',
	placeholder: 'Field placeholder',
	choice: 'Choice',
	button: 'Button',
	waiting: 'Button while sending',
	search: 'Search button',
	default: 'Default text'
};
export const kindLabel = (kind: StringKind) => KIND_LABELS[kind];

const richProperty = (p: { type?: string; text?: { html?: string | null } | null }) =>
	/rich/i.test(p.type ?? '') || /<[a-z][^>]*>/i.test(p.text?.html ?? '');
const propertyValue = (p: {
	type?: string;
	text?: { html?: string | null; text?: string | null } | null;
}) => (richProperty(p) ? (p.text?.html ?? '') : (p.text?.text ?? p.text?.html ?? ''));

/** The strings in a page's or component's DOM nodes, in page order. Images are left out. */
export function contentStrings(nodes: DomNode[]): ContentString[] {
	const out: ContentString[] = [];
	for (const node of nodes) {
		switch (node.type) {
			case 'text':
				if (node.text?.html != null || node.text?.text != null) {
					out.push({
						key: `t:${node.id}`,
						kind: 'text',
						label: 'Text',
						value: node.text?.html ?? escapeHtml(node.text?.text ?? ''),
						html: true
					});
				}
				break;
			case 'component-instance':
				for (const p of node.propertyOverrides ?? []) {
					out.push({
						key: `p:${node.id}:${p.propertyId}`,
						kind: 'property',
						label: p.label || 'Component text',
						value: propertyValue(p),
						html: richProperty(p),
						componentId: node.componentId
					});
				}
				break;
			case 'text-input':
				out.push({
					key: `ph:${node.id}`,
					kind: 'placeholder',
					label: 'Field placeholder',
					value: node.placeholder ?? '',
					html: false
				});
				break;
			case 'select':
				(node.choices ?? []).forEach((c, i) => {
					out.push({
						key: `c:${node.id}:${i}`,
						kind: 'choice',
						label: `Choice ${i + 1}`,
						value: c.text,
						html: false
					});
				});
				break;
			case 'submit-button':
				out.push({
					key: `b:${node.id}`,
					kind: 'button',
					label: 'Button',
					value: node.value ?? '',
					html: false
				});
				out.push({
					key: `w:${node.id}`,
					kind: 'waiting',
					label: 'Button while sending',
					value: node.waitingText ?? '',
					html: false
				});
				break;
			case 'search-button':
				out.push({
					key: `s:${node.id}`,
					kind: 'search',
					label: 'Search button',
					value: node.value ?? '',
					html: false
				});
				break;
		}
	}
	return out;
}

/** A component's default texts (its properties), as strings. */
export function propertyStrings(properties: ComponentProperty[]): ContentString[] {
	return properties
		.filter((p) => p.text)
		.map((p) => ({
			key: `d:${p.propertyId}`,
			kind: 'default' as const,
			label: p.label || 'Default text',
			value: propertyValue(p),
			html: richProperty(p)
		}));
}

export type NodeUpdate =
	| { nodeId: string; text: string }
	| { nodeId: string; propertyOverrides: { propertyId: string; text: string }[] }
	| { nodeId: string; placeholder: string }
	| { nodeId: string; choices: { value: string; text: string }[] }
	| { nodeId: string; value?: string; waitingText?: string };

/**
 * Webflow's update body for changed strings (by key), from the locale's current nodes: selects
 * send all their choices and buttons both their texts, so the unchanged ones come from `current`.
 */
export function nodeUpdates(current: DomNode[], changes: Record<string, string>): NodeUpdate[] {
	const byId = new Map(current.map((n) => [n.id, n]));
	const updates = new Map<string, NodeUpdate>();
	for (const [key, value] of Object.entries(changes)) {
		const [prefix, nodeId, sub] = key.split(':');
		const node = byId.get(nodeId);
		if (!node) continue;
		if (prefix === 't') updates.set(nodeId, { nodeId, text: value });
		else if (prefix === 'p') {
			const existing = updates.get(nodeId) as
				{ nodeId: string; propertyOverrides: { propertyId: string; text: string }[] } | undefined;
			const entry = existing ?? { nodeId, propertyOverrides: [] };
			entry.propertyOverrides.push({ propertyId: sub, text: value });
			updates.set(nodeId, entry);
		} else if (prefix === 'ph') updates.set(nodeId, { nodeId, placeholder: value });
		else if (prefix === 'c') {
			const existing = updates.get(nodeId) as
				{ nodeId: string; choices: { value: string; text: string }[] } | undefined;
			const entry = existing ?? {
				nodeId,
				choices: (node.choices ?? []).map((c) => ({ value: c.value, text: c.text }))
			};
			const i = Number(sub);
			if (entry.choices[i]) entry.choices[i] = { ...entry.choices[i], text: value };
			updates.set(nodeId, entry);
		} else if (prefix === 'b' || prefix === 'w') {
			type Button = { nodeId: string; value?: string; waitingText?: string };
			const existing = updates.get(nodeId);
			const entry: Button = existing ?? {
				nodeId,
				value: node.value ?? '',
				waitingText: node.waitingText ?? ''
			};
			if (prefix === 'b') entry.value = value;
			else entry.waitingText = value;
			updates.set(nodeId, entry);
		} else if (prefix === 's') updates.set(nodeId, { nodeId, value });
	}
	return [...updates.values()];
}

/** Keys of a node update body that a component property update covers (`d:` keys). */
export const propertyUpdates = (changes: Record<string, string>) =>
	Object.entries(changes)
		.filter(([key]) => key.startsWith('d:'))
		.map(([key, text]) => ({ propertyId: key.slice(2), text }));

// ---- Editing HTML text as plain text ----

const ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: '\u00a0'
};

export function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
		if (e[0] === '#') {
			const code =
				e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
		}
		return ENTITIES[e.toLowerCase()] ?? m;
	});
}

export const escapeHtml = (s: string) =>
	s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/\u00a0/g, '&nbsp;');

const SIMPLE = /^\s*<([a-z][a-z0-9]*)(\s[^>]*)?>([^<]*)<\/\1>\s*$/i;

/**
 * A text node's HTML as plain text, when it is one element with only text inside (most headings
 * and paragraphs). Null when it has formatting, links or several elements: edit the HTML then.
 */
export function plainText(html: string): string | null {
	const m = SIMPLE.exec(html);
	if (m) return decodeEntities(m[3]);
	if (!/[<>]/.test(html)) return decodeEntities(html);
	return null;
}

/** Puts plain text back into the element `html` had, keeping its tag and attributes. */
export function withPlainText(html: string, text: string): string {
	const m = SIMPLE.exec(html);
	if (!m) return escapeHtml(text);
	return `<${m[1]}${m[2] ?? ''}>${escapeHtml(text)}</${m[1]}>`;
}

/** Text to show for a string: its words, without markup. */
const BLOCK_TAG =
	/<\/?(?:p|div|h[1-6]|li|ul|ol|br|hr|blockquote|pre|tr|td|th|figure|figcaption|section|article|header|footer|nav)\b[^>]*>/gi;

/** The words a reader sees in some HTML: blocks and line breaks become spaces, inline tags go. */
export const htmlText = (html: string) =>
	decodeEntities(html.replace(BLOCK_TAG, ' ').replace(/<[^>]*>/g, ''))
		.replace(/\s+/g, ' ')
		.trim();

/**
 * Why a translated string can't be saved, or null. Text is HTML that goes onto the live site, so
 * it may carry formatting and links but not scripts, frames, styles or event handlers. Checked as
 * a browser reads it: character references decoded, any case, quotes or none.
 */
export function unsafeHtml(value: string): string | null {
	const html = decodeForCheck(value);
	if (CODE_TAG.test(html)) {
		return 'Text can only contain formatting and links, not scripts, frames or styles.';
	}
	if (new RegExp(HANDLER, 'i').test(html)) {
		return "Text can't contain event handlers (on… attributes).";
	}
	if (SCRIPT_ADDRESS.test(html)) {
		return 'Links must be web addresses, not javascript: or data: ones.';
	}
	if (STYLE_CODE.test(html)) {
		return "Styles can't load addresses or code.";
	}
	return null;
}

const CODE_TAG =
	/<\s*(?:script|style|iframe|frame|frameset|object|embed|applet|link|meta|base|form|svg|math|template|noscript|wf-component)[\s/>]/i;
const SCRIPT_ADDRESS = new RegExp(scriptAddress(['javascript:', 'vbscript:', 'data:']), 'i');
/** A style attribute that loads something or runs legacy CSS code. */
const STYLE_CODE =
	/<[^>]*[\s/"']style\s*=[^>]*(?:url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding)/i;

const TAG_LABELS: Record<string, string> = {
	h1: 'Heading',
	h2: 'Heading',
	h3: 'Heading',
	h4: 'Heading',
	h5: 'Heading',
	h6: 'Heading',
	p: 'Paragraph',
	a: 'Link',
	li: 'List item',
	blockquote: 'Quote',
	figcaption: 'Caption',
	label: 'Field label'
};

/** What a string is, for its label: a text node by its element, others by their kind. */
export function stringLabel(s: Pick<ContentString, 'kind' | 'label' | 'value'>): string {
	if (s.kind !== 'text') return s.label;
	const tag = /^\s*<([a-z][a-z0-9]*)/i.exec(s.value)?.[1]?.toLowerCase();
	return (tag && TAG_LABELS[tag]) || 'Text';
}
