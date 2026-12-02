CREATE TABLE `review_rounds` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`number` integer NOT NULL,
	`name` text,
	`closed_by` text,
	`closed_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `review_projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_rounds_number_unique` ON `review_rounds` (`project_id`,`number`);--> statement-breakpoint
ALTER TABLE `review_comments` ADD `attachments` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `review_comments` ADD `mentions` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `review_projects` ADD `round` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `review_threads` ADD `round` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `review_threads` ADD `assignee_user_id` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `review_threads` ADD `priority` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `review_threads` ADD `due_at` integer;--> statement-breakpoint
ALTER TABLE `review_threads` ADD `labels` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `review_threads` ADD `screenshot_key` text;