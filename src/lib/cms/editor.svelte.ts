// The state of one item being edited, built so several people can edit at once:
//
// - `base` is what the server had when each field was last seen; `draft` is what this person sees.
// - When someone else's save arrives (realtime refresh), fields this person hasn't touched update
//   in place. A field they have touched and someone else changed becomes a conflict to resolve.
// - A save sends only changed fields with their base values; the server refuses fields whose
//   base no longer matches Webflow (see src/lib/server/cms/write.ts).
import { SvelteSet } from 'svelte/reactivity';
import { SLUG_PATTERN, sameValue } from './values.js';
import type { CmsField } from './types.js';

export type FieldData = Record<string, unknown>;

/** Webflow's three ways to save: hold back as a draft, queue for the next publish, publish now. */
export type SaveMode = 'draft' | 'save' | 'publish';

export class ItemEditor {
	fields: CmsField[];
	base = $state<FieldData>({});
	draft = $state<FieldData>({});
	/** slug → the other person's value, for fields that collided with this person's edit. */
	conflicts = $state<Record<string, unknown>>({});
	/** Fields to overwrite on the next save ("keep mine" after a conflict). */
	#force = new SvelteSet<string>();
	/** Shown after a failed save attempt, so errors don't appear while someone is still typing. */
	showErrors = $state(false);
	/** Fields being saved right now: their echo from the server is ours, not someone else's. */
	#inflight: FieldData | null = null;

	constructor(fields: CmsField[], fieldData: FieldData) {
		this.fields = fields;
		this.base = structuredClone<FieldData>($state.snapshot(fieldData));
		this.draft = structuredClone<FieldData>($state.snapshot(fieldData));
	}

	isDirty(slug: string): boolean {
		return !sameValue(this.draft[slug], this.base[slug]);
	}

	dirtySlugs = $derived.by(() => this.fields.map((f) => f.slug).filter((s) => this.isDirty(s)));
	dirty = $derived(this.dirtySlugs.length > 0);
	hasConflicts = $derived(Object.keys(this.conflicts).length > 0);

	set(slug: string, value: unknown) {
		this.draft[slug] = value;
	}

	/** Fresh field data from the server, after anyone's save or a sync. */
	receive(fieldData: FieldData) {
		for (const { slug } of this.fields) {
			const server = fieldData[slug];
			if (this.#inflight && slug in this.#inflight) {
				// Our own save coming back (Webflow may tidy the value, e.g. rich text markup).
				const untouched = sameValue(this.draft[slug], this.#inflight[slug]);
				this.base[slug] = structuredClone($state.snapshot(server));
				if (untouched) this.draft[slug] = structuredClone($state.snapshot(server));
				continue;
			}
			if (sameValue(server, this.base[slug])) continue;
			if (!this.isDirty(slug) && !(slug in this.conflicts)) {
				this.base[slug] = structuredClone($state.snapshot(server));
				this.draft[slug] = structuredClone($state.snapshot(server));
			} else if (sameValue(server, this.draft[slug])) {
				// They made the same change (or this is our own save coming back).
				this.base[slug] = structuredClone($state.snapshot(server));
				delete this.conflicts[slug];
			} else {
				this.conflicts[slug] = structuredClone($state.snapshot(server));
			}
		}
	}

	/** The server refused these fields: someone changed them since this person opened the item. */
	conflict(found: { slug: string; theirs: unknown }[]) {
		for (const { slug, theirs } of found) this.conflicts[slug] = theirs;
	}

	resolve(slug: string, keep: 'mine' | 'theirs') {
		const theirs = this.conflicts[slug];
		delete this.conflicts[slug];
		this.base[slug] = theirs;
		if (keep === 'theirs') {
			this.draft[slug] = structuredClone($state.snapshot(theirs));
			this.#force.delete(slug);
		} else {
			this.#force.add(slug);
		}
	}

	/** What to send: changed fields, their base values, and fields to force. */
	changes() {
		const fieldData: FieldData = {};
		const base: FieldData = {};
		for (const slug of this.dirtySlugs) {
			fieldData[slug] = $state.snapshot(this.draft[slug]);
			base[slug] = $state.snapshot(this.base[slug]) ?? null;
		}
		return { fieldData, base, force: [...this.#force].filter((s) => s in fieldData) };
	}

	/** A save is starting with these values. */
	begin(sent: FieldData) {
		this.#inflight = sent;
	}

	/** The save went through. Base values were updated by receive() if the echo arrived first. */
	saved(sent: FieldData) {
		for (const [slug, value] of Object.entries(sent)) {
			if (sameValue(this.draft[slug], value) && this.isDirty(slug)) this.base[slug] = value;
		}
		this.#inflight = null;
		this.#force.clear();
		this.showErrors = false;
	}

	/** The save failed or was refused. */
	failed() {
		this.#inflight = null;
	}

	discard() {
		this.draft = structuredClone<FieldData>($state.snapshot(this.base));
		this.conflicts = {};
		this.#force.clear();
		this.showErrors = false;
	}

	/** Problems that block saving, by field slug. */
	errors = $derived.by(() => {
		const out: Record<string, string> = {};
		for (const field of this.fields) {
			const value = this.draft[field.slug];
			const empty =
				value === null ||
				value === undefined ||
				(typeof value === 'string' && value.trim() === '') ||
				(Array.isArray(value) && value.length === 0);
			const rules = (field.validations ?? {}) as { maxLength?: number; minLength?: number };
			if (field.isRequired && empty) out[field.slug] = `${field.displayName} is required.`;
			else if (field.slug === 'slug' && typeof value === 'string' && !SLUG_PATTERN.test(value)) {
				out[field.slug] = 'Use lowercase letters, numbers and hyphens.';
			} else if (typeof value === 'string' && rules.maxLength && value.length > rules.maxLength) {
				out[field.slug] = `At most ${rules.maxLength} characters.`;
			} else if (
				typeof value === 'string' &&
				!empty &&
				rules.minLength &&
				value.length < rules.minLength
			) {
				out[field.slug] = `At least ${rules.minLength} characters.`;
			}
		}
		return out;
	});
	valid = $derived(Object.keys(this.errors).length === 0);
}
