// Notification kinds and their defaults, shared by the server and the preferences page.
export type NotificationKind =
	| 'mention'
	| 'assigned'
	| 'approval_requested'
	| 'approval_decided'
	| 'form_submission'
	| 'new_order'
	| 'sync_failed';

export type EmailMode = 'off' | 'instant' | 'digest';
export interface KindPrefs {
	inApp: boolean;
	email: EmailMode;
}

export const NOTIFICATION_KINDS: Record<
	NotificationKind,
	{ label: string; description: string; defaults: KindPrefs }
> = {
	mention: {
		label: 'Mentions',
		description: 'Someone @mentions you in a review comment.',
		defaults: { inApp: true, email: 'instant' }
	},
	assigned: {
		label: 'Assignments',
		description: 'A review comment is assigned to you.',
		defaults: { inApp: true, email: 'instant' }
	},
	approval_requested: {
		label: 'Changes to approve',
		description: 'Someone asks for a change you can approve.',
		defaults: { inApp: true, email: 'digest' }
	},
	approval_decided: {
		label: 'Your requests',
		description: 'A change you asked for is approved or rejected.',
		defaults: { inApp: true, email: 'instant' }
	},
	form_submission: {
		label: 'Form submissions',
		description: 'A site you can see receives a form submission.',
		defaults: { inApp: true, email: 'off' }
	},
	new_order: {
		label: 'New orders',
		description: 'A shop whose orders you can see receives an order.',
		defaults: { inApp: true, email: 'off' }
	},
	sync_failed: {
		label: 'Failed syncs',
		description: 'Copying a site you manage from Webflow fails.',
		defaults: { inApp: true, email: 'instant' }
	}
};

export const KIND_LIST = Object.keys(NOTIFICATION_KINDS) as NotificationKind[];

export function prefsFor(
	saved: Partial<Record<string, Partial<KindPrefs>>> | null | undefined,
	kind: NotificationKind
): KindPrefs {
	return { ...NOTIFICATION_KINDS[kind].defaults, ...(saved?.[kind] ?? {}) };
}
