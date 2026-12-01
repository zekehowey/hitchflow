import { brandAssetUrl, type Branding } from '#lib/branding.js';
import { FONT_CSS, STYLE_CSS } from '#lib/theme/assets.js';
import { buildThemeCss, htmlAttributes, normalizePreset } from '#lib/theme/catalog.js';
import defaultMark from '#lib/assets/hitchflow-mark.svg';

const escapeHtml = (value: string) =>
	value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');

/**
 * The app renders in the browser, so the server only sends a shell. These tags put the saved
 * branding into that shell, so the first paint is already branded. The root layout renders
 * the same tags reactively and removes these (`data-hitchflow-boot`) once it has mounted.
 */
export function themeHead(branding: Branding): { head: string; htmlAttrs: string } {
	const preset = normalizePreset(branding.preset);
	const fonts = [...new Set([preset.font, preset.fontHeading])]
		.filter((f) => f !== 'inherit')
		.map((f) => FONT_CSS[f])
		.filter(Boolean);
	const favicon = brandAssetUrl(branding.mark) ?? defaultMark;
	const head = [
		`<title data-hitchflow-boot>${escapeHtml(branding.productName)}</title>`,
		`<link data-hitchflow-boot rel="icon" href="${escapeHtml(favicon)}" />`,
		`<link data-hitchflow-boot rel="stylesheet" href="${STYLE_CSS[preset.style]}" />`,
		...fonts.map((href) => `<link data-hitchflow-boot rel="stylesheet" href="${href}" />`),
		// Built from fixed palette values only (no user text), see buildThemeCss.
		`<style data-hitchflow-boot>${buildThemeCss(preset)}</style>`
	].join('\n\t\t');
	const htmlAttrs = Object.entries(htmlAttributes(preset))
		.map(([k, v]) => `${k}="${escapeHtml(v)}"`)
		.join(' ');
	return { head, htmlAttrs };
}
