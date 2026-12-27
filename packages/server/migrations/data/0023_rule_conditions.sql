-- 自動仕訳ルールの条件を、摘要・入出金・金額・取込口座のすべてに合うものへ広げる。前の版は、摘要・金額・取込元のどれか1つだけだった。
CREATE TABLE `__new_auto_journal_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`memo` text,
	`priority` integer NOT NULL,
	`match_op` text NOT NULL,
	`match_value` text NOT NULL,
	`direction` text NOT NULL,
	`amount_min` integer,
	`amount_max` integer,
	`account_ref` text,
	`result_account_id` integer NOT NULL,
	`result_sub_account_id` integer,
	`result_tax_category_id` integer,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`result_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`result_sub_account_id`) REFERENCES `sub_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`result_tax_category_id`) REFERENCES `tax_categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- 新しい形に直せない条件（「金額に 5 を含む」など）は、摘要の条件として残し、使わないルールにする。
INSERT INTO `__new_auto_journal_rules` (`id`, `memo`, `priority`, `match_op`, `match_value`, `direction`, `amount_min`, `amount_max`, `account_ref`, `result_account_id`, `result_sub_account_id`, `result_tax_category_id`, `is_active`, `created_at`, `updated_at`)
SELECT
	`id`, nullif(trim(`name`), ''), `priority`,
	CASE WHEN `match_field` = 'description' THEN `match_op` ELSE 'contains' END,
	CASE WHEN coalesce(`low`, `high`, `ref`) IS NULL THEN `match_value` ELSE '' END,
	`direction`, `low`, `high`, `ref`,
	`result_account_id`, `result_sub_account_id`, `result_tax_category_id`,
	CASE WHEN `match_field` = 'description' OR coalesce(`low`, `high`, `ref`) IS NOT NULL THEN `is_active` ELSE 0 END,
	`created_at`, `updated_at`
FROM (
	SELECT r.*,
		CASE WHEN `match_field` = 'amount' THEN CASE `match_op` WHEN 'range' THEN json_extract(`match_value`, '$.min') WHEN 'equals' THEN cast(`match_value` AS integer) END END AS `low`,
		CASE WHEN `match_field` = 'amount' THEN CASE `match_op` WHEN 'range' THEN json_extract(`match_value`, '$.max') WHEN 'equals' THEN cast(`match_value` AS integer) END END AS `high`,
		CASE WHEN `match_field` = 'source' AND `match_op` = 'equals' THEN (SELECT `linked_account_ref` FROM `sub_accounts` WHERE `import_source_type` = r.`match_value` AND `linked_account_ref` IS NOT NULL ORDER BY `id` LIMIT 1) END AS `ref`
	FROM `auto_journal_rules` r
	WHERE `result_account_id` IS NOT NULL
);--> statement-breakpoint
DROP TABLE `auto_journal_rules`;--> statement-breakpoint
ALTER TABLE `__new_auto_journal_rules` RENAME TO `auto_journal_rules`;
