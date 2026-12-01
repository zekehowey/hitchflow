CREATE TABLE `item_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`item_id` text NOT NULL,
	`actor_user_id` text,
	`kind` text NOT NULL,
	`before` text NOT NULL,
	`after` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `item_revisions_item_idx` ON `item_revisions` (`collection_id`,`item_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`trigger_type` text NOT NULL,
	`secret_ciphertext` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `webhooks_site_idx` ON `webhooks` (`site_id`);--> statement-breakpoint
ALTER TABLE `sites` ADD `hook_token_hash` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `hook_last_at` integer;