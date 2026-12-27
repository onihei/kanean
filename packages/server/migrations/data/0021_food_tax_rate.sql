-- 飲食料品の税率 1%（令和9年4月1日〜令和11年3月31日）の税区分。新しい帳簿は表が空なので何も足さない（標準データの投入で入る）。
INSERT INTO `tax_categories` (`code`, `label`, `taxability`, `direction`, `rate`, `adjustment`)
SELECT v.column1, v.column2 || ' 1%（飲食料品）', 'taxable', v.column3, 1, v.column4
FROM (VALUES
  ('SALE_1', '課税売上', 'sale', 'none'),
  ('SALE_1_RET', '課税売上の返還', 'sale', 'return'),
  ('SALE_1_BAD', '課税売上の貸倒れ', 'sale', 'bad_debt'),
  ('PUR_1', '課税仕入', 'purchase', 'none'),
  ('PUR_1_RET', '課税仕入の返還', 'purchase', 'return')) v
WHERE EXISTS (SELECT 1 FROM `tax_categories`);
