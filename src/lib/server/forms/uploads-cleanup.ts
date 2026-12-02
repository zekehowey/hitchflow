// Deletes form uploads nobody submitted (after a day) and submitted files past the site's
// retention setting. Run by the cron trigger.
import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { schema } from '../db';
import { r2Key } from './uploads';

type Db = DrizzleD1Database<typeof schema>;

export async function cleanUpFormUploads(db: Db, bucket: R2Bucket, now = Date.now()) {
	const u = schema.formUploads;
	const abandoned = await db
		.select({ id: u.id, siteId: u.siteId })
		.from(u)
		.where(
			and(inArray(u.status, ['pending', 'uploaded']), lt(u.createdAt, new Date(now - 86_400_000)))
		)
		.limit(500);
	const expired: { id: string; siteId: string }[] = [];
	const settings = await db
		.select({
			siteId: schema.formUploadSettings.siteId,
			days: schema.formUploadSettings.retentionDays
		})
		.from(schema.formUploadSettings)
		.where(isNotNull(schema.formUploadSettings.retentionDays));
	for (const s of settings) {
		if (!s.days || s.days < 1) continue;
		expired.push(
			...(await db
				.select({ id: u.id, siteId: u.siteId })
				.from(u)
				.where(
					and(
						eq(u.siteId, s.siteId),
						eq(u.status, 'submitted'),
						lt(u.submittedAt, new Date(now - s.days * 86_400_000))
					)
				)
				.limit(500))
		);
	}
	const all = [...abandoned, ...expired];
	for (let i = 0; i < all.length; i += 90) {
		const part = all.slice(i, i + 90);
		await bucket.delete(part.map((f) => r2Key(f.siteId, f.id)));
		await db
			.update(u)
			.set({ status: 'deleted', deletedAt: new Date(now) })
			.where(
				inArray(
					u.id,
					part.map((f) => f.id)
				)
			);
	}
	return { abandoned: abandoned.length, expired: expired.length };
}
