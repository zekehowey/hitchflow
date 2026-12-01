// The editor's rules for several people editing one item at once.
import { describe, expect, it } from 'vitest';
import { ItemEditor } from '../../src/lib/cms/editor.svelte';
import type { CmsField } from '../../src/lib/cms/types';

const field = (slug: string, type = 'PlainText', extra: Partial<CmsField> = {}): CmsField => ({
	id: slug,
	slug,
	displayName: slug,
	type,
	isRequired: false,
	isEditable: true,
	helpText: null,
	validations: null,
	...extra
});
const fields = [
	field('name', 'PlainText', { isRequired: true }),
	field('slug', 'PlainText', { isRequired: true }),
	field('summary'),
	field('body', 'RichText')
];
const start = { name: 'Post', slug: 'post', summary: 'Short', body: '<p>Hi</p>' };

describe('ItemEditor', () => {
	it("applies other people's saves to fields this person hasn't touched", () => {
		const editor = new ItemEditor(fields, start);
		editor.set('summary', 'Mine');
		editor.receive({ ...start, name: 'Renamed by Ana' });
		expect(editor.draft.name).toBe('Renamed by Ana');
		expect(editor.isDirty('name')).toBe(false);
		expect(editor.draft.summary).toBe('Mine');
		expect(editor.hasConflicts).toBe(false);
	});

	it('flags a field both people changed, and resolves it either way', () => {
		const editor = new ItemEditor(fields, start);
		editor.set('summary', 'Mine');
		editor.receive({ ...start, summary: 'Theirs' });
		expect(editor.conflicts).toEqual({ summary: 'Theirs' });

		editor.resolve('summary', 'mine');
		expect(editor.draft.summary).toBe('Mine');
		// The save will now pass the server's check: base is their value.
		expect(editor.changes()).toEqual({
			fieldData: { summary: 'Mine' },
			base: { summary: 'Theirs' },
			force: ['summary']
		});

		editor.set('summary', 'Mine again');
		editor.receive({ ...start, summary: 'Theirs, edited' });
		editor.resolve('summary', 'theirs');
		expect(editor.draft.summary).toBe('Theirs, edited');
		expect(editor.dirty).toBe(false);
	});

	it('treats identical changes as agreement, not a conflict', () => {
		const editor = new ItemEditor(fields, start);
		editor.set('summary', 'Same');
		editor.receive({ ...start, summary: 'Same' });
		expect(editor.hasConflicts).toBe(false);
		expect(editor.dirty).toBe(false);
	});

	it("accepts the server's tidied version of its own save", () => {
		const editor = new ItemEditor(fields, start);
		editor.set('body', '<p>Hello<br></p>');
		const { fieldData } = editor.changes();
		editor.begin(fieldData);
		// Webflow returns the rich text slightly differently than it was sent.
		editor.receive({ ...start, body: '<p>Hello<br/></p>' });
		editor.saved(fieldData);
		expect(editor.hasConflicts).toBe(false);
		expect(editor.dirty).toBe(false);
		expect(editor.draft.body).toBe('<p>Hello<br/></p>');
	});

	it('keeps typing that happened during a save', () => {
		const editor = new ItemEditor(fields, start);
		editor.set('summary', 'First');
		const { fieldData } = editor.changes();
		editor.begin(fieldData);
		editor.set('summary', 'First and more');
		editor.receive({ ...start, summary: 'First' });
		editor.saved(fieldData);
		expect(editor.draft.summary).toBe('First and more');
		expect(editor.changes().base).toEqual({ summary: 'First' });
		expect(editor.hasConflicts).toBe(false);
	});

	it('sends only changed fields, and blocks invalid ones', () => {
		const editor = new ItemEditor(fields, start);
		expect(editor.changes().fieldData).toEqual({});
		editor.set('name', '');
		editor.set('slug', 'Not A Slug');
		expect(editor.errors).toEqual({
			name: 'name is required.',
			slug: 'Use lowercase letters, numbers and hyphens.'
		});
		editor.discard();
		expect(editor.valid).toBe(true);
		expect(editor.dirty).toBe(false);
	});
});
