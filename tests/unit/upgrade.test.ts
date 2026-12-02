// Updating a deployment: its own wrangler.jsonc settings survive a release's changes.
import * as jsonc from 'jsonc-parser';
import { describe, expect, it } from 'vitest';
import { keepDeployment, newBindings } from '../../scripts/lib/wrangler-config.mjs';
import { compareVersions, latestTag } from '../../scripts/lib/versions.mjs';

const deployment = `{
	"name": "acme-portal",
	"compatibility_date": "2026-12-01",
	"workers_dev": false,
	"routes": [{ "pattern": "portal.acme.com", "custom_domain": true }],
	"d1_databases": [
		{
			"binding": "DB",
			"database_name": "acme-portal-db",
			// Placeholder: the Deploy to Cloudflare button creates the database and rewrites this.
			"database_id": "c75f0f6f-eceb-4c8e-88e6-fa156fd1b5a2",
			"migrations_dir": "migrations"
		}
	],
	"r2_buckets": [
		{
			"binding": "FILES",
			"bucket_name": "acme-files","preview_bucket_name": "acme-files"
		}
	],
	"workflows": [{ "name": "acme-sync", "binding": "SITE_SYNC_WORKFLOW", "class_name": "SiteSyncWorkflow" }],
	"vars": { "APP_NAME": "Acme Portal", "UPDATE_CHECK": "off" }
}
`;

const release = `{
	"name": "hitchflow",
	// A newer runtime for this release.
	"compatibility_date": "2027-03-01",
	"workers_dev": true,
	"d1_databases": [
		{
			"binding": "DB",
			"database_name": "hitchflow",
			// Placeholder: the Deploy to Cloudflare button creates the database and rewrites this.
			"database_id": "00000000-0000-4000-8000-000000000000",
			"migrations_dir": "migrations"
		}
	],
	"r2_buckets": [{ "binding": "FILES", "bucket_name": "hitchflow-files" }],
	"kv_namespaces": [{ "binding": "CACHE", "id": "00000000000000000000000000000000" }],
	"workflows": [
		{ "name": "hitchflow-site-sync", "binding": "SITE_SYNC_WORKFLOW", "class_name": "SiteSyncWorkflow" },
		{ "name": "hitchflow-publish", "binding": "PUBLISH_WORKFLOW", "class_name": "PublishWorkflow" }
	],
	"vars": { "APP_NAME": "Hitchflow", "NEW_SETTING": "on" }
}
`;

describe('updating a deployment', () => {
	it("keeps the deployment's resources and settings, takes the rest from the release", () => {
		const { text, kept } = keepDeployment(deployment, release, jsonc);
		const result = jsonc.parse(text) as {
			name: string;
			workers_dev: boolean;
			routes: unknown[];
			compatibility_date: string;
			d1_databases: Record<string, string>[];
			r2_buckets: Record<string, string>[];
			kv_namespaces: unknown[];
			workflows: { name: string }[];
			vars: Record<string, string>;
		};
		expect(result.name).toBe('acme-portal');
		expect(result.workers_dev).toBe(false);
		expect(result.routes).toEqual([{ pattern: 'portal.acme.com', custom_domain: true }]);
		expect(result.d1_databases[0]).toEqual({
			binding: 'DB',
			database_name: 'acme-portal-db',
			database_id: 'c75f0f6f-eceb-4c8e-88e6-fa156fd1b5a2',
			migrations_dir: 'migrations'
		});
		expect(result.r2_buckets[0]).toEqual({
			binding: 'FILES',
			bucket_name: 'acme-files',
			preview_bucket_name: 'acme-files'
		});
		// A workflow the deployment already had keeps its name; a new one comes as released.
		expect(result.workflows.map((w) => w.name)).toEqual(['acme-sync', 'hitchflow-publish']);
		// The release's runtime and new settings; the deployment's variables win.
		expect(result.compatibility_date).toBe('2027-03-01');
		expect(result.vars).toEqual({
			APP_NAME: 'Acme Portal',
			NEW_SETTING: 'on',
			UPDATE_CHECK: 'off'
		});
		expect(result.kv_namespaces).toHaveLength(1);
		// Comments and layout stay.
		expect(text).toContain('// A newer runtime for this release.');
		expect(text).toContain('\t\t\t"migrations_dir": "migrations"');
		expect(kept).toContain('d1_databases.DB.database_id');
		expect(kept).toContain('name');
	});

	it('changes nothing when there is nothing of its own to keep', () => {
		const { text, kept } = keepDeployment(release, release, jsonc);
		expect(text).toBe(release);
		expect(kept).toEqual([]);
	});

	it('names bindings the deployment will need to set up', () => {
		expect(newBindings(deployment, release, jsonc)).toEqual([
			'kv_namespaces.CACHE',
			'workflows.PUBLISH_WORKFLOW'
		]);
	});

	it('refuses a wrangler.jsonc it cannot read rather than guess', () => {
		expect(() => keepDeployment('{ "name": ', release, jsonc)).toThrow(/this deployment/);
	});

	it('picks the newest release tag, never a pre-release', () => {
		expect(latestTag(['v1.0.0', 'v1.10.0', 'v1.9.3', 'v2.0.0-rc.1', 'nightly', ''])).toBe(
			'v1.10.0'
		);
		expect(latestTag([])).toBeUndefined();
		expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0);
	});
});
