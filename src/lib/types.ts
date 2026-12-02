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
