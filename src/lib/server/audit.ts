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

export async function audit(db: Db, entry: AuditEntry) {
	await auditInsert(db, entry);
}
