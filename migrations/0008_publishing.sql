CREATE TABLE `publish_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`kind` text NOT NULL,
	`collection_id` text,
	`item_ids` text,
	`domain_ids` text,
	`subdomain` integer DEFAULT false NOT NULL,
	`label` text NOT NULL,
	`scheduled_for` integer,
	`status` text NOT NULL,
	`requested_by` text,
	`error` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `publish_jobs_site_idx` ON `publish_jobs` (`site_id`,`created_at`);