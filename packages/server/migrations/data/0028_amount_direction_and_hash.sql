-- 金額はいつも0円以上で持ち、増減は向きで表す。マイナスで入っていた明細（カードの返品など）と仕訳を、反対の向きのプラスに直す。
UPDATE `raw_transactions` SET `amount` = -`amount`, `direction` = CASE `direction` WHEN 'in' THEN 'out' ELSE 'in' END WHERE `amount` < 0;--> statement-breakpoint
UPDATE `journal_lines` SET `amount` = -`amount`, `tax_amount` = -`tax_amount`, `side` = CASE `side` WHEN 'debit' THEN 'credit' ELSE 'debit' END WHERE `amount` < 0;--> statement-breakpoint
-- 同じ明細を見分ける値を、いまの作り方にそろえる（import/types.ts・ec.ts・receiptImport.ts と同じ）。
-- 注文は「取得元・注文番号・行」、レシートは画像の sha256、銀行・カードは「日付・金額・向き・摘要・何件目か」。
-- 以前の帳簿の取り込みは、注文とレシートにも銀行・カードの作り方を当てていた。そのまま取り込むと、同じ注文が二重に入る。
-- 二重に入ってしまった後なら、値がぶつかる行はそのまま残す（OR IGNORE）。どちらかが合っていれば、もう一度は入らない。
UPDATE OR IGNORE `raw_transactions` SET `dedup_hash` = `next`.`hash` FROM (
	SELECT `id`, CASE
		WHEN `image` IS NOT NULL THEN `image`
		WHEN `order_id` IS NOT NULL THEN sha256(`source` || char(31) || `order_id` || char(31) || `line`)
		ELSE sha256(`txn_date` || char(31) || `amount` || char(31) || `direction` || char(31) || `description` || char(31) || (row_number() OVER (PARTITION BY `account_ref`, `txn_date`, `amount`, `direction`, `description` ORDER BY `id`) - 1))
	END AS `hash`
	FROM (
		SELECT `id`, `account_ref`, `txn_date`, `amount`, `direction`, coalesce(`description`, '') AS `description`,
			json_extract(`payload`, '$.image.sha256') AS `image`,
			json_extract(`payload`, '$.orderId') AS `order_id`,
			coalesce(json_extract(`payload`, '$.source'), (SELECT `source_type` FROM `import_batches` WHERE `id` = `batch_id`)) AS `source`,
			coalesce('adj:' || json_extract(`payload`, '$.adjustment'), json_extract(`payload`, '$.lineNo')) AS `line`
		FROM (SELECT *, CASE WHEN json_valid(`raw_payload`) THEN `raw_payload` ELSE '{}' END AS `payload` FROM `raw_transactions`)
	)
) AS `next` WHERE `next`.`id` = `raw_transactions`.`id` AND `next`.`hash` IS NOT NULL;
