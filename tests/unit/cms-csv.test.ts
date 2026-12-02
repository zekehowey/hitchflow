import { describe, expect, it } from 'vitest';
import {
	csvLine,
	detectDelimiter,
	parseCsv,
	readCell,
	safeCell,
	toCsv
} from '../../src/lib/cms/csv';
import {
	cellOf,
	importable,
	sameFieldValue,
	textToHtml,
	valueOf
} from '../../src/lib/cms/csv-values';
import {
	planRows,
	rowKeys,
	type ExistingItem,
	type PlanContext
} from '../../src/lib/server/cms/import';
import type { CmsField } from '../../src/lib/cms/types';

const field = (slug: string, type: string, extra: Partial<CmsField> = {}): CmsField => ({
	id: slug,
	slug,
	displayName: slug[0].toUpperCase() + slug.slice(1),
	type,
	isRequired: false,
	isEditable: true,
	helpText: null,
	validations: null,
	...extra
});

describe('CSV files', () => {
	it('round-trips quotes, commas, line breaks and blank cells', () => {
		const rows = [
			['Name', 'Body', 'Empty'],
			['Ada, Countess', 'Line one\nLine "two"', ''],
			[' padded ', '', 'x']
		];
		expect(parseCsv(toCsv(rows))).toEqual(rows);
	});

	it('reads byte-order marks, CRLF, a missing last line break and blank lines', () => {
		expect(parseCsv('﻿a,b\r\n1,2\r\n\r\n3,4')).toEqual([
			['a', 'b'],
			['1', '2'],
			['3', '4']
		]);
	});

	it('detects semicolon and tab separated files', () => {
		expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
		expect(detectDelimiter('a\tb\n1\t2')).toBe('\t');
		expect(detectDelimiter('"a;b",c\n1,2')).toBe(',');
		expect(parseCsv('Name;Price\n"Tea; green";3')).toEqual([
			['Name', 'Price'],
			['Tea; green', '3']
		]);
	});

	it('guards cells that spreadsheets would run as formulas, and undoes it on import', () => {
		for (const text of ['=HYPERLINK("x")', '+1', '-2+3', '@SUM(A1)']) {
			expect(safeCell(text).startsWith("'")).toBe(true);
			expect(readCell(safeCell(text))).toBe(text);
		}
		expect(safeCell('Hello')).toBe('Hello');
		expect(readCell("'quoted")).toBe("'quoted");
		expect(csvLine(['a b', 'c'])).toBe('a b,c');
	});
});

