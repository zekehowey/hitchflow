import { DurableObject } from 'cloudflare:workers';
import {
	PING,
	PONG,
	colorFor,
	type ClientMessage,
	type PresenceEntry,
	type ServerMessage
} from '../lib/realtime/protocol';

interface Attachment {
	userId: string;
	name: string;
	connectionId: string;
	location: string | null;
	focus: string | null;
}

/**
 * One hub per scope (`deployment` or `site:<id>`). Browsers hold a hibernating WebSocket to
 * it; the app publishes "topics changed" after every write and the hub fans that out, plus
 * live presence. Sockets only arrive here through the authenticated route in
 * realtime-route.ts, which passes the verified identity in headers.
 */
export class RealtimeHub extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// Keep-alives are answered without waking the object.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
	}

	async fetch(request: Request): Promise<Response> {
		if (request.headers.get('Upgrade') !== 'websocket') {
			return new Response('Expected a WebSocket upgrade', { status: 426 });
		}
		const userId = request.headers.get('x-hitchflow-user-id');
		const name = request.headers.get('x-hitchflow-user-name') ?? 'Someone';
		if (!userId) return new Response('Missing identity', { status: 400 });

		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		const attachment: Attachment = {
			userId,
			name: decodeURIComponent(name),
			connectionId: crypto.randomUUID(),
			location: null,
			focus: null
		};
		this.ctx.acceptWebSocket(server, [`user:${userId}`]);
		server.serializeAttachment(attachment);
		this.send(server, {
			type: 'hello',
			you: { userId, connectionId: attachment.connectionId },
			presence: this.presence()
		});
		this.broadcastPresence();
		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer) {
		if (typeof raw !== 'string') return;
		let message: ClientMessage;
		try {
			message = JSON.parse(raw) as ClientMessage;
		} catch {
			return;
		}
		if (message.type === 'presence') {
			const current = socket.deserializeAttachment() as Attachment;
			const location = typeof message.location === 'string' ? message.location.slice(0, 300) : null;
			const focus = typeof message.focus === 'string' ? message.focus.slice(0, 200) : null;
			if (current.location === location && current.focus === focus) return;
			socket.serializeAttachment({ ...current, location, focus });
			this.broadcastPresence();
		}
	}

	webSocketClose(socket: WebSocket, code: number) {
		try {
			socket.close(code === 1005 ? 1000 : code, 'closing');
		} catch {
			// already closed
		}
		this.broadcastPresence(socket);
	}

	webSocketError(socket: WebSocket) {
		this.broadcastPresence(socket);
	}

	/** Called by the app after a write: tells every connected browser what to re-fetch. */
	publish(topics: string[], by: string | null = null) {
		this.broadcast({ type: 'changed', topics, by });
	}

	/** A person's access changed (removed, disabled, role changed): make their tabs re-check. */
	accessChanged(userId: string) {
		for (const socket of this.ctx.getWebSockets(`user:${userId}`)) {
			this.send(socket, { type: 'access-changed' });
			try {
				socket.close(4001, 'access changed');
			} catch {
				// already closed
			}
		}
		this.broadcastPresence();
	}

	connectionCount(): number {
		return this.ctx.getWebSockets().length;
	}

	private presence(exclude?: WebSocket): PresenceEntry[] {
		return this.ctx
			.getWebSockets()
			.filter((s) => s !== exclude && s.readyState === WebSocket.OPEN)
			.map((s) => s.deserializeAttachment() as Attachment)
			.map((a) => ({
				userId: a.userId,
				name: a.name,
				color: colorFor(a.userId),
				location: a.location,
				focus: a.focus
			}));
	}

	private broadcastPresence(exclude?: WebSocket) {
		this.broadcast({ type: 'presence', presence: this.presence(exclude) }, exclude);
	}

	private broadcast(message: ServerMessage, exclude?: WebSocket) {
		const data = JSON.stringify(message);
		for (const socket of this.ctx.getWebSockets()) {
			if (socket === exclude) continue;
			try {
				socket.send(data);
			} catch {
				// closing; presence will catch up
			}
		}
	}

	private send(socket: WebSocket, message: ServerMessage) {
		socket.send(JSON.stringify(message));
	}
}
