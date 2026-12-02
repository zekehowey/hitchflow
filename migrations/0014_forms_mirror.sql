CREATE TABLE `wf_form_submissions` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`form_id` text NOT NULL,
	`submitted_at` integer NOT NULL,
	`data` text NOT NULL,
	PRIMARY KEY(`site_id`, `id`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `wf_form_submissions_form_idx` ON `wf_form_submissions` (`site_id`,`form_id`,`submitted_at`);--> statement-breakpoint
CREATE TABLE `wf_forms` (
	`site_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`page_id` text,
	`page_name` text,
	`fields` text NOT NULL,
	PRIMARY KEY(`site_id`, `id`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `sites` ADD `forms_synced_at` integer;