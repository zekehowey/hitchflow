import type { DrizzleD1Database } from 'drizzle-orm/d1';
import type { schema } from '../db';
import { siteUsers, type SiteUser } from '../site-users';

export type ReviewPerson = SiteUser;

/** Everyone who can use Review on a site: admins, and members whose roles include it. */
export function reviewPeople(db: DrizzleD1Database<typeof schema>, siteId: string) {
	return siteUsers(db, siteId, (policy) => policy.modules.review);
}
