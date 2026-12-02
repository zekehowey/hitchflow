CREATE TABLE `report_cache` (
	`site_id` text NOT NULL,
	`key` text NOT NULL,
	`data` text NOT NULL,
	`fetched_at` integer NOT NULL,
	PRIMARY KEY(`site_id`, `key`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `report_cache_fetched` ON `report_cache` (`fetched_at`);--> statement-breakpoint
ALTER TABLE `sites` ADD `analytics_cache` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `analytics_at` integer;