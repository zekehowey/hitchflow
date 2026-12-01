CREATE TABLE `sync_state` (
	`site_id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`instance_id` text,
	`started_at` integer,
	`finished_at` integer,
	`last_error` text,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `wf_collections` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`display_name` text NOT NULL,
	`singular_name` text NOT NULL,
	`slug` text NOT NULL,
	`fields` text NOT NULL,
	`item_count` integer DEFAULT 0 NOT NULL,
	`last_updated` text,
	`synced_at` integer NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `wf_collections_site_idx` ON `wf_collections` (`site_id`);--> statement-breakpoint
CREATE TABLE `wf_items` (
	`collection_id` text NOT NULL,
	`id` text NOT NULL,
	`cms_locale_id` text DEFAULT '' NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`field_data` text NOT NULL,
	`is_draft` integer NOT NULL,
	`is_archived` integer NOT NULL,
	`last_published` text,
	`last_updated` text,
	`created_on` text,
	`synced_at` integer NOT NULL,
	PRIMARY KEY(`collection_id`, `id`, `cms_locale_id`),
	FOREIGN KEY (`collection_id`) REFERENCES `wf_collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `wf_items_list_idx` ON `wf_items` (`collection_id`,`cms_locale_id`,`last_updated`);--> statement-breakpoint
CREATE INDEX `wf_items_site_idx` ON `wf_items` (`site_id`);