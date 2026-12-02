import { newId } from './crypto.js';
import type { Db } from './db/index.js';
import { schema } from './db/index.js';

export interface AuditEntry {
	actorUserId: string | null;
	action: string;
	siteId?: string | null;
	target?: string | null;
	data?: unknown;
	ip?: string | null;
}

export function auditInsert(db: Db, entry: AuditEntry) {
	return db.insert(schema.auditLog).values({
		id: newId(),
		actorUserId: entry.actorUserId,
		action: entry.action,
		siteId: entry.siteId ?? null,
		target: entry.target ?? null,
		data: entry.data ?? null,
		ip: entry.ip ?? null
	});
}

/**
 * Records an action. Best effort: the action it describes has already happened, so a failed
 * audit write is logged rather than reported to the person as a failure.
 */
export async function audit(db: Db, entry: AuditEntry) {
	try {
		await auditInsert(db, entry);
	} catch (error) {
		console.error(
			JSON.stringify({ event: 'audit_write_failed', action: entry.action, error: String(error) })
		);
	}
}
