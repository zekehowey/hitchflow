/** A readable message from a failed remote call (`error(400, '…')` on the server) or anything else. */
export function errorMessage(e: unknown, fallback = 'Something went wrong. Try again.'): string {
	if (e && typeof e === 'object') {
		const body = (e as { body?: { message?: unknown } }).body;
		if (body && typeof body.message === 'string') return body.message;
		const message = (e as { message?: unknown }).message;
		if (typeof message === 'string' && message) return message;
	}
	return fallback;
}
