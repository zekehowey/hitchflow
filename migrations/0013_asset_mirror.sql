CREATE TABLE `wf_asset_folders` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	PRIMARY KEY(`site_id`, `id`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `wf_assets` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`folder_id` text,
	`name` text NOT NULL,
	`alt` text,
	`url` text NOT NULL,
	`content_type` text,
	`size` integer,
	`created_on` integer,
	PRIMARY KEY(`site_id`, `id`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `wf_assets_folder_idx` ON `wf_assets` (`site_id`,`folder_id`);--> statement-breakpoint
ALTER TABLE `sites` ADD `assets_synced_at` integer;