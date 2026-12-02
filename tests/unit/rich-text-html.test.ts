// The DOM side of rich text sanitizing runs in the browser and is checked end to end; these are
// the rules it applies.
import { describe, expect, it } from 'vitest';
import { frameAllowed, RISKY_STYLE } from '../../src/lib/cms/rich-text-html';
import { isColor, webUrl } from '../../src/lib/cms/fields';

describe('rich text shown in the app', () => {
	it('allows frames only from video players, over https', () => {
		expect(frameAllowed('https://cdn.embedly.com/widgets/media.html?src=x')).toBe(true);
		expect(frameAllowed('https://www.youtube-nocookie.com/embed/abc')).toBe(true);
		expect(frameAllowed('https://player.vimeo.com/video/1')).toBe(true);
		expect(frameAllowed('http://www.youtube.com/embed/x')).toBe(false);
		expect(frameAllowed('https://www.youtube.com.evil.example/embed/x')).toBe(false);
		expect(frameAllowed('https://evil.example/login')).toBe(false);
		expect(frameAllowed('javascript:alert(1)')).toBe(false);
		expect(frameAllowed('/relative')).toBe(false);
	});

	it('drops styles that could overlay the app or load something, keeps plain ones', () => {
		for (const style of [
			'position:fixed;inset:0',
			'POSITION : absolute',
			'z-index:99',
			'top:0',
			'transform:translateY(-100px)',
			'background:url(https://x.test/t.png)',
			'width:expression(alert(1))'
		]) {
			expect(RISKY_STYLE.test(style), style).toBe(true);
		}
		for (const style of [
			'max-width:1200px',
			'color:#333',
			'text-align:center',
			'padding-top:4px'
		]) {
			expect(RISKY_STYLE.test(style), style).toBe(false);
		}
	});
});

describe('field values shown in the app', () => {
	it('links only web addresses', () => {
		expect(webUrl('https://x.test/a b')).toBe('https://x.test/a%20b');
		expect(webUrl(' http://x.test ')).toBe('http://x.test/');
		for (const bad of [
			'javascript:alert(1)',
			'JAVASCRIPT:alert(1)',
			' data:text/html,x',
			'/a',
			'x.test'
		]) {
			expect(webUrl(bad), bad).toBeNull();
		}
	});

	it('draws a swatch only for real colors', () => {
		for (const ok of ['#1d4ed8', '#fff', 'rgba(0, 0, 0, 0.5)', 'hsl(210 50% 40%)']) {
			expect(isColor(ok), ok).toBe(true);
		}
		for (const bad of [
			'red;position:fixed;inset:0',
			'url(https://x.test)',
			'#12345',
			'rgb(1,2,3);x:y'
		]) {
			expect(isColor(bad), bad).toBe(false);
		}
	});
});
