/** Human labels for the audit log viewer. */
export const AUDIT_LABELS: Record<string, string> = {
	'deployment.setup': 'Set up the deployment',
	'branding.update': 'Changed branding',
	'site.connect': 'Connected a site',
	'site.disconnect': 'Disconnected a site',
	'invite.create': 'Invited someone',
	'invite.revoke': 'Revoked an invite',
	'invite.regenerate': 'Made a new invite link',
	'invite.accept': 'Accepted an invite',
	'member.add': 'Added someone to a site',
	'member.role': 'Changed a site role',
	'member.remove': 'Removed someone from a site',
	'user.role': 'Changed a deployment role',
	'user.disable': 'Disabled an account',
	'user.enable': 'Re-enabled an account',
	'user.remove': 'Removed an account',
	'user.password': 'Changed their password',
	'signin.locked': 'Sign-in temporarily locked'
};
