// See https://svelte.dev/docs/kit/types#app.d.ts
import type { Branding } from '#lib/branding.js';
import type { SessionUser } from '#lib/server/auth/session.js';
import type { Db } from '#lib/server/db/index.js';

declare global {
	namespace App {
		interface Locals {
			db: Db;
			user: SessionUser | null;
			/** While an admin previews the app as `user`: the admin's real account. */
			viewAs: { actor: SessionUser; sessionId: string } | null;
			sessionId: string | null;
			branding: Branding;
		}
		// interface Error {}
		// interface PageData {}
		// interface PageState {}
		interface Platform {
			/** The Worker's execution context: `waitUntil` runs work after the response. */
			ctx?: ExecutionContext;
		}
	}
}

export {};
