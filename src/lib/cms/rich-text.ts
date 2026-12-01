// Tiptap setup for Webflow rich text.
//
// Webflow stores images and videos as <figure> blocks with its own classes and data attributes,
// custom code as <div class="w-embed">, and components as <wf-component>. The editor would
// otherwise rebuild (and lose) those, so they become atomic "Webflow blocks": shown as a preview,
// movable and deletable, and written back byte for byte. Everything else is ordinary editing.
import { Node, type Extensions } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';

/** Elements kept verbatim. Order matters only for readability; all match at high priority. */
export const PRESERVED_SELECTORS = [
	'figure',
	'div.w-embed',
	'div[data-rt-embed-type]',
	'wf-component',
	'iframe',
	'script'
];

export type BlockKind = 'image' | 'video' | 'embed' | 'component';

function parse(html: string): Element | null {
	const template = document.createElement('template');
	template.innerHTML = html;
	return template.content.firstElementChild;
}

export function blockKind(html: string): BlockKind {
	const el = parse(html);
	if (!el) return 'embed';
	if (el.tagName.toLowerCase() === 'wf-component') return 'component';
	if (el.tagName.toLowerCase() === 'figure') {
		const type = el.getAttribute('data-rt-type') ?? el.className;
		if (/video/.test(type) || el.querySelector('iframe')) return 'video';
		return 'image';
	}
	return 'embed';
}

const LABELS: Record<BlockKind, string> = {
	image: 'Image',
	video: 'Video',
	embed: 'Custom code',
	component: 'Component'
};

/** A safe preview: built from parsed attributes, never by injecting the stored HTML. */
function preview(html: string): HTMLElement {
	const dom = document.createElement('div');
	dom.className = 'cms-rt-block';
	dom.contentEditable = 'false';
	const kind = blockKind(html);
	dom.dataset.kind = kind;
	const el = parse(html);
	const img = el?.querySelector('img') ?? (el?.tagName === 'IMG' ? el : null);
	const src = img?.getAttribute('src');
	if (kind === 'image' && src && /^https?:\/\//.test(src)) {
		const image = document.createElement('img');
		image.src = src;
		image.alt = img?.getAttribute('alt') ?? '';
		image.loading = 'lazy';
		dom.appendChild(image);
		const caption = el?.querySelector('figcaption')?.textContent?.trim();
		if (caption) {
			const c = document.createElement('p');
			c.className = 'cms-rt-caption';
			c.textContent = caption;
			dom.appendChild(c);
		}
	} else {
		const label = document.createElement('p');
		label.className = 'cms-rt-label';
		const frame = el?.querySelector('iframe') ?? (el?.tagName === 'IFRAME' ? el : null);
		const detail =
			kind === 'video'
				? (frame?.getAttribute('src') ?? '')
				: kind === 'component'
					? (el?.getAttribute('data-component-id') ?? '')
					: 'kept exactly as written in Webflow';
		label.textContent = `${LABELS[kind]}${detail ? ' · ' + detail : ''}`;
		dom.appendChild(label);
	}
	return dom;
}

export const WebflowBlock = Node.create({
	name: 'webflowBlock',
	group: 'block',
	atom: true,
	selectable: true,
	draggable: true,

	addAttributes() {
		return {
			html: {
				default: '',
				parseHTML: (element) => element.outerHTML,
				rendered: false
			}
		};
	},

	parseHTML() {
		return PRESERVED_SELECTORS.map((tag) => ({ tag, priority: 1000 }));
	},

	renderHTML({ node }) {
		return parse(node.attrs.html as string) ?? ['div'];
	},

	addNodeView() {
		return ({ node }) => ({ dom: preview(node.attrs.html as string) });
	}
});

/** A new image block in Webflow's own figure markup. */
export function imageFigure(url: string, alt = ''): string {
	const figure = document.createElement('figure');
	figure.className = 'w-richtext-align-center w-richtext-figure-type-image';
	figure.setAttribute('data-rt-type', 'image');
	figure.setAttribute('data-rt-align', 'center');
	const wrap = document.createElement('div');
	const img = document.createElement('img');
	img.src = url;
	img.alt = alt;
	img.loading = 'lazy';
	wrap.appendChild(img);
	figure.appendChild(wrap);
	return figure.outerHTML;
}

export function richTextExtensions(): Extensions {
	return [
		StarterKit.configure({
			// Webflow's rich text has no underline or strikethrough; keep what it does have.
			underline: false,
			// Don't append an empty paragraph to content that ends in a list or figure.
			trailingNode: false,
			link: {
				openOnClick: false,
				autolink: true,
				// Keep whatever target/rel the link already had instead of Tiptap's defaults.
				HTMLAttributes: { target: null, rel: null, class: null }
			}
		}),
		Superscript,
		Subscript,
		WebflowBlock
	];
}
