# journal-and-import-rework — タスク

## 1. 記帳

- [x] 1.1 相手科目の推測を根拠の順に並べ直し、提案に理由と確信度を付ける（`journal/counterAccount.ts`・`journal/suggest.ts`・`journal/merchants.ts`）
- [x] 1.2 二重の記帳の検出（日付の近さ・額・口座）と、確認待ちの一覧への表示
- [x] 1.3 確定済みの仕訳の修正・監査ログ・検索（金額・相手・税区分・由来）
- [x] 1.4 過去の仕訳を手本にした入力、摘要からの呼び出し
- [x] 1.5 自動仕訳ルールの条件（向き・金額・口座）と並び順、保存前の確かめ
- [x] 1.6 軽減税率 1% の税区分と、日付からの選択

## 2. 取込

- [x] 2.1 文字コード・日付・金額の読み取りを1か所にまとめる（`import/normalize.ts`）
- [x] 2.2 読み方の推測（`import/detect.ts`）と、読み取り結果の確認画面
- [x] 2.3 読み方の登録・取込・違うファイルの検出（`import/layout.ts`・`masters/importFormats.ts`）
- [x] 2.4 残高の突合を帳簿の残高まで広げ、差が生まれた日と原因の候補を返す（`import/reconcile.ts`）
- [x] 2.5 ほかの会計ソフトの仕訳帳の取り込み（`journalImport/*`）と、取り込む前の確かめ・取り消し

## 3. マスタ

- [x] 3.1 勘定科目の追加・改名・「使わない」
- [x] 3.2 補助科目・取引先・品目・部門・口座の「使わない」と、同じ取引先の補助科目が2つできない仕組み
- [x] 3.3 口座・カードの登録を1つの画面にまとめる

## 4. 仕上げ

- [ ] 4.1 批評で出た指摘の反映
- [ ] 4.2 `docs/csv-format.md`・`docs/data-model.md`・`docs/accounting-spec.md` を実装に合わせる
- [ ] 4.3 `pnpm build && pnpm test && pnpm lint && pnpm typecheck` 全通過
