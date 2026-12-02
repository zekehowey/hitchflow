// Email, when a provider is configured: Resend (RESEND_API_KEY and EMAIL_FROM). Without one,
// notifications stay in the app.
import { env } from 'cloudflare:workers';

const envVar = (name: string) => (env as unknown as Record<string, string | undefined>)[name];

export const emailConfigured = () => !!envVar('RESEND_API_KEY') && !!envVar('EMAIL_FROM');

/** The app's address for links in emails, when the request doesn't give one. */
export const appUrl = () => envVar('APP_URL')?.replace(/\/$/, '') ?? null;

export async function sendEmail(message: { to: string; subject: string; text: string }) {
	if (!emailConfigured()) return false;
	try {
		const response = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${envVar('RESEND_API_KEY')}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify({
				from: envVar('EMAIL_FROM'),
				to: [message.to],
				subject: message.subject,
				text: message.text
			}),
			signal: AbortSignal.timeout(10_000)
		});
		if (!response.ok) {
			console.error(JSON.stringify({ event: 'email_failed', status: response.status }));
		}
		return response.ok;
	} catch (error) {
		console.error(JSON.stringify({ event: 'email_failed', error: String(error) }));
		return false;
	}
}
