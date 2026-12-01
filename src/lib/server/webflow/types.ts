// Lean types for the Webflow Data API v2 endpoints Hitchflow calls. Each is checked against the
// example responses in the pinned OpenAPI spec by tests/unit/webflow-contract.test.ts.

export type WebflowRegion = 'us' | 'eu';

export const API_BASE: Record<WebflowRegion, string> = {
	us: 'https://api.webflow.com/v2',
	eu: 'https://api.eu.webflow.com/v2'
};

export interface WebflowErrorBody {
	code?: string;
	message?: string;
	externalReference?: string | null;
	details?: unknown[];
}

/** GET /token/introspect */
export interface TokenIntrospection {
	authorization: {
		id: string;
		createdOn?: string;
		lastUsed?: string;
		grantType?: string;
		rateLimit?: number;
		/** Comma separated list of scopes */
		scope: string;
		authorizedTo: { siteIds: string[]; workspaceIds: string[]; userIds: string[] };
	};
	application?: { id: string; displayName?: string; description?: string; homepage?: string };
}

export interface Locale {
	id: string;
	cmsLocaleId: string;
	enabled: boolean;
	displayName: string;
	displayImageId?: string | null;
	redirect?: boolean;
	subdirectory: string;
	tag: string;
}

export interface CustomDomain {
	id: string;
	url: string;
	lastPublished?: string | null;
}

/** GET /sites, GET /sites/{site_id} */
export interface WebflowSite {
	id: string;
	workspaceId?: string;
	createdOn?: string;
	displayName: string;
	shortName?: string;
	lastPublished?: string | null;
	lastUpdated?: string;
	previewUrl?: string;
	timeZone?: string;
	parentFolderId?: string | null;
	customDomains?: CustomDomain[];
	locales?: { primary: Locale; secondary: Locale[] } | null;
	dataCollectionEnabled?: boolean;
	dataCollectionType?: 'always' | 'optOut' | 'disabled';
}

export interface Pagination {
	limit: number;
	offset: number;
	total: number;
}

/** GET /sites/{site_id}/collections */
export interface WebflowCollectionSummary {
	id: string;
	displayName: string;
	singularName: string;
	slug: string;
	createdOn?: string;
	lastUpdated?: string;
}

export interface WebflowField {
	id: string;
	slug: string;
	displayName: string;
	type: string;
	isRequired: boolean;
	isEditable?: boolean;
	helpText?: string | null;
	validations?: Record<string, unknown> | null;
}

/** GET /collections/{collection_id} */
export interface WebflowCollection extends WebflowCollectionSummary {
	fields: WebflowField[];
}

/** An item in GET /collections/{collection_id}/items and friends. */
export interface WebflowItem {
	id: string;
	cmsLocaleId?: string | null;
	lastPublished: string | null;
	lastUpdated: string;
	createdOn: string;
	isArchived: boolean;
	isDraft: boolean;
	fieldData: { name: string; slug: string } & Record<string, unknown>;
}

export interface WebflowItemList {
	items: WebflowItem[];
	pagination: Pagination;
}
