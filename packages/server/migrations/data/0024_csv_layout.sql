-- 一覧に無い銀行・カードの CSV の読み方を、列番号の指定から、列ごとの役割へ直す。見出しは前の版で控えていないので空にする。
WITH RECURSIVE `columns`(`i`) AS (SELECT 0 UNION ALL SELECT `i` + 1 FROM `columns` WHERE `i` < 63)
UPDATE `import_formats` SET `config` = (
	SELECT json_object(
		'header', NULL,
		'roles', json_group_array(
			CASE `i`
				WHEN `config` ->> '$.dateCol' THEN 'date'
				WHEN `config` ->> '$.amount.paidCol' THEN 'out'
				WHEN `config` ->> '$.amount.receivedCol' THEN 'in'
				WHEN `config` ->> '$.amount.amountCol' THEN CASE `config` ->> '$.amount.mode' WHEN 'signed' THEN 'signed' ELSE 'amount' END
				WHEN `config` ->> '$.amount.directionCol' THEN 'direction'
				WHEN `config` ->> '$.balanceCol' THEN 'balance'
				ELSE CASE WHEN `i` IN (SELECT `value` FROM json_each(`config`, '$.descCols')) THEN 'text' END
			END ORDER BY `i`
		),
		'outValues', coalesce(`config` -> '$.amount.outValues', json_array())
	) FROM `columns`
) WHERE json_valid(`config`);--> statement-breakpoint
ALTER TABLE `import_formats` RENAME COLUMN "config" TO "layout";--> statement-breakpoint
ALTER TABLE `import_formats` DROP COLUMN `is_active`;
