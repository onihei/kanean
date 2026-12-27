ALTER TABLE `depreciation_entries` ADD `business_use_ratio` real DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE `fiscal_years` ADD `not_assets` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD `opening_year` integer;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD `first_used_month` text;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD `legal_life` integer;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD `chosen_amounts` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD `purchase_entry_id` integer REFERENCES journal_entries(id);--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD `sale_price` integer;--> statement-breakpoint
UPDATE `depreciation_entries` SET `business_use_ratio` = (SELECT `business_use_ratio` FROM `fixed_assets` WHERE `fixed_assets`.`id` = `fixed_asset_id`);--> statement-breakpoint
-- 標準の科目に「ソフトウェア」を足す。新しい帳簿は表が空なので何も足さない（標準データの投入で入る）。
INSERT INTO `statement_items` (`category_id`, `name`, `sort_order`)
SELECT c.`id`, 'ソフトウェア', (SELECT max(`sort_order`) FROM `statement_items` WHERE `category_id` = c.`id`)
FROM `account_categories` c
WHERE c.`name` = '無形固定資産' AND NOT EXISTS (SELECT 1 FROM `accounts` WHERE `name` = 'ソフトウェア');--> statement-breakpoint
INSERT INTO `accounts` (`statement_item_id`, `name`, `normal_balance`, `default_tax_category_id`, `is_system`, `is_active`, `sort_order`, `created_at`, `updated_at`)
SELECT i.`id`, 'ソフトウェア', 'debit', (SELECT `id` FROM `tax_categories` WHERE `code` = 'PUR_10'), 1, 1, i.`sort_order`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM `statement_items` i JOIN `account_categories` c ON c.`id` = i.`category_id`
WHERE i.`name` = 'ソフトウェア' AND c.`name` = '無形固定資産' AND NOT EXISTS (SELECT 1 FROM `accounts` WHERE `name` = 'ソフトウェア');--> statement-breakpoint
-- 除却の仕訳で使う「固定資産除却損」。標準に入る前に作った帳簿には無いことがある（前の版は、除却したときに足していた）。
INSERT INTO `statement_items` (`category_id`, `name`, `sort_order`)
SELECT c.`id`, '固定資産除却損', (SELECT max(`sort_order`) FROM `statement_items` WHERE `category_id` = c.`id`)
FROM `account_categories` c
WHERE c.`report_type` = 'PL' AND c.`name` = '経費' AND NOT EXISTS (SELECT 1 FROM `accounts` WHERE `name` = '固定資産除却損');--> statement-breakpoint
INSERT INTO `accounts` (`statement_item_id`, `name`, `normal_balance`, `default_tax_category_id`, `is_system`, `is_active`, `sort_order`, `created_at`, `updated_at`)
SELECT i.`id`, '固定資産除却損', 'debit', (SELECT `id` FROM `tax_categories` WHERE `code` = 'OUT'), 1, 1, i.`sort_order`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM `statement_items` i JOIN `account_categories` c ON c.`id` = i.`category_id`
WHERE i.`name` = '固定資産除却損' AND c.`report_type` = 'PL' AND NOT EXISTS (SELECT 1 FROM `accounts` WHERE `name` = '固定資産除却損');
