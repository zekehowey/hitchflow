import { eq, sql } from 'drizzle-orm';
import { newId } from '../crypto';
import type { Db } from '../db';
import { schema } from '../db';

/**
 * Creates the deployment's first account, an owner, only while there is nobody yet: two setups
 * racing each other can't both make one. Returns false, adding nothing, when someone was first.
 */
export async function createFirstOwner(
	db: Db,
	owner: { id: string; email: string; name: string; hash: string; ip?: string | null }
): Promise<boolean> {
	const { id, email, name, hash } = owner;
	try {
		await db.batch([
			// A builder, not `db.run(sql)`: D1 batches can't take raw SQL with parameters. Drizzle
			// lists every column of the table, in order, so the select gives a value for each.
			db.insert(schema.users).select(
				sql`select ${id}, ${email}, ${name}, 'owner', null,
						unixepoch('subsec') * 1000, unixepoch('subsec') * 1000
					where not exists (select 1 from ${schema.users})`
			),
			// Without the user above, these fail on its foreign key and the whole batch is undone.
			db.insert(schema.passwordCredentials).values({ userId: id, hash }),
			db.insert(schema.auditLog).values({
				id: newId(),
				actorUserId: id,
				action: 'deployment.setup',
				ip: owner.ip ?? null
			})
		]);
	} catch (e) {
		const someone = await db.select({ id: schema.users.id }).from(schema.users).limit(1).get();
		if (someone) return false;
		throw e;
	}
	const created = await db
		.select({ id: schema.users.id })
		.from(schema.users)
		.where(eq(schema.users.id, id))
		.get();
	return !!created;
}
