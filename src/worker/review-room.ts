import { DurableObject } from 'cloudflare:workers';

/**
 * Realtime channel for one review project: new comments and presence. Uses hibernating
 * WebSockets so idle rooms cost nothing. Phase 0 only relays messages; persistence and
 * authorisation arrive with the review tool (phase 4).
 */
export class ReviewRoom extends DurableObject<Env> {
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get('Upgrade') !== 'websocket') {
			return new Response('Expected a WebSocket upgrade', { status: 426 });
		}
		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		this.ctx.acceptWebSocket(server);
		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(sender: WebSocket, message: string | ArrayBuffer) {
		for (const socket of this.ctx.getWebSockets()) {
			if (socket !== sender) socket.send(message);
		}
	}

	webSocketClose(socket: WebSocket, code: number, reason: string) {
		socket.close(code, reason);
	}

	connectionCount(): number {
		return this.ctx.getWebSockets().length;
	}
}
