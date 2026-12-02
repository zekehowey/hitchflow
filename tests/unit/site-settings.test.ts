// Site settings: recognising font files, naming them, the settings permission, and audit labels.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fontFileName, fontFormat } from '../../src/lib/server/webflow/fonts';
import { normalizePolicy, presetPolicy, PRESETS } from '../../src/lib/permissions/policy';
import { AUDIT_LABELS } from '../../src/lib/audit-labels';
import { sameOrigin } from '../../src/worker/same-origin';

const bytes = (head: string | number[]) =>
	new Uint8Array([
		...(typeof head === 'string' ? [...head].map((c) => c.charCodeAt(0)) : head),
		...new Array<number>(16).fill(0)
	]);

describe('font files', () => {
	it('tells the format from the first bytes, not the name', () => {
		expect(fontFormat(bytes('wOF2'))).toBe('woff2');
		expect(fontFormat(bytes('wOFF'))).toBe('woff');
		expect(fontFormat(bytes('OTTO'))).toBe('opentype');
		expect(fontFormat(bytes([0, 1, 0, 0]))).toBe('truetype');
		expect(fontFormat(bytes('true'))).toBe('truetype');
		expect(fontFormat(bytes('<svg'))).toBeNull();
		expect(fontFormat(bytes('%PDF'))).toBeNull();
		expect(fontFormat(new Uint8Array([0x77, 0x4f, 0x46, 0x32]))).toBeNull();
	});

	it('names the file after what the bytes are', () => {
		expect(fontFileName('Manrope-Regular.woff2', 'woff2')).toBe('Manrope-Regular.woff2');
		expect(fontFileName('Inter.ttf', 'woff2')).toBe('Inter.woff2');
		const sneaky = fontFileName('../../etc/passwd', 'opentype');
		expect(sneaky).not.toMatch(/[/\\]|\.\./);
		expect(sneaky.endsWith('.otf')).toBe(true);
		expect(fontFileName('.woff', 'woff')).toBe('font.woff');
		expect(fontFileName('x'.repeat(300), 'truetype')).toHaveLength(124);
	});
});

describe('worker uploads', () => {
	it('accept only requests from the app itself', () => {
		const req = (origin?: string) =>
			new Request('https://app.example/api/fonts', {
				method: 'POST',
				headers: origin ? { origin } : {}
			});
		expect(sameOrigin(req('https://app.example'))).toBe(true);
		expect(sameOrigin(req('https://evil.example'))).toBe(false);
		expect(sameOrigin(req('null'))).toBe(false);
		expect(sameOrigin(req())).toBe(false);
	});
});

describe('settings permission', () => {
	it('is off unless a role turns it on, and roles saved before it existed keep their preset', () => {
		expect(PRESETS.filter((p) => presetPolicy(p).settings)).toEqual(['manager']);
		for (const preset of PRESETS) {
			const { settings: _settings, ...saved } = presetPolicy(preset);
			expect(normalizePolicy(saved, preset).settings).toBe(preset === 'manager');
		}
		expect(normalizePolicy({ ...presetPolicy('viewer'), settings: true }, 'viewer').settings).toBe(
			true
		);
	});
});

describe('audit log labels', () => {
	it('has a label for every action the app records', () => {
		const files: string[] = [];
		const walk = (dir: string) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (/\.(ts|svelte)$/.test(entry.name)) files.push(full);
			}
		};
		walk(path.resolve(import.meta.dirname, '../../src'));
		const actions = new Set<string>();
		for (const file of files) {
			for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
				if (!/\baction:/.test(line)) continue;
				for (const m of line.matchAll(/'([a-z_]+(?:\.[a-z_]+)+)'/g)) actions.add(m[1]);
			}
		}
		expect(actions.size).toBeGreaterThan(50);
		const missing = [...actions].filter((a) => !AUDIT_LABELS[a]);
		expect(missing).toEqual([]);
	});
});
