// Every remote function must check who is calling before doing anything. This test reads the
// source of each *.remote.ts file and fails if an exported query or command never calls a guard.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.resolve(import.meta.dirname, '../../src/lib/remote');
const GUARDS =
	/\b(requireUser|requireAdmin|requireSite|requireSiteManager|requireRoleManager|writer|loadInviteForManagement|allowAnonymous|requireRequest|requireReview|requireComments|requirePages|requirePageWriter|requireTranslator|requireShop|requireAnalytics|requireAssets|requireForms|requireUploads|requireImport|requireIntegrations|requireSettings|requireSeo|requireSitemap|requireTeam|requireBranches|requireCustomCode)\(/;

function exportedFunctions(source: string) {
	const starts = [...source.matchAll(/^export const (\w+) = (query|command|form)\(/gm)];
	return starts.map((m, i) => ({
		name: m[1],
		body: source.slice(m.index, starts[i + 1]?.index ?? source.length)
	}));
}

describe('authorization coverage', () => {
	const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.remote.ts'));

	it('finds the remote modules', () => {
		expect(files.length).toBeGreaterThan(5);
	});

	for (const file of files) {
		const source = fs.readFileSync(path.join(DIR, file), 'utf8');
		for (const fn of exportedFunctions(source)) {
			it(`${file} › ${fn.name} checks who is calling`, () => {
				expect(fn.body, `${fn.name} has no guard call`).toMatch(GUARDS);
			});
		}
	}
});
