// Form file uploads: what may be uploaded, from where, the signed links, and cleanup.
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/server/secrets', () => ({
	requireAppSecret: () => 'test-secret-that-is-long-enough'
}));

const uploads = await import('../../src/lib/server/forms/uploads');
const { cleanUpFormUploads } = await import('../../src/lib/server/forms/uploads-cleanup');
const { uploadScript } = await import('../../src/lib/forms/upload-script');
const schema = await import('../../src/lib/server/db/schema');
const { SITE, connected } = await import('./cms-fixture');

const bytes = (...parts: (string | number[])[]) =>
	new Uint8Array(
		parts.flatMap((p) => (typeof p === 'string' ? [...new TextEncoder().encode(p)] : p))
	);

describe('file checks', () => {
	it('matches file contents to the declared type', () => {
		const { signatureMatches } = uploads;
		expect(signatureMatches('application/pdf', bytes('%PDF-1.7\n'))).toBe(true);
		expect(signatureMatches('application/pdf', bytes('<script>alert(1)</script>'))).toBe(false);
		expect(signatureMatches('image/png', bytes([0x89], 'PNG\r\n'))).toBe(true);
		expect(signatureMatches('image/jpeg', bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
		expect(signatureMatches('image/jpeg', bytes('GIF89a'))).toBe(false);
		expect(
			signatureMatches(
				'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
				bytes('PK', [3, 4])
			)
		).toBe(true);
		expect(signatureMatches('text/csv', bytes('a,b\n1,2\n'))).toBe(true);
		expect(signatureMatches('text/plain', bytes('ok', [0], 'binary'))).toBe(false);
		expect(signatureMatches('video/mp4', bytes([0, 0, 0, 0x20], 'ftypisom'))).toBe(true);
		expect(signatureMatches('application/x-msdownload', bytes('MZ'))).toBe(false);
	});

	it('applies per-form limits on top of the site’s', () => {
		const settings = {
			maxMb: 10,
			kinds: ['image', 'pdf', 'document'],
			perForm: { Careers: { maxMb: 5, kinds: ['pdf'] }, Wild: { maxMb: 500 } }
		} as unknown as Parameters<typeof uploads.limitsFor>[0];
		expect(uploads.limitsFor(settings, 'Contact')).toMatchObject({
			maxMb: 10,
			kinds: ['image', 'pdf', 'document']
		});
		expect(uploads.limitsFor(settings, 'Careers')).toMatchObject({ maxMb: 5, kinds: ['pdf'] });
		expect(uploads.limitsFor(settings, 'Wild').maxMb).toBe(10);
		expect(uploads.kindOfType('application/pdf')).toBe('pdf');
		expect(uploads.kindOfType('application/x-msdownload')).toBeNull();
	});

	it('allows only the site’s origins (and localhost in development)', () => {
		const site = {
			shortName: 'acme',
			domainsCache: [{ id: 'd1', url: 'www.acme.com', lastPublished: null }]
		} as unknown as Parameters<typeof uploads.allowedOrigins>[0];
		const settings = { extraOrigins: ['https://staging.acme.dev/'] } as unknown as Parameters<
			typeof uploads.allowedOrigins
		>[1];
		const ok = uploads.allowedOrigins(site, settings, false);
		expect(ok('https://acme.webflow.io')).toBe(true);
		expect(ok('https://www.acme.com')).toBe(true);
		expect(ok('https://acme.com')).toBe(true);
		expect(ok('https://staging.acme.dev')).toBe(true);
		expect(ok('https://evil.example')).toBe(false);
		expect(ok('http://localhost:8791')).toBe(false);
		expect(ok(null)).toBe(false);
		expect(uploads.allowedOrigins(site, settings, true)('http://localhost:8791')).toBe(true);
	});
});

describe('signed links', () => {
	it('upload tokens are per file and expire', async () => {
		const token = await uploads.uploadToken('file-1', 0);
		expect(await uploads.checkUploadToken('file-1', token, 1000)).toBe(true);
		expect(await uploads.checkUploadToken('file-2', token, 1000)).toBe(false);
		expect(await uploads.checkUploadToken('file-1', token, 16 * 60_000)).toBe(false);
	});

	it('download links carry an unguessable signature, and are found in submissions', async () => {
		const url = await uploads.fileUrl(
			'https://app.test',
			'key12345',
			'abcdefgh1234',
			'cv final.pdf'
		);
		const sig = new URL(url).searchParams.get('s')!;
		expect(await uploads.checkDownloadSignature('abcdefgh1234', sig)).toBe(true);
		expect(await uploads.checkDownloadSignature('abcdefgh1235', sig)).toBe(false);
		expect(
			uploads.uploadIdsIn([`${url}\n${url.replace('abcdefgh1234', 'zzzzzzzz9999')}`, 3, null])
		).toEqual(['abcdefgh1234', 'zzzzzzzz9999']);
	});

	it('serves a script that parses and keeps its config inside the string', () => {
		const js = uploadScript({
			endpoint: 'https://app.test/api/form-uploads/k</script>',
			maxMb: 10,
			accept: ['application/pdf'],
			turnstile: null
		});
		expect(js).not.toContain('</script>');
		// Parses as a script (checking syntax only; nothing runs).
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		expect(() => new Function(js)).not.toThrow();
	});
});

describe('cleanup', () => {
	it('deletes abandoned uploads after a day and old files after the retention period', async () => {
		const { db } = await connected();
		const day = 86_400_000;
		const now = Date.now();
		await db.insert(schema.formUploadSettings).values({
			siteId: SITE,
			publicKey: 'key12345',
			enabled: true,
			kinds: ['pdf'],
			retentionDays: 30
		});
		const row = (id: string, status: 'pending' | 'uploaded' | 'submitted', age: number) => ({
			id,
			siteId: SITE,
			name: `${id}.pdf`,
			type: 'application/pdf',
			size: 10,
			status,
			createdAt: new Date(now - age),
			submittedAt: status === 'submitted' ? new Date(now - age) : null
		});
		await db
			.insert(schema.formUploads)
			.values([
				row('abandoned1', 'uploaded', 2 * day),
				row('fresh00001', 'uploaded', 60_000),
				row('oldsent001', 'submitted', 40 * day),
				row('newsent001', 'submitted', 5 * day)
			]);
		const deleted: string[][] = [];
		const bucket = {
			delete: async (keys: string[]) => void deleted.push(keys)
		} as unknown as R2Bucket;
		expect(await cleanUpFormUploads(db, bucket, now)).toEqual({ abandoned: 1, expired: 1 });
		const status = async (id: string) =>
			(await db.select().from(schema.formUploads).where(eq(schema.formUploads.id, id)).get())
				?.status;
		expect(await status('abandoned1')).toBe('deleted');
		expect(await status('oldsent001')).toBe('deleted');
		expect(await status('fresh00001')).toBe('uploaded');
		expect(await status('newsent001')).toBe('submitted');
		expect(deleted.flat().sort()).toEqual([
			`form-uploads/${SITE}/abandoned1`,
			`form-uploads/${SITE}/oldsent001`
		]);
	});
});
