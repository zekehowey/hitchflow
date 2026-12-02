CREATE TABLE `well_known_files` (
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`content_type` text NOT NULL,
	`data` text NOT NULL,
	`updated_by` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`site_id`, `name`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `sites` ADD `enterprise_cache` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `enterprise_at` integer;