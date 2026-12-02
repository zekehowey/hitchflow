CREATE TABLE `change_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`item_id` text,
	`item_name` text NOT NULL,
	`kind` text NOT NULL,
	`field_data` text NOT NULL,
	`base` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`requested_by` text,
	`decided_by` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `change_requests_site_idx` ON `change_requests` (`site_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `change_requests_item_idx` ON `change_requests` (`collection_id`,`item_id`);--> statement-breakpoint
ALTER TABLE `item_revisions` ADD `request_id` text;