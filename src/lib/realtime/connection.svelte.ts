/* eslint-disable svelte/prefer-svelte-reactivity -- the Set, Map and URL here are internal, not reactive state */
import { createContext } from 'svelte';
import {
	PING,
	PONG,
	type ClientMessage,
	type PresenceEntry,
	type Scope,
	type ServerMessage
} from './protocol.js';

type Listener = (topics: string[], by: string | null) => void;

/**
 * A browser connection to one RealtimeHub scope. Reconnects with backoff; after any gap it
 * notifies every listener (`topics: ['*']`) so screens re-fetch whatever they might have missed.
 */
export class RealtimeConnection {
	status = $state<'connecting' | 'open' | 'closed'>('connecting');
	presence = $state<PresenceEntry[]>([]);
	userId = $state<string | null>(null);
	connectionId = $state<string | null>(null);

	#socket: WebSocket | null = null;
	#listeners = new Set<{ prefixes: string[]; fn: Listener }>();
	#attempt = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#ping: ReturnType<typeof setInterval> | undefined;
	#closed = false;
	#hadConnection = false;
	#location: string | null = null;
	#focus: string | null = null;
	readonly scope: Scope;
	#onAccessChanged: () => void;
	#params: Record<string, string>;

	/** `params` are extra query parameters, e.g. a review guest's canvas token and name. */
	constructor(scope: Scope, onAccessChanged: () => void, params: Record<string, string> = {}) {
		this.scope = scope;
		this.#onAccessChanged = onAccessChanged;
		this.#params = params;
		this.#connect();
	}

	#connect() {
		if (this.#closed) return;
		this.status = 'connecting';
		const url = new URL('/api/realtime', location.href);
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
		url.searchParams.set('scope', this.scope);
		for (const [key, value] of Object.entries(this.#params)) url.searchParams.set(key, value);
		const socket = new WebSocket(url);
		this.#socket = socket;

		socket.addEventListener('open', () => {
			this.status = 'open';
			this.#attempt = 0;
			this.#sendPresence();
			this.#ping = setInterval(() => socket.readyState === 1 && socket.send(PING), 25_000);
			if (this.#hadConnection) this.#emit(['*'], null);
			this.#hadConnection = true;
		});
		socket.addEventListener('message', (event) => {
			if (event.data === PONG) return;
			let message: ServerMessage;
			try {
				message = JSON.parse(String(event.data)) as ServerMessage;
			} catch {
				return;
			}
			if (message.type === 'hello') {
				this.userId = message.you.userId;
				this.connectionId = message.you.connectionId;
				this.presence = message.presence;
			} else if (message.type === 'presence') {
				this.presence = message.presence;
			} else if (message.type === 'changed') {
				this.#emit(message.topics, message.by);
			} else if (message.type === 'access-changed') {
				this.#onAccessChanged();
			}
		});
		socket.addEventListener('close', (event) => {
			clearInterval(this.#ping);
			this.status = 'closed';
			if (this.#closed) return;
			// 4001: access changed, the server closed us on purpose; 1008/401/403 surface as 1006.
			const delay = Math.min(30_000, 500 * 2 ** this.#attempt++) * (0.75 + Math.random() / 2);
			this.#timer = setTimeout(() => this.#connect(), event.code === 4001 ? 250 : delay);
		});
	}

	#emit(topics: string[], by: string | null) {
		for (const { prefixes, fn } of this.#listeners) {
			if (
				topics.includes('*') ||
				topics.some((t) => prefixes.some((p) => t === p || t.startsWith(p + ':')))
			) {
				fn(topics, by);
			}
		}
	}

	#sendPresence() {
		if (this.#socket?.readyState !== 1) return;
		const message: ClientMessage = {
			type: 'presence',
			location: this.#location,
			focus: this.#focus
		};
		this.#socket.send(JSON.stringify(message));
	}

	/** Where this tab is (a path) and, optionally, what it is focused on (an item or field). */
	setPresence(location: string | null, focus: string | null = null) {
		this.#location = location;
		this.#focus = focus;
		this.#sendPresence();
	}

	/** Calls `fn` when any of `prefixes` (or a sub-topic of one) changes. Returns unsubscribe. */
	subscribe(prefixes: string[], fn: Listener): () => void {
		const entry = { prefixes, fn };
		this.#listeners.add(entry);
		return () => this.#listeners.delete(entry);
	}

	/** Other people here: everyone except this tab, one entry per person. */
	others(location?: string | null): PresenceEntry[] {
		const seen = new Map<string, PresenceEntry>();
		for (const p of this.presence) {
			if (p.userId === this.userId) continue;
			if (location !== undefined && p.location !== location) continue;
			if (!seen.has(p.userId)) seen.set(p.userId, p);
		}
		return [...seen.values()];
	}

	close() {
		this.#closed = true;
		clearTimeout(this.#timer);
		clearInterval(this.#ping);
		this.#socket?.close(1000, 'bye');
	}
}

export interface Realtime {
	deployment: RealtimeConnection;
	/** The current site's hub, when inside /s/[siteId]. */
	site: RealtimeConnection | null;
	/** Where this tab is, and what it is focused on (e.g. `field:summary`), on every hub. */
	setPresence(path: string, focus?: string | null): void;
}

export const [getRealtime, setRealtime] = createContext<Realtime>();

/**
 * Re-runs `refresh` whenever one of `topics` changes on `connection` (or after a reconnect).
 * Call during component init; it unsubscribes when the component is destroyed.
 */
export function live(
	connection: () => RealtimeConnection | null | undefined,
	topicList: () => string[],
	refresh: () => unknown
) {
	$effect(() => {
		const conn = connection();
		const list = topicList();
		if (!conn || list.length === 0) return;
		// A failed refresh shows in the query's own `error`; don't also leave a rejected promise.
		return conn.subscribe(list, () => {
			void Promise.resolve()
				.then(refresh)
				.catch(() => {});
		});
	});
}
