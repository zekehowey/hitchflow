import { command, getRequestEvent } from '$app/server';
import { BrandingInputSchema } from '#lib/branding.js';
import { saveBranding as save } from '#lib/server/branding.js';
import { requireAdmin } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import type { PresetConfig } from '#lib/theme/catalog.js';

export const saveBranding = command(BrandingInputSchema, async (input) => {
	const user = requireAdmin();
	const { db } = getRequestEvent().locals;
	const saved = await save(db, { ...input, preset: input.preset as PresetConfig }, user.id);
	await audit(db, {
		actorUserId: user.id,
		action: 'branding.update',
		data: { productName: saved.productName }
	});
	// Everyone's open tabs switch to the new look.
	await publish('deployment', [topics.branding], user.id);
	return saved;
});
