CREATE TABLE `proration_payees` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`setting_id` integer NOT NULL,
	`counterparty_id` integer,
	`description` text,
	`business_ratio` real NOT NULL,
	FOREIGN KEY (`setting_id`) REFERENCES `proration_settings`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`counterparty_id`) REFERENCES `counterparties`(`id`) ON UPDATE no action ON DELETE no action
);
