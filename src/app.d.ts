// See https://svelte.dev/docs/kit/types#app.d.ts
import type { Branding } from '#lib/branding.js';
import type { SessionUser } from '#lib/server/auth/session.js';
import type { Db } from '#lib/server/db/index.js';
import type { TokenAccess } from '#lib/server/api-tokens.js';

declare global {
	/** This build's version, from package.json. */
	const __HITCHFLOW_VERSION__: string;
	/** The GitHub repository releases come from ("owner/name"), from package.json. */
	const __HITCHFLOW_UPSTREAM__: string;

	namespace App {
		interface Locals {
			db: Db;
			user: SessionUser | null;
			/** While an admin previews the app as `user`: the admin's real account. */
			viewAs: { actor: SessionUser; sessionId: string } | null;
			sessionId: string | null;
			/** On the MCP endpoint: the personal API token the request came with. */
			apiToken: TokenAccess | null;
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
