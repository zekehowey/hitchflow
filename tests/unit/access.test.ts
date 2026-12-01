import { describe, expect, it } from 'vitest';
import {
	assignableDeploymentRoles,
	canChangeDeploymentRole,
	canManageSitePeople,
	canManageUser
} from '../../src/lib/access';
import { isLimited, nextWindow } from '../../src/lib/server/throttle';
import { inviteStatus } from '../../src/lib/server/invites';

const owner = { id: 'o1', role: 'owner' as const };
const owner2 = { id: 'o2', role: 'owner' as const };
const admin = { id: 'a1', role: 'admin' as const };
const admin2 = { id: 'a2', role: 'admin' as const };
const member = { id: 'm1', role: 'member' as const };

describe('people permissions', () => {
	it('lets admins and site managers manage a site’s people, nobody else', () => {
		expect(canManageSitePeople('owner', null)).toBe(true);
		expect(canManageSitePeople('admin', null)).toBe(true);
		expect(canManageSitePeople('member', 'manager')).toBe(true);
		expect(canManageSitePeople('member', 'editor')).toBe(false);
		expect(canManageSitePeople('member', null)).toBe(false);
	});

	it('limits which deployment roles each role can hand out', () => {
		expect(assignableDeploymentRoles('owner')).toEqual(['owner', 'admin', 'member']);
		expect(assignableDeploymentRoles('admin')).toEqual(['admin', 'member']);
		expect(assignableDeploymentRoles('member')).toEqual(['member']);
	});

	it('stops people acting on themselves and admins acting on owners', () => {
		expect(canManageUser(admin, admin)).toBe(false);
		expect(canManageUser(admin, owner)).toBe(false);
		expect(canManageUser(admin, admin2)).toBe(true);
		expect(canManageUser(owner, admin)).toBe(true);
		expect(canManageUser(member, admin)).toBe(false);
	});

	it('keeps at least one owner', () => {
		expect(canChangeDeploymentRole(owner2, owner, 'admin', 1)).toBe(false);
		expect(canChangeDeploymentRole(owner2, owner, 'admin', 2)).toBe(true);
		expect(canChangeDeploymentRole(admin, member, 'owner', 1)).toBe(false);
		expect(canChangeDeploymentRole(admin, member, 'admin', 1)).toBe(true);
	});
});

describe('sign-in throttling window', () => {
	it('counts within a window and resets after it', () => {
		let w = nextWindow(null, 0, 1000);
		w = nextWindow(w, 500, 1000);
		expect(w).toEqual({ count: 2, resetAt: 1000 });
		expect(isLimited(w, 600, 2)).toBe(true);
		expect(isLimited(w, 1000, 2)).toBe(false);
		expect(nextWindow(w, 1000, 1000)).toEqual({ count: 1, resetAt: 2000 });
	});
});

describe('invite status', () => {
	const base = { acceptedAt: null, revokedAt: null, expiresAt: new Date(10_000) };
	it('is pending until accepted, revoked or expired', () => {
		expect(inviteStatus(base, 5_000)).toBe('pending');
		expect(inviteStatus(base, 10_000)).toBe('expired');
		expect(inviteStatus({ ...base, revokedAt: new Date(1) }, 5_000)).toBe('revoked');
		expect(inviteStatus({ ...base, acceptedAt: new Date(1) }, 5_000)).toBe('accepted');
	});
});
