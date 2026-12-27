CREATE TABLE `consumption_tax_inputs` (
	`fiscal_year_id` integer PRIMARY KEY NOT NULL,
	`special_relief` integer DEFAULT false NOT NULL,
	`base_period_sales` integer,
	`interim_national` integer DEFAULT 0 NOT NULL,
	`interim_local` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`fiscal_year_id`) REFERENCES `fiscal_years`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `business_settings` ADD `owner_name_kana` text;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `postal_code` text;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `address` text;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `email` text;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `tax_office` text;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `invoice_reg_no` text;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `bank_account` text;--> statement-breakpoint
ALTER TABLE `business_settings` ADD `blue_qualified_books` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `small_business_mutual_aid` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `earthquake_insurance` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `widow_single_parent` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `student_disability` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `spouse` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `specific_relatives` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `casualty_loss` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `donation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `housing_loan_credit` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `worksheet_json` text;--> statement-breakpoint
-- 事業区分は business_settings の既定に従うので、ふだん使う税区分からは外す。
UPDATE `tax_categories` SET `code` = 'SALE_10', `label` = '課税売上 10%', `simplified_category` = NULL WHERE `code` = 'SALE_10_C5';--> statement-breakpoint
UPDATE `tax_categories` SET `code` = 'SALE_10_RET', `label` = '課税売上の返還 10%', `simplified_category` = NULL WHERE `code` = 'SALE_10_C5_RET';--> statement-breakpoint
UPDATE `tax_categories` SET `code` = 'SALE_10_BAD', `label` = '課税売上の貸倒れ 10%', `simplified_category` = NULL WHERE `code` = 'SALE_10_C5_BAD';--> statement-breakpoint
UPDATE `tax_categories` SET `code` = 'SALE_8', `label` = '課税売上 8%（軽減）', `simplified_category` = NULL WHERE `code` = 'SALE_8_C5';--> statement-breakpoint
UPDATE `tax_categories` SET `code` = 'SALE_8_RET', `label` = '課税売上の返還 8%（軽減）', `simplified_category` = NULL WHERE `code` = 'SALE_8_C5_RET';--> statement-breakpoint
UPDATE `tax_categories` SET `code` = 'SALE_8_BAD', `label` = '課税売上の貸倒れ 8%（軽減）', `simplified_category` = NULL WHERE `code` = 'SALE_8_C5_BAD';--> statement-breakpoint
UPDATE `tax_categories` SET `label` = '課税仕入 10%' WHERE `code` = 'PUR_10';--> statement-breakpoint
UPDATE `tax_categories` SET `label` = '課税仕入 8%（軽減）' WHERE `code` = 'PUR_8';--> statement-breakpoint
UPDATE `tax_categories` SET `label` = '課税仕入の返還 10%' WHERE `code` = 'PUR_10_RET';--> statement-breakpoint
UPDATE `tax_categories` SET `label` = '課税仕入の返還 8%（軽減）' WHERE `code` = 'PUR_8_RET';--> statement-breakpoint
UPDATE `tax_categories` SET `label` = '非課税売上' WHERE `code` = 'NONTAX_SALE';--> statement-breakpoint
UPDATE `tax_categories` SET `label` = '非課税仕入' WHERE `code` = 'NONTAX_PUR';--> statement-breakpoint
UPDATE `tax_categories` SET `label` = '対象外（仕入）' WHERE `code` = 'OUT_PUR';--> statement-breakpoint
-- 事業区分つきの税区分。新しい帳簿は表が空なので何も足さない（標準データの投入で入る）。
INSERT INTO `tax_categories` (`code`, `label`, `taxability`, `direction`, `rate`, `simplified_category`, `adjustment`)
SELECT 'SALE_' || r.column1 || '_C' || c.column1 || a.column2,
  a.column3 || ' ' || r.column2 || ' 第' || c.column1 || '種',
  'taxable', 'sale', r.column1, '第' || c.column1 || '種', a.column1
FROM (VALUES (10, '10%'), (8, '8%（軽減）')) r,
  (VALUES (1), (2), (3), (4), (5), (6)) c,
  (VALUES ('none', '', '課税売上'), ('return', '_RET', '課税売上の返還')) a
WHERE EXISTS (SELECT 1 FROM `tax_categories`);--> statement-breakpoint
UPDATE `business_settings` SET `tax_business_category` = '第' || `tax_business_category` || '種' WHERE `tax_business_category` IN ('1', '2', '3', '4', '5', '6');
