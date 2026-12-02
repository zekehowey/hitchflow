// Types shared by server and client code.

export type SiteRole = 'manager' | 'editor' | 'author' | 'reviewer' | 'viewer';

export interface SiteSummary {
	id: string;
	webflowSiteId: string;
	name: string;
	shortName: string | null;
	previewUrl: string | null;
	region: 'us' | 'eu';
	/** `admin` for deployment owners and admins; otherwise the strongest preset among their roles. */
	role: 'admin' | SiteRole;
	/** The person's role(s) here in words, e.g. "Editor" or "Author, via Acme". */
	roleLabel: string;
	/** Languages besides the primary (Webflow Localization), as last read; 0 without it. */
	languages?: number;
	/** The shop (Webflow Ecommerce), when the site has one and the person may see part of it. */
	shop?: { products: 'none' | 'view' | 'edit'; orders: 'none' | 'view' | 'edit' } | null;
	/** Webflow's analytics products the site has, when the person's role includes Analytics. */
	analytics?: {
		analyze: boolean;
		aeo: boolean;
		optimize: boolean;
		/** AEO recommendations (beta), shown with AI search. */
		recommendations?: boolean;
	} | null;
	/**
	 * Webflow Enterprise configuration (redirects, robots.txt, llms.txt, well-known files,
	 * sitemap), when the site is on Enterprise and the person may see some of it.
	 */
	enterprise?: { redirects: 'none' | 'view' | 'edit'; indexing: 'none' | 'view' | 'edit' } | null;
	/** What the sidebar needs to know. */
	can: {
		people: boolean;
		roles: boolean;
		sync: boolean;
		publishSite: boolean;
		settings: boolean;
		modules: Record<string, boolean>;
	};
}