describe('CSV cells', () => {
	const option = field('stage', 'Option', {
		validations: {
			options: [
				{ id: 'o1', name: 'Idea' },
				{ id: 'o2', name: 'Ready' }
			]
		}
	});
	const author = field('author', 'Reference', { validations: { collectionId: 'authors' } });
	const tags = field('tags', 'MultiReference', { validations: { collectionId: 'tags' } });
	const items: Record<string, Record<string, string>> = {
		authors: { 'ada-lovelace': 'a1', a1: 'a1' },
		tags: { design: 't1', t1: 't1', code: 't2', t2: 't2' }
	};
	const ref = (collectionId: string, key: string) => items[collectionId]?.[key] ?? null;
	const slugOf = (id: string) => ({ a1: 'ada-lovelace', t1: 'design', t2: 'code' })[id];

	it('exports options by name, references by slug and images by URL', () => {
		expect(cellOf(option, 'o2', slugOf)).toBe('Ready');
		expect(cellOf(author, 'a1', slugOf)).toBe('ada-lovelace');
		expect(cellOf(tags, ['t1', 't2'], slugOf)).toBe('design; code');
		expect(cellOf(field('cover', 'Image'), { fileId: 'f', url: 'https://x/a.png' }, slugOf)).toBe(
			'https://x/a.png'
		);
		expect(
			cellOf(
				field('gallery', 'MultiImage'),
				[{ url: 'https://x/1' }, { url: 'https://x/2' }],
				slugOf
			)
		).toBe('https://x/1; https://x/2');
		expect(cellOf(field('on', 'Switch'), false, slugOf)).toBe('false');
		expect(cellOf(field('n', 'Number'), 0, slugOf)).toBe('0');
		expect(cellOf(field('t', 'PlainText'), null, slugOf)).toBe('');
	});

	it('imports what it exports', () => {
		expect(valueOf(option, 'ready', ref)).toEqual({ ok: true, value: 'o2' });
		expect(valueOf(author, 'Ada Lovelace', ref)).toEqual({ ok: true, value: 'a1' });
		expect(valueOf(tags, 'design; code\ndesign', ref)).toEqual({ ok: true, value: ['t1', 't2'] });
		expect(valueOf(field('cover', 'Image'), 'https://x/a.png', ref)).toEqual({
			ok: true,
			value: { url: 'https://x/a.png' }
		});
		expect(valueOf(field('n', 'Number'), '1,234.5', ref)).toEqual({ ok: true, value: 1234.5 });
		expect(valueOf(field('on', 'Switch'), 'Yes', ref)).toEqual({ ok: true, value: true });
		expect(valueOf(field('d', 'DateTime'), '2025-03-04', ref)).toEqual({
			ok: true,
			value: '2025-03-04T00:00:00.000Z'
		});
		expect(valueOf(field('l', 'Link'), 'webflow.com/blog', ref)).toEqual({
			ok: true,
			value: 'https://webflow.com/blog'
		});
	});

	it('explains values it cannot use', () => {
		expect(valueOf(option, 'Done', ref)).toEqual({ ok: false, error: 'not one of Idea, Ready' });
		expect(valueOf(tags, 'design; nope', ref)).toMatchObject({ ok: false });
		expect(valueOf(field('n', 'Number'), 'ten', ref)).toMatchObject({ ok: false });
		expect(valueOf(field('d', 'DateTime'), '03/04/2025', ref)).toMatchObject({ ok: false });
		expect(valueOf(field('e', 'Email'), 'nobody', ref)).toMatchObject({ ok: false });
		expect(valueOf(field('l', 'Link'), 'javascript:alert(1)', ref)).toMatchObject({ ok: false });
		expect(valueOf(field('c', 'Color'), 'red; drop', ref)).toMatchObject({ ok: false });
	});

	it('turns plain text into rich text, escaping it', () => {
		expect(textToHtml('One <b>\nline\n\nTwo')).toBe('<p>One &lt;b&gt;<br>line</p><p>Two</p>');
		expect(valueOf(field('body', 'RichText'), '<p>Kept</p>', ref)).toEqual({
			ok: true,
			value: '<p>Kept</p>'
		});
	});

	it('compares values the way people see them', () => {
		const image = field('cover', 'Image');
		expect(
			sameFieldValue(image, { fileId: 'f', url: 'https://x/a', alt: 'A' }, { url: 'https://x/a' })
		).toBe(true);
		expect(sameFieldValue(field('n', 'Number'), 3, 3.0)).toBe(true);
		expect(
			sameFieldValue(field('d', 'DateTime'), '2025-03-04T00:00:00Z', '2025-03-04T00:00:00.000Z')
		).toBe(true);
		expect(sameFieldValue(field('on', 'Switch'), null, false)).toBe(true);
	});

	it('leaves fields Webflow computes out of imports', () => {
		expect(importable(field('t', 'PlainText'))).toBe(true);
		expect(importable(field('u', 'User'))).toBe(false);
		expect(importable(field('t', 'PlainText', { isEditable: false }))).toBe(false);
	});
});

