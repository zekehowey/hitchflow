// CMS rich text as HTML the app can show. It's written by other people (and by anyone with
// Webflow access), so it's sanitized, and the few things DOMPurify allows that could still act
// on the app are removed too: frames from other sites and styles that lift content out of place.
import DOMPurify, { type DOMPurify as Purifier } from 'dompurify';

/** Players Webflow's rich text embeds videos from. Other frames are dropped. */
const FRAME_HOSTS = new Set([
	'cdn.embedly.com',
	'www.youtube.com',
	'youtube.com',
	'www.youtube-nocookie.com',
	'player.vimeo.com',
	'fast.wistia.net',
	'www.loom.com'
]);

/** Inline styles that could overlay the app (a fake sign-in box) or load something. */
export const RISKY_STYLE =
	/(?:^|[;\s{])(?:position|z-index|inset(?:-[a-z-]+)?|top|right|bottom|left|transform|translate|scale|filter|clip-path|mask)\s*:|url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding/i;

export function frameAllowed(src: string) {
	try {
		const u = new URL(src, 'https://invalid.example');
		return u.protocol === 'https:' && FRAME_HOSTS.has(u.hostname);
	} catch {
		return false;
	}
}

let purify: Purifier | null = null;

function purifier() {
	if (purify) return purify;
	purify = DOMPurify(window);
	purify.addHook('uponSanitizeElement', (node, data) => {
		if (data.tagName !== 'iframe') return;
		const frame = node as Element;
		const src = frame.getAttribute('src') ?? '';
		// Webflow writes some embeds protocol-relative (//cdn.embedly.com/…).
		if (!frameAllowed(src.startsWith('//') ? `https:${src}` : src)) frame.remove();
	});
	purify.addHook('afterSanitizeAttributes', (node) => {
		if (node.hasAttribute('style') && RISKY_STYLE.test(node.getAttribute('style') ?? '')) {
			node.removeAttribute('style');
		}
		if (node.tagName === 'IFRAME') {
			const src = node.getAttribute('src') ?? '';
			if (src.startsWith('//')) node.setAttribute('src', `https:${src}`);
			node.setAttribute(
				'sandbox',
				'allow-scripts allow-same-origin allow-presentation allow-popups'
			);
			node.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
		}
		if (node.tagName === 'A' && node.getAttribute('target') === '_blank') {
			node.setAttribute('rel', 'noopener noreferrer');
		}
	});
	return purify;
}

export function richTextHtml(html: string): string {
	return purifier().sanitize(html, {
		ADD_TAGS: ['iframe'],
		ADD_ATTR: ['allow', 'allowfullscreen', 'frameborder', 'target'],
		FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
		FORBID_ATTR: ['srcdoc']
	});
}
