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
	 * Webflow Enterprise features, when the site is on Enterprise and the person may see some of
	 * them: SEO settings (redirects; robots.txt, llms.txt, well-known files and the sitemap) and the
	 * Webflow team (the site's activity log, its members, and for admins the workspace audit log),
	 * and page branches.
	 */
	enterprise?: {
		redirects: 'none' | 'view' | 'edit';
		indexing: 'none' | 'view' | 'edit';
		activity?: boolean;
		members?: 'none' | 'view' | 'edit';
		/** The workspace's audit log, for owners and admins when the token can read it. */
		auditLog?: boolean;
		/** Page branches, when the site has them (or the token can't tell yet). */
		branches?: 'none' | 'view' | 'edit';
	} | null;
	/**
	 * The site's custom code (scripts added through the Webflow app), when the app is connected to
	 * the site and the person's role includes it.
	 */
	customCode?: 'none' | 'view' | 'edit';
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
