// @vitest-environment happy-dom
// Round trip of Webflow rich text through the editor: what the editor does not edit must come
// back unchanged, so opening and saving an item never damages its content.
import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { blockKind, imageFigure, richTextExtensions } from '../../src/lib/cms/rich-text';

const figure =
	'<figure class="w-richtext-align-fullwidth w-richtext-figure-type-image" style="max-width:1200px" data-rt-type="image" data-rt-align="fullwidth" data-rt-max-width="1200px"><div><img src="https://cdn.prod.website-files.com/a/b_photo.jpg" loading="lazy" alt="A ramp"></div><figcaption>Our new ramp</figcaption></figure>';
const video =
	'<figure class="w-richtext-align-center w-richtext-figure-type-video" style="padding-bottom:33.75%;width:60%" data-rt-type="video" data-rt-align="center" data-rt-dimensions="1280:720" data-page-url="https://youtu.be/x"><div><iframe allowfullscreen="true" frameborder="0" scrolling="no" src="https://www.youtube.com/embed/x" title="Video"></iframe></div></figure>';
const embed =
	'<div class="w-embed"><script>console.log("hi")</script><div class="widget"></div></div>';
const component =
	'<wf-component data-component-id="abc123"><wf-prop data-prop-id="p1">Hello</wf-prop></wf-component>';

const webflowHtml = [
	'<h2>Stair lifts</h2>',
	'<p>Regain <strong>full use</strong> of your <em>home</em>, see <a href="https://example.com" target="_blank">our guide</a>.</p>',
	figure,
	'<ul><li><p>Quiet</p></li><li><p>Safe</p></li></ul>',
	'<blockquote><p>Best install ever.</p></blockquote>',
	video,
	embed,
	component,
	'<p>E = mc<sup>2</sup> and H<sub>2</sub>O</p>'
].join('');

function roundTrip(html: string) {
	const editor = new Editor({ extensions: richTextExtensions(), content: html });
	const out = editor.getHTML();
	editor.destroy();
	return out;
}

describe('rich text round trip', () => {
	it('keeps Webflow figures, embeds and components byte for byte', () => {
		const out = roundTrip(webflowHtml);
		for (const block of [figure, video, embed, component]) expect(out).toContain(block);
	});

	it('keeps text formatting, links with their target, lists, quotes, sup and sub', () => {
		const out = roundTrip(webflowHtml);
		expect(out).toContain('<h2>Stair lifts</h2>');
		expect(out).toContain('<strong>full use</strong>');
		expect(out).toContain('<em>home</em>');
		expect(out).toContain('<a target="_blank" href="https://example.com">our guide</a>');
		expect(out).toContain('<ul><li><p>Quiet</p></li><li><p>Safe</p></li></ul>');
		expect(out).toContain('<blockquote><p>Best install ever.</p></blockquote>');
		expect(out).toContain('mc<sup>2</sup>');
		expect(out).toContain('H<sub>2</sub>O');
	});

	it('is stable: a second round trip changes nothing', () => {
		const once = roundTrip(webflowHtml);
		expect(roundTrip(once)).toBe(once);
	});

	it('builds new images in Webflow figure markup', () => {
		const html = imageFigure('https://cdn.example.com/new.png', 'New');
		expect(blockKind(html)).toBe('image');
		expect(roundTrip(`<p>a</p>${html}`)).toContain(html);
		expect(blockKind(video)).toBe('video');
		expect(blockKind(embed)).toBe('embed');
		expect(blockKind(component)).toBe('component');
	});
});
