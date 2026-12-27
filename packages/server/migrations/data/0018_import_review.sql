ALTER TABLE `documents` ADD `payment_entry_id` integer REFERENCES journal_entries(id);--> statement-breakpoint
ALTER TABLE `mapping_history` ADD `is_split` integer DEFAULT false NOT NULL;