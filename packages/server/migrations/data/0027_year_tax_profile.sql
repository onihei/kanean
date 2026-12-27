ALTER TABLE `fiscal_years` ADD `filing_type` text DEFAULT 'blue' NOT NULL;--> statement-breakpoint
ALTER TABLE `fiscal_years` ADD `blue_deduction_e_tax` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `fiscal_years` ADD `blue_qualified_books` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `fiscal_years` ADD `tax_method` text DEFAULT 'simplified' NOT NULL;--> statement-breakpoint
ALTER TABLE `fiscal_years` ADD `tax_business_category` integer;--> statement-breakpoint
ALTER TABLE `fiscal_years` ADD `taxable_from` text;--> statement-breakpoint
-- 帳簿に1つだった申告のしかたを、いまある年度すべてへ写す（どの年度の税額も、移行の前と変わらない）。
UPDATE `fiscal_years` SET
  `filing_type` = s.`filing_type`,
  `blue_deduction_e_tax` = s.`blue_deduction_e_tax`,
  `blue_qualified_books` = s.`blue_qualified_books`,
  `tax_method` = s.`tax_method`,
  `tax_business_category` = CAST(substr(s.`tax_business_category`, 2, 1) AS INTEGER)
FROM (SELECT * FROM `business_settings` LIMIT 1) AS s;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `opened_on` text;--> statement-breakpoint
ALTER TABLE `business_settings` DROP COLUMN `filing_type`;--> statement-breakpoint
ALTER TABLE `business_settings` DROP COLUMN `blue_deduction_e_tax`;--> statement-breakpoint
ALTER TABLE `business_settings` DROP COLUMN `blue_qualified_books`;--> statement-breakpoint
ALTER TABLE `business_settings` DROP COLUMN `tax_method`;--> statement-breakpoint
ALTER TABLE `business_settings` DROP COLUMN `tax_business_category`;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `salaries` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `other_income` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `carried_losses` text;--> statement-breakpoint
-- 輸出免税の税区分。新しい帳簿は表が空なので何も足さない（標準データの投入で入る）。
INSERT INTO `tax_categories` (`code`, `label`, `taxability`, `direction`, `rate`, `adjustment`)
SELECT v.column1, v.column2, 'zero_rated', 'sale', 0, v.column3
FROM (VALUES
  ('SALE_0', '輸出免税売上', 'none'),
  ('SALE_0_RET', '輸出免税売上の返還', 'return')) v
WHERE EXISTS (SELECT 1 FROM `tax_categories`);--> statement-breakpoint
-- 書類の明細の税率は、0 を輸出免税、NULL を対象外に使う。
UPDATE `document_lines` SET `tax_rate` = NULL WHERE `tax_rate` = 0;--> statement-breakpoint
-- 標準の科目に「長期前払費用」を足す（事務所の礼金・権利金など）。同じ名前の科目を自分で作ってある帳簿には足さない。
INSERT INTO `statement_items` (`category_id`, `name`, `sort_order`)
SELECT c.`id`, '長期前払費用', (SELECT max(`sort_order`) FROM `statement_items` WHERE `category_id` = c.`id`)
FROM `account_categories` c
WHERE c.`name` = '投資その他の資産' AND NOT EXISTS (SELECT 1 FROM `accounts` WHERE `name` = '長期前払費用');--> statement-breakpoint
INSERT INTO `accounts` (`statement_item_id`, `name`, `normal_balance`, `default_tax_category_id`, `is_system`, `is_active`, `sort_order`, `created_at`, `updated_at`)
SELECT i.`id`, '長期前払費用', 'debit', (SELECT `id` FROM `tax_categories` WHERE `code` = 'PUR_10'), 1, 1, i.`sort_order`, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM `statement_items` i JOIN `account_categories` c ON c.`id` = i.`category_id`
WHERE i.`name` = '長期前払費用' AND c.`name` = '投資その他の資産' AND NOT EXISTS (SELECT 1 FROM `accounts` WHERE `name` = '長期前払費用');
