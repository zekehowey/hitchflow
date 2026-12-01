// Types shared by server and client code.

export type SiteRole = 'manager' | 'editor' | 'reviewer' | 'viewer';

export interface SiteSummary {
	id: string;
	webflowSiteId: string;
	name: string;
	shortName: string | null;
	previewUrl: string | null;
	region: 'us' | 'eu';
	/** `admin` for deployment owners and admins, who can open every site. */
	role: 'admin' | SiteRole;
}
