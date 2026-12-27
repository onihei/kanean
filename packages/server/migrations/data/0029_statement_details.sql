ALTER TABLE `tax_return_inputs` ADD `family_workers` text;--> statement-breakpoint
ALTER TABLE `tax_return_inputs` ADD `special_notes` text;--> statement-breakpoint
-- 期末商品棚卸高は、売上原価から引く科目。残高は貸方に立つ（借方の科目のままだと、正しい棚卸でもマイナスに見える）。
UPDATE `accounts` SET `normal_balance` = 'credit' WHERE `statement_item_id` IN (SELECT `id` FROM `statement_items` WHERE `statement_line_code` = 'AOIRO.PL.CLOSE_STOCK');
