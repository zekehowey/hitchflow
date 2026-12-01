ALTER TABLE `sync_state` ADD `collections_total` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sync_state` ADD `collections_done` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sync_state` ADD `items_copied` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Items synced before this fix were keyed by the primary locale's own id, which Webflow sends on
-- every item, so screens (which read the primary locale as '') could not see them.
UPDATE OR REPLACE `wf_items` SET `cms_locale_id` = '' WHERE `cms_locale_id` <> '';--> statement-breakpoint
UPDATE `wf_collections` SET `item_count` = (SELECT count(*) FROM `wf_items` WHERE `wf_items`.`collection_id` = `wf_collections`.`id` AND `wf_items`.`cms_locale_id` = '');
