import { env } from 'cloudflare:workers';
import type { Scope } from '#lib/realtime/protocol.js';

interface HubStub {
	publish(topics: string[], by: string | null): Promise<void>;
	accessChanged(userId: string): Promise<void>;
}

function hub(scope: Scope): HubStub {
	return env.REALTIME_HUB.get(env.REALTIME_HUB.idFromName(scope)) as unknown as HubStub;
}

/**
 * Tells everyone connected to `scope` that `topics` changed. Never fails the write that
 * triggered it: realtime is best effort, and clients also re-fetch when they reconnect.
 */
export async function publish(scope: Scope, topics: string[], by: string | null = null) {
	try {
		await hub(scope).publish(topics, by);
	} catch (error) {
		console.error(
			JSON.stringify({ event: 'realtime_publish_failed', scope, topics, error: String(error) })
		);
	}
}

/** Makes a person's open tabs re-check their access (after removal, disable or role change). */
export async function accessChanged(scopes: Scope[], userId: string) {
	await Promise.all(
		scopes.map(async (scope) => {
			try {
				await hub(scope).accessChanged(userId);
			} catch (error) {
				console.error(
					JSON.stringify({ event: 'realtime_access_failed', scope, error: String(error) })
				);
			}
		})
	);
}
