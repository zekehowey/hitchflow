CREATE TABLE `form_upload_settings` (
	`site_id` text PRIMARY KEY NOT NULL,
	`public_key` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`max_mb` integer DEFAULT 10 NOT NULL,
	`kinds` text NOT NULL,
	`retention_days` integer,
	`per_form` text DEFAULT '{}' NOT NULL,
	`extra_origins` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `form_upload_settings_key_unique` ON `form_upload_settings` (`public_key`);--> statement-breakpoint
CREATE TABLE `form_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`form_name` text,
	`field_name` text,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`size` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`ip_hash` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`submitted_at` integer,
	`deleted_at` integer,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `form_uploads_site_idx` ON `form_uploads` (`site_id`,`status`,`created_at`);