// This deployment's version and whether a newer Hitchflow release is out (Settings → About).
import { query } from '$app/server';
import { env } from 'cloudflare:workers';
import { requireAdmin } from '#lib/server/guard.js';
import { updateStatus } from '#lib/server/updates.js';
import { APP_VERSION, UPSTREAM_REPOSITORY } from '#lib/version.js';

/** Owners and admins only: they're the ones who can update the deployment. */
export const appUpdate = query(async () => {
	requireAdmin();
	return {
		version: APP_VERSION,
		repository: UPSTREAM_REPOSITORY,
		status: await updateStatus((env as unknown as Record<string, string | undefined>).UPDATE_CHECK)
	};
});
