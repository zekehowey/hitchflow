// Guidance for search titles and descriptions: what fits in a search result.
export type Health = 'missing' | 'short' | 'good' | 'long';

export const TITLE_IDEAL = 60;
export const DESCRIPTION_IDEAL = 160;

export function titleHealth(title: string): Health {
	const n = title.trim().length;
	if (!n) return 'missing';
	if (n < 15) return 'short';
	return n <= TITLE_IDEAL ? 'good' : 'long';
}

export function descriptionHealth(description: string): Health {
	const n = description.trim().length;
	if (!n) return 'missing';
	if (n < 50) return 'short';
	return n <= DESCRIPTION_IDEAL ? 'good' : 'long';
}

export const HEALTH_HINT: Record<Health, string> = {
	missing: 'Missing',
	short: 'Short',
	good: 'Good length',
	long: 'May be cut off'
};

/** What search engines and social cards show when a field is left empty. */
export function effective(page: {
	title: string;
	seoTitle: string;
	seoDescription: string;
	ogTitle: string;
	ogTitleCopied: boolean;
	ogDescription: string;
	ogDescriptionCopied: boolean;
}) {
	const searchTitle = page.seoTitle.trim() || page.title;
	return {
		searchTitle,
		searchDescription: page.seoDescription.trim(),
		ogTitle: page.ogTitleCopied ? searchTitle : page.ogTitle.trim() || searchTitle,
		ogDescription: page.ogDescriptionCopied
			? page.seoDescription.trim()
			: page.ogDescription.trim() || page.seoDescription.trim()
	};
}

/** Ready-made JSON-LD to start from. */
export const SCHEMA_TEMPLATES: Record<string, (ctx: { name: string; url: string }) => object> = {
	Organization: ({ name, url }) => ({
		'@context': 'https://schema.org',
		'@type': 'Organization',
		name,
		url,
		logo: `${url.replace(/\/$/, '')}/logo.png`,
		sameAs: []
	}),
	WebSite: ({ name, url }) => ({
		'@context': 'https://schema.org',
		'@type': 'WebSite',
		name,
		url
	}),
	Article: ({ name, url }) => ({
		'@context': 'https://schema.org',
		'@type': 'Article',
		headline: name,
		mainEntityOfPage: url,
		author: { '@type': 'Person', name: '' },
		datePublished: new Date().toISOString().slice(0, 10)
	}),
	FAQPage: () => ({
		'@context': 'https://schema.org',
		'@type': 'FAQPage',
		mainEntity: [
			{
				'@type': 'Question',
				name: 'Question?',
				acceptedAnswer: { '@type': 'Answer', text: 'Answer.' }
			}
		]
	}),
	LocalBusiness: ({ name, url }) => ({
		'@context': 'https://schema.org',
		'@type': 'LocalBusiness',
		name,
		url,
		telephone: '',
		address: {
			'@type': 'PostalAddress',
			streetAddress: '',
			addressLocality: '',
			postalCode: '',
			addressCountry: ''
		}
	})
};
