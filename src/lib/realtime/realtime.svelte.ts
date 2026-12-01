import { RealtimeConnection, setRealtime, type Realtime } from './connection.svelte.js';

/**
 * The app's realtime connections: one to the deployment hub for as long as the app is open,
 * and one to the current site's hub while inside /s/[siteId].
 */
export class AppRealtime implements Realtime {
	deployment: RealtimeConnection;
	site = $state<RealtimeConnection | null>(null);
	#onAccessChanged: () => void;

	constructor(onAccessChanged: () => void) {
		this.#onAccessChanged = onAccessChanged;
		this.deployment = new RealtimeConnection('deployment', onAccessChanged);
		setRealtime(this);
	}

	useSite(siteId: string | null) {
		if (this.site?.scope === `site:${siteId}`) return;
		this.site?.close();
		this.site = siteId ? new RealtimeConnection(`site:${siteId}`, this.#onAccessChanged) : null;
	}

	setPresence(path: string, focus: string | null = null) {
		this.deployment.setPresence(path, focus);
		this.site?.setPresence(path, focus);
	}

	close() {
		this.site?.close();
		this.deployment.close();
	}
}