describe('import plans', () => {
	const fields = [
		field('name', 'PlainText', { isRequired: true }),
		field('slug', 'PlainText', { isRequired: true }),
		field('summary', 'PlainText'),
		field('rating', 'Number', { isRequired: true })
	];
	const item = (id: string, slug: string, extra: Partial<ExistingItem> = {}): ExistingItem => ({
		id,
		slug,
		name: slug,
		fieldData: { name: slug, slug, summary: 'Old', rating: 3 },
		inScope: true,
		...extra
	});
	const existing = [
		item('i1', 'first'),
		item('i2', 'second'),
		item('i3', 'theirs', { inScope: false })
	];
	const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
		fields,
		columns: ['_id', 'name', 'slug', 'summary', 'rating'],
		mode: 'upsert',
		blanks: 'keep',
		byId: new Map(existing.map((e) => [e.id, e])),
		bySlug: new Map(existing.map((e) => [e.slug, e])),
		ref: () => null,
		canCreate: true,
		canEdit: true,
		createQuota: null,
		...over
	});
	const row = (line: number, ...cells: string[]) => ({ line, cells });

	it('updates matched items with only the fields that changed', () => {
		const [plan] = planRows([row(2, 'i1', 'first', 'first', 'New', '3')], ctx());
		expect(plan).toMatchObject({
			action: 'update',
			itemId: 'i1',
			fieldData: { summary: 'New' },
			before: { summary: 'Old' }
		});
	});

	it('matches by slug when the ID is from another site, and creates the rest', () => {
		const plans = planRows(
			[row(2, 'zzzzzzzz', 'second', 'second', 'Old', '3'), row(3, '', 'Brand new', '', 'Hi', '5')],
			ctx()
		);
		expect(plans[0]).toMatchObject({ action: 'unchanged', itemId: 'i2' });
		expect(plans[1]).toMatchObject({
			action: 'create',
			fieldData: { name: 'Brand new', slug: 'brand-new', summary: 'Hi', rating: 5 }
		});
	});

	it('keeps or clears fields for blank cells', () => {
		const cells = row(2, 'i1', '', '', '', '');
		expect(planRows([cells], ctx())[0]).toMatchObject({ action: 'unchanged' });
		expect(
			planRows([cells], ctx({ blanks: 'clear', columns: ['_id', null, null, 'summary', null] }))[0]
		).toMatchObject({
			action: 'update',
			fieldData: { summary: null }
		});
	});

	it('refuses items outside the role’s scope and duplicate slugs in the file', () => {
		const plans = planRows(
			[
				row(2, '', 'Theirs', 'theirs', 'Mine now', '1'),
				row(3, '', 'Twin', 'twin', '', '1'),
				row(4, '', 'Twin again', 'twin', '', '1')
			],
			ctx()
		);
		expect(plans[0]).toMatchObject({ action: 'error' });
		expect(plans[1]).toMatchObject({ action: 'create' });
		expect(plans[2]).toMatchObject({
			action: 'error',
			errors: [expect.stringContaining('Line 3')]
		});
	});

	it('follows the mode, the role’s rights and its item limit', () => {
		const rows = [
			row(2, 'i1', 'first', 'first', 'New', '3'),
			row(3, '', 'A', '', '', '1'),
			row(4, '', 'B', '', '', '1')
		];
		expect(planRows(rows, ctx({ mode: 'create' })).map((p) => p.action)).toEqual([
			'skip',
			'create',
			'create'
		]);
		expect(planRows(rows, ctx({ mode: 'update' })).map((p) => p.action)).toEqual([
			'update',
			'skip',
			'skip'
		]);
		expect(planRows(rows, ctx({ canEdit: false })).map((p) => p.action)).toEqual([
			'error',
			'create',
			'create'
		]);
		expect(planRows(rows, ctx({ createQuota: 1 })).map((p) => p.action)).toEqual([
			'update',
			'create',
			'error'
		]);
	});

	it('requires a name and required fields for new items, and reports bad cells', () => {
		const plans = planRows(
			[
				row(2, '', '', 'no-name', '', '1'),
				row(3, '', 'No rating', '', '', ''),
				row(4, '', 'Bad', '', '', 'ten')
			],
			ctx()
		);
		expect(plans[0]).toMatchObject({ action: 'error', errors: ['Name is required.'] });
		expect(plans[1]).toMatchObject({ action: 'error', errors: ['Rating is required.'] });
		expect(plans[2]).toMatchObject({ action: 'error', errors: ['Rating: not a number'] });
	});

	it('applies the role’s rich text limits', () => {
		const rich = [...fields, field('body', 'RichText')];
		const plans = planRows([row(2, '', 'Post', '', '', '1', '<h2>Big</h2>')], {
			...ctx(),
			fields: rich,
			columns: ['_id', 'name', 'slug', 'summary', 'rating', 'body'],
			richText: (f, value) =>
				f.type === 'RichText' && String(value).includes('<h2') ? 'No headings.' : null
		});
		expect(plans[0]).toMatchObject({ action: 'error', errors: ['No headings.'] });
	});

	it('finds the keys rows match on', () => {
		expect(rowKeys(['_id', 'name'], ['abc', 'Hello World'])).toEqual({
			id: 'abc',
			slug: 'hello-world'
		});
		expect(rowKeys(['slug'], ["'-x"])).toEqual({ id: '', slug: 'x' });
	});
});
