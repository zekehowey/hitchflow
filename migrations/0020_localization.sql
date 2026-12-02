ALTER TABLE `change_requests` ADD `cms_locale_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `item_revisions` ADD `cms_locale_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `sites` ADD `locales_cache` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `locales_at` integer;--> statement-breakpoint
ALTER TABLE `wf_items` ADD `translatable_fields` integer;--> statement-breakpoint
ALTER TABLE `wf_items` ADD `translated_fields` integer;