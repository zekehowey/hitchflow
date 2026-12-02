// Forms and their submissions for the mock Webflow API, plus a visitor-facing endpoint
// (POST /site/forms/<form name>) that records a submission and fires form_submission webhooks.

export interface MockForm {
	id: string;
	siteId: string;
	displayName: string;
	pageId: string;
	pageName: string;
	fields: Record<
		string,
		{ displayName: string; type: string; userVisible: boolean; placeholder: string | null }
	>;
}

export interface MockSubmission {
	id: string;
	siteId: string;
	formId: string;
	displayName: string;
	dateSubmitted: string;
	formResponse: Record<string, unknown>;
}

const NAMES = [
	'Ada Lovelace',
	'Grace Hopper',
	'Alan Turing',
	'Katherine Johnson',
	'Linus Torvalds',
	'Margaret Hamilton'
];

export function buildMockForms(sites: { id: string }[], now: () => number) {
	const forms = new Map<string, MockForm>();
	const submissions = new Map<string, MockSubmission>();
	let counter = 0;
	for (const site of sites) {
		const short = site.id.slice(-6);
		const contact: MockForm = {
			id: `${short}form0000000contact`.slice(0, 24),
			siteId: site.id,
			displayName: 'Contact',
			pageId: `${short}p0002`,
			pageName: 'About',
			fields: {
				f1: { displayName: 'Name', type: 'Plain', userVisible: true, placeholder: 'Your name' },
				f2: {
					displayName: 'Email',
					type: 'Email',
					userVisible: true,
					placeholder: 'you@company.com'
				},
				f3: { displayName: 'Message', type: 'Plain', userVisible: true, placeholder: null },
				f4: { displayName: 'Budget', type: 'Plain', userVisible: true, placeholder: null },
				f5: { displayName: 'Status', type: 'Plain', userVisible: false, placeholder: null }
			}
		};
		const newsletter: MockForm = {
			id: `${short}form000000newsletter`.slice(0, 24),
			siteId: site.id,
			displayName: 'Newsletter',
			pageId: `${short}p0001`,
			pageName: 'Home',
			fields: {
				n1: { displayName: 'Email', type: 'Email', userVisible: true, placeholder: 'Email' },
				n2: { displayName: 'Source', type: 'Plain', userVisible: false, placeholder: null }
			}
		};
		forms.set(contact.id, contact);
		forms.set(newsletter.id, newsletter);
		for (let i = 0; i < 25; i++) {
			const name = NAMES[i % NAMES.length];
			const id = `sub${short}${String(++counter).padStart(15, '0')}`;
			submissions.set(id, {
				id,
				siteId: site.id,
				formId: contact.id,
				displayName: 'Contact',
				dateSubmitted: new Date(now() - (25 - i) * 3600_000).toISOString(),
				formResponse: {
					Name: name,
					Email: `${name.split(' ')[0].toLowerCase()}${i}@example.com`,
					Message:
						i % 3 === 0 ? 'We need a new marketing site, "fast".' : 'Can you help with our blog?',
					Budget: ['$5k–10k', '$10k–25k', '$25k+'][i % 3],
					Status: ''
				}
			});
		}
		for (let i = 0; i < 8; i++) {
			const id = `sub${short}${String(++counter).padStart(15, '0')}`;
			submissions.set(id, {
				id,
				siteId: site.id,
				formId: newsletter.id,
				displayName: 'Newsletter',
				dateSubmitted: new Date(now() - (8 - i) * 7200_000).toISOString(),
				formResponse: { Email: `reader${i}@example.com`, Source: 'footer' }
			});
		}
	}
	const add = (form: MockForm, response: Record<string, unknown>) => {
		const id = `sub${form.siteId.slice(-6)}${String(++counter).padStart(15, '0')}`;
		const submission: MockSubmission = {
			id,
			siteId: form.siteId,
			formId: form.id,
			displayName: form.displayName,
			dateSubmitted: new Date(now()).toISOString(),
			formResponse: response
		};
		submissions.set(id, submission);
		return submission;
	};
	return { forms, submissions, add };
}

export const formJson = (f: MockForm) => ({
	id: f.id,
	siteId: f.siteId,
	displayName: f.displayName,
	pageId: f.pageId,
	pageName: f.pageName,
	fields: f.fields,
	createdOn: '2026-01-01T00:00:00.000Z',
	lastUpdated: '2026-01-01T00:00:00.000Z',
	responseSettings: { sendEmailConfirmation: false, redirectUrl: null },
	siteDomainId: null,
	formElementId: `el-${f.id}`,
	workspaceId: 'ws1'
});

export const submissionJson = (s: MockSubmission) => ({
	id: s.id,
	displayName: s.displayName,
	siteId: s.siteId,
	workspaceId: 'ws1',
	dateSubmitted: s.dateSubmitted,
	formResponse: s.formResponse
});
