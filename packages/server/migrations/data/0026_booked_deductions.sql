PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_tax_return_inputs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`fiscal_year_id` integer NOT NULL,
	`basic_deduction` integer DEFAULT 480000 NOT NULL,
	`social_insurance` integer,
	`small_business_mutual_aid` integer,
	`life_insurance` integer DEFAULT 0 NOT NULL,
	`earthquake_insurance` integer DEFAULT 0 NOT NULL,
	`widow_single_parent` integer DEFAULT 0 NOT NULL,
	`student_disability` integer DEFAULT 0 NOT NULL,
	`spouse` integer DEFAULT 0 NOT NULL,
	`spouse_dependents` integer DEFAULT 0 NOT NULL,
	`specific_relatives` integer DEFAULT 0 NOT NULL,
	`casualty_loss` integer DEFAULT 0 NOT NULL,
	`medical` integer DEFAULT 0 NOT NULL,
	`donation` integer DEFAULT 0 NOT NULL,
	`other_deductions` integer DEFAULT 0 NOT NULL,
	`housing_loan_credit` integer DEFAULT 0 NOT NULL,
	`estimated_prepaid` integer,
	`worksheet_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`fiscal_year_id`) REFERENCES `fiscal_years`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_tax_return_inputs`("id", "fiscal_year_id", "basic_deduction", "social_insurance", "small_business_mutual_aid", "life_insurance", "earthquake_insurance", "widow_single_parent", "student_disability", "spouse", "spouse_dependents", "specific_relatives", "casualty_loss", "medical", "donation", "other_deductions", "housing_loan_credit", "estimated_prepaid", "worksheet_json", "created_at", "updated_at") SELECT "id", "fiscal_year_id", "basic_deduction", "social_insurance", "small_business_mutual_aid", "life_insurance", "earthquake_insurance", "widow_single_parent", "student_disability", "spouse", "spouse_dependents", "specific_relatives", "casualty_loss", "medical", "donation", "other_deductions", "housing_loan_credit", "estimated_prepaid", "worksheet_json", "created_at", "updated_at" FROM `tax_return_inputs`;--> statement-breakpoint
DROP TABLE `tax_return_inputs`;--> statement-breakpoint
ALTER TABLE `__new_tax_return_inputs` RENAME TO `tax_return_inputs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `tax_return_inputs_fy_uq` ON `tax_return_inputs` (`fiscal_year_id`);--> statement-breakpoint
-- 記帳中の年度は、0円のままの欄を「入力なし」に直す（帳簿の支払いの合計を使うようになる）。
UPDATE `tax_return_inputs` SET
	`social_insurance` = nullif(`social_insurance`, 0),
	`small_business_mutual_aid` = nullif(`small_business_mutual_aid`, 0),
	`estimated_prepaid` = nullif(`estimated_prepaid`, 0)
WHERE `fiscal_year_id` IN (SELECT `id` FROM `fiscal_years` WHERE `status` = 'open');--> statement-breakpoint
-- 締めた年度は、申告したときの額を変えない（入力が無かった欄は 0円のまま）。
INSERT INTO `tax_return_inputs` (`fiscal_year_id`, `social_insurance`, `small_business_mutual_aid`, `estimated_prepaid`, `created_at`, `updated_at`)
SELECT `id`, 0, 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM `fiscal_years`
WHERE `status` <> 'open' AND `id` NOT IN (SELECT `fiscal_year_id` FROM `tax_return_inputs`);
