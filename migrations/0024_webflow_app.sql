CREATE TABLE `custom_scripts` (
	`site_id` text NOT NULL,
	`script_id` text NOT NULL,
	`version` text NOT NULL,
	`source` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`site_id`, `script_id`, `version`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `webflow_app_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`region` text NOT NULL,
	`client_id` text NOT NULL,
	`token_ciphertext` text NOT NULL,
	`token_fingerprint` text NOT NULL,
	`scopes` text NOT NULL,
	`webflow_site_ids` text NOT NULL,
	`app_name` text,
	`authorized_by` text,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `webflow_apps` (
	`region` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`secret_ciphertext` text NOT NULL,
	`updated_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `sites` ADD `app_grant_id` text REFERENCES webflow_app_grants(id) ON DELETE SET NULL;