// Edits a set of named strings (a page's or component's texts, a page's settings) against the
// values they started from, with conflicts like the CMS item editor: saves send only what
// changed, with the starting values, and a collision shows the other person's version.
import { SvelteSet } from 'svelte/reactivity';

export class StringsEditor {
	base = $state<Record<string, string>>({});
	draft = $state<Record<string, string>>({});
	/** key → the other person's value, for strings that collided with this person's edit. */
	conflicts = $state<Record<string, string>>({});
	#force = new SvelteSet<string>();

	constructor(values: Record<string, string>) {
		this.base = { ...values };
		this.draft = { ...values };
	}

	isDirty = (key: string) => this.draft[key] !== this.base[key];
	dirtyKeys = $derived(Object.keys(this.draft).filter((k) => this.draft[k] !== this.base[k]));
	dirty = $derived(this.dirtyKeys.length > 0);
	hasConflicts = $derived(Object.keys(this.conflicts).length > 0);

	set(key: string, value: string) {
		this.draft[key] = value;
	}

	/** What to save: the changed strings, the values they started from, and "keep mine" keys. */
	changes() {
		const values: Record<string, string> = {};
		const base: Record<string, string> = {};
		for (const key of this.dirtyKeys) {
			values[key] = this.draft[key];
			base[key] = this.base[key];
		}
		return { values, base, force: [...this.#force].filter((k) => k in values) };
	}

	/** Fresh values from Webflow: strings nobody is editing here follow them. */
	receive(values: Record<string, string>) {
		for (const [key, value] of Object.entries(values)) {
			if (!(key in this.base) || !this.isDirty(key)) {
				this.base[key] = value;
				this.draft[key] = value;
			}
		}
	}

	saved(values: Record<string, string>) {
		for (const [key, value] of Object.entries(values)) {
			this.base[key] = value;
			this.#force.delete(key);
		}
	}

	conflict(list: { key: string; theirs: string }[]) {
		for (const { key, theirs } of list) this.conflicts[key] = theirs;
	}

	resolve(key: string, keep: 'mine' | 'theirs') {
		const theirs = this.conflicts[key];
		delete this.conflicts[key];
		if (keep === 'theirs') {
			this.base[key] = theirs;
			this.draft[key] = theirs;
		} else {
			this.#force.add(key);
		}
	}

	discard() {
		this.draft = { ...this.base };
		this.conflicts = {};
		this.#force.clear();
	}
}
