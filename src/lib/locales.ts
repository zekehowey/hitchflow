// Site languages (Webflow Localization), shared by the server and the app.
import type { CmsField } from './cms/types';
import { sameValue } from './cms/values';

export interface SiteLocale {
	/** Webflow's locale id (pages and components use it). */
	id: string;
	/** The id CMS items use for this locale. */
	cmsLocaleId: string;
	/** BCP 47 tag, like `fr` or `de-AT`. Roles name locales by tag, which is stable across sites. */
	tag: string;
	displayName: string;
	enabled: boolean;
	primary: boolean;
	/** The path prefix the locale is published under, like `fr`. */
	subdirectory: string;
}

/**
 * Field types whose text can differ per locale. Webflow's Data API localizes text-based content
 * only; everything else is the same in every language.
 */
export const TRANSLATABLE_TYPES = new Set(['PlainText', 'RichText', 'Link', 'Email', 'Phone']);

export const isTranslatable = (field: Pick<CmsField, 'type' | 'isEditable'>) =>
	field.isEditable !== false && TRANSLATABLE_TYPES.has(field.type);

const filled = (v: unknown) => !(v === null || v === undefined || v === '');

/**
 * Fields that count towards "translated": prose. Links, emails, phone numbers and the slug may
 * differ per language but often rightly stay the same, so leaving them alone isn't "untranslated".
 */
export const needsTranslation = (field: Pick<CmsField, 'slug' | 'type' | 'isEditable'>) =>
	isTranslatable(field) &&
	(field.type === 'RichText' || (field.type === 'PlainText' && field.slug !== 'slug'));

/**
 * How much of an item is translated: the prose fields that have a value in the primary locale,
 * and how many of those read differently in the locale.
 */
export function translationCounts(
	fields: Pick<CmsField, 'slug' | 'type' | 'isEditable'>[],
	primary: Record<string, unknown>,
	localized: Record<string, unknown>
) {
	let translatable = 0;
	let translated = 0;
	for (const field of fields) {
		if (!needsTranslation(field) || !filled(primary[field.slug])) continue;
		translatable++;
		if (filled(localized[field.slug]) && !sameValue(primary[field.slug], localized[field.slug])) {
			translated++;
		}
	}
	return { translatable, translated };
}

export type TranslationState = 'untranslated' | 'partial' | 'translated' | 'outdated';

export const TRANSLATION_STATES: Record<TranslationState, string> = {
	untranslated: 'Not translated',
	partial: 'Partly translated',
	translated: 'Translated',
	outdated: 'Changed since'
};

/**
 * An item's state in a locale. `outdated`: translated, but the primary version was saved after
 * the translation, so the translation may need a look.
 */
export function translationState(row: {
	translated: number | null;
	translatable: number | null;
	primaryUpdated: string | null;
	localeUpdated: string | null;
}): TranslationState {
	const translated = row.translated ?? 0;
	const translatable = row.translatable ?? 0;
	if (translated === 0) return translatable === 0 ? 'translated' : 'untranslated';
	if (
		row.primaryUpdated &&
		row.localeUpdated &&
		Date.parse(row.primaryUpdated) > Date.parse(row.localeUpdated) + 1000
	) {
		return 'outdated';
	}
	return translated < translatable ? 'partial' : 'translated';
}

/** The locale with this tag, compared case-insensitively. */
export const localeByTag = (locales: SiteLocale[], tag: string | null | undefined) =>
	tag ? locales.find((l) => l.tag.toLowerCase() === tag.toLowerCase()) : undefined;
