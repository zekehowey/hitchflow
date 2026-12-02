// A remote query's latest result, kept on screen while the next one loads, so changing a filter
// dims the page instead of blanking it. Create it during component setup.

/** What a remote query offers the page (structurally, so the browser needs no server types). */
export interface QueryLike<T> {
	readonly current: T | undefined;
	readonly error: unknown;
	refresh(): Promise<void>;
}

export class Held<T> {
	#last = $state<{ scope: string; value: T } | null>(null);
	#query: () => QueryLike<T> | null;
	#scope: () => string;

	/**
	 * `query` returns the current query (or null while it shouldn't run yet); `scope` names what a
	 * result belongs to (the site), so another site's numbers are never shown.
	 */
	constructor(query: () => QueryLike<T> | null, scope: () => string) {
		this.#query = query;
		this.#scope = scope;
		$effect(() => {
			const value = this.#query()?.current;
			if (value !== undefined) this.#last = { scope: this.#scope(), value };
		});
	}

	get query() {
		return this.#query();
	}

	/** The current result, or the one before it while the new one loads. */
	get data(): T | undefined {
		const current = this.#query()?.current;
		if (current !== undefined) return current;
		return this.#last?.scope === this.#scope() ? this.#last.value : undefined;
	}

	/** Showing an older result while a new one loads. */
	get stale(): boolean {
		return this.#query()?.current === undefined && this.data !== undefined;
	}

	get error() {
		return this.#query()?.error;
	}

	/** The current query has its result, so the next section may ask for its own. */
	get done(): boolean {
		const q = this.#query();
		return !!q && (q.current !== undefined || q.error !== undefined);
	}
}
