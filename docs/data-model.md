# データモデル設計書 — Kanean（v2）

> [PRD.md](./PRD.md) の §5.1 データアーキテクチャを具体化する。
> **control plane（共通1DB）** と **data plane（帳簿ごとDB）** の2層で定義する。
> 対象: 個人事業主・青色申告・簡易課税・固定資産・家事按分。
>
> 列の定義は `packages/server/src/db/data/schema.ts` が実体で、本書は意味と決まりを書く。

---

## 0. 設計方針

| # | 方針 |
|---|---|
| D-1 | 金額は **INTEGER（円・小数なし）** で保持。税計算の端数処理は事業者設定に従い計算時に適用 |
| D-2 | 日付は **TEXT（ISO8601 `YYYY-MM-DD`）**。日時は `YYYY-MM-DDTHH:MM:SSZ` |
| D-3 | 真偽値は **INTEGER（0/1）**。区分値は **TEXT enum**（値はコメントで列挙） |
| D-4 | 比率（事業利用比率等）は **REAL**（0.01〜100、小数あり） |
| D-5 | 主キーは原則 `INTEGER PRIMARY KEY`。control plane の books.id のみ不透明ID（ULID/TEXT） |
| D-6 | 勘定科目体系・各種マスタは **ユーザーDB内に保持**。標準データはテンプレートからシード（`is_system`で区別） |
| D-7 | 年度をまたぐデータは `fiscal_year_id` で区切る |
| D-8 | 物理削除より **論理削除（`is_active`/`deleted_at`）** を基本（青色申告の帳簿訂正履歴要件） |
| D-9 | 主要テーブルへ `created_at` / `updated_at` を付与 |
| D-10 | `journal_entries` に存在する仕訳は **draft または confirmed**。元帳・試算表・決算は `confirmed` のみ集計する（[案B] 取込提案は draft で生成し、確認画面で明細編集して登録＝confirmed化） |

---

## 1. Control Plane（`control.sqlite`）

帳簿を跨いで参照が必要なものだけ。会計データは置かない。
認証・課金は持たない（[architecture.md] §5。ローカル単一ユーザー・127.0.0.1 限定バインド）。

### 1.1 `books`
| 列 | 型 | 説明 |
|---|---|---|
| id | TEXT PK | ULID。data plane ファイル名 `books/{id}.sqlite` に対応 |
| name | TEXT NOT NULL | 表示名（初回自動作成は「マイ帳簿」）。事業者名は data plane の `business_settings` が正 |
| created_at / updated_at | TEXT | |
| archived_at | TEXT NULL | アーカイブ日時（ISO8601）。NULL=アクティブ |

1インスタンスで**複数の帳簿**を持てる（税理士が顧問先を N 冊持つ想定）。
起動時にアクティブが0冊なら1冊自動作成する。**削除 API は提供しない**（不可逆で消えるのは税務データ）。

**アーカイブ**（`archived_at`）は削除の代替ではなく「一覧から下げる」だけ。control plane の状態変更のみで
data plane のファイル・証憑は残り、いつでも復帰できる。顧問契約の終了にも使う。
アーカイブ済みは**選択候補ではない**＝一覧の既定・暗黙解決・400 の候補から外れ、明示指定でのみ到達できて
参照は可・更新は 409（[architecture.md] §5）。最後のアクティブ帳簿はアーカイブできない
（アクティブ0冊は起動時の自動作成を誘発し、空の帳簿が生えるため）。

> `archived_at` は「アーカイブされた事実」だけを表す。将来の帳簿受け渡し（貸出中・預かり中）は
> これと直交する状態なので、単一の `status` 列に畳まず別に持つ（[roadmap.md] Phase 6）。

### 1.2 `backup_status`
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| book_id | TEXT FK→books.id | |
| last_backup_at | TEXT | 最後に控えた日時。失敗しても消さない |
| last_status | TEXT | success / failed |
| destination | TEXT | 控えの置き場所（CLI のバックアップでは、スナップショットの絶対パス） |
| detail | TEXT | 控えた内容の sha256。失敗したときは、画面に出す理由 |

控えの一覧はここには持たない。置き場所にある目録（`kanean.json`）が正（[architecture.md] §11.2）。

### 1.3 `app_settings`
| 列 | 型 | 説明 |
|---|---|---|
| key | TEXT PK | 設定キー |
| value | TEXT NOT NULL | 値（文字列。妥当性はサーバが検証し、未知・壊れた値は「未設定」として扱う） |
| updated_at | TEXT NOT NULL | |

帳簿を跨ぐアプリ全体の設定。帳簿ファイルは可搬（エクスポート・受け渡し）なので、アプリの都合は data plane に持ち込まない。

| key | 値 |
|---|---|
| `app_mode` | `personal`＝じぶんの帳簿 / `office`＝事務所 |
| `backup_folder` | 控えの置き場所の絶対パス。無ければ `$DATA_DIR/backups` |

モードは起動導線と UI の露出範囲だけを決め、帳簿解決の規約は変えない（[architecture.md] §5）。

> 旧 `users` / `identities` / `sessions` / `subscriptions` は廃止済み
> （GitHub OAuth・セッション・課金の撤回に伴い DROP）。

## 2. Data Plane（`books/{book_id}.sqlite`）

### 2.1 `business_settings`（1行）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | 常に1 |
| business_name | TEXT | 事業者名 |
| owner_name | TEXT | 氏名 |
| owner_name_kana | TEXT | フリガナ |
| phone / email | TEXT | 連絡先（請求書の差出人にも使う） |
| postal_code / address | TEXT | 納税地。申告書の様式と請求書に差し込む |
| tax_office | TEXT | 提出先の税務署名（「税務署」を除いた名前） |
| invoice_reg_no | TEXT | 適格請求書発行事業者の登録番号（T＋13桁。未登録は NULL） |
| bank_account | TEXT | 請求書に載せる振込先（自由記入・改行可） |
| entity_type | TEXT | `individual` 固定 |
| filing_form | TEXT | `general`/`real_estate` |
| industry | TEXT | 業種・職業（申告書に書く言葉） |
| prefecture | TEXT | 都道府県 |
| opened_on | TEXT | 開業した日。帳簿より前から続けている事業なら NULL のままでよい（開業した年の扱いは [accounting-spec.md] §11.4） |
| ebook_storage | INTEGER | 電子帳簿保存 0/1 |
| evidence_capture | INTEGER | 連携サービスの取込で証憑を残すか 0/1 |
| accounting_method | TEXT | `tax_included`(税込)。税抜は選ばせない |
| rounding_sales | TEXT | 売上端数 `floor`/`round`/`ceil` |
| rounding_purchase | TEXT | 仕入端数 同上 |
| depreciation_record_method | TEXT | `direct`(直接法)/`indirect`(間接法) |
| created_at / updated_at | TEXT | |

> 青色か白色か・消費税の計算方法のように、年分ごとに決まるものはここに持たず、年度に持つ（§2.2）。

### 2.2 `fiscal_years`
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| start_date / end_date | TEXT | 期首/期末 |
| status | TEXT | open / closed。open は同時に2本まで（前の年の決算と、新しい年の記帳） |
| closing_checks | TEXT(JSON) | 決算の手順で「確かめた」と印を付けた項目（openItems 年をまたぐ売上と支払い / stock 棚卸 / ownUse 家事消費 / proration 家事按分 / family 家族への給与） |
| not_assets | TEXT(JSON) | 固定資産ではないと確かめた、購入の仕訳の id |
| filing_type | TEXT | `blue`/`white`（既定 blue） |
| blue_deduction_e_tax / blue_qualified_books | INTEGER | 青色申告特別控除の上乗せの要件（期限内に e-Tax で出す／優良な電子帳簿の届出）。どちらも既定 0。額は年分ごとに core が決める |
| tax_method | TEXT | `simplified`(簡易課税)/`general`(一般課税。申告額は計算しない)/`exempt`(免税) |
| tax_business_category | INTEGER | 簡易課税の既定の事業区分（1〜6）。NULL なら第5種で計算し、未設定だと知らせる |
| taxable_from | TEXT | 年の途中で課税事業者になった日。1年を通して同じなら NULL（[accounting-spec.md] §3.2.2） |
| created_at | TEXT | |

> `filing_type` から `taxable_from` までが、その年分の**申告のしかた**（`PUT /api/tax-profile`）。次の年度は前の年度と同じ内容で始まり
> （`taxable_from` だけは引き継がない）、変えられるのは開いている年度だけ。締めた年度の申告書は、あとで設定を変えても変わらない。

> **初回年度の確定**: 最初の会計年度は**利用開始時にユーザーが対象年度を明示選択**して作成する（暦年 1/1〜12/31・`status='open'`、`POST /api/fiscal-years`）。CSVの先頭行から年度を推測する旧仕様は廃止（壊れたCSVで年度が誤確定し、以後の取込が C-8 ゲートで弾かれ続ける事故を防ぐ）。
> 既定値は申告実務に合わせ **1〜4月は前年・それ以外は当年**（確定申告は前年分を翌年2〜3月に提出するため。`GET /api/fiscal-years/suggested`）。年度未設定では取込・帳票は実行できない。誤った年度をやり直す場合はユーザーデータを初期化する。

> **翌年度**: 「次の年度を始める」（`POST /api/fiscal-years/next`）か、年度を締めたとき（`POST /api/close`）に作る。締める前に始めた翌年度の開始残高は暫定で、前の年の仕訳が変わるたびに計算し直す。締めると固定し、締めを取り消すと暫定に戻る（[accounting-spec.md] §1.5）。
> 対象の年度は `X-Fiscal-Year` ヘッダ（または `?fiscalYear=`）で受ける。無ければ、始まっている open 年度のうち新しいもの（[architecture.md] §5）。

---

### 2.3 勘定科目体系（5階層）

```
report_type（帳票: BS/PL）
  └ account_categories（分類）  ← section（流動資産 等）を保持
       └ statement_items（決算書科目）  ← 決算書/申告書の行
            └ accounts（勘定科目）
                 └ sub_accounts（補助科目）
```
> 1決算書科目に複数勘定科目がぶら下がる例あり（棚卸資産→商品/材料…、福利厚生費→福利厚生費/法定福利費）。

#### 2.3.1 `account_categories`（分類）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| report_type | TEXT | `BS`/`PL` |
| section | TEXT | **決算書のセクション**。BS: 流動資産/固定資産/繰延資産/流動負債/固定負債/資本 ／ PL: 売上/売上原価/経費/その他 |
| name | TEXT | 現金及び預金 / 経費 等 |
| sort_order | INTEGER | |

#### 2.3.2 `statement_items`（決算書科目）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| category_id | INTEGER FK→account_categories | |
| name | TEXT | 普通預金 / 水道光熱費 等 |
| statement_line_code | TEXT | 決算書/申告書の該当行コード（帳票マッピング仕様で定義） |
| sort_order | INTEGER | |

#### 2.3.3 `accounts`（勘定科目）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| statement_item_id | INTEGER FK→statement_items | |
| name | TEXT | |
| default_tax_category_id | INTEGER FK→tax_categories | 既定税区分 |
| search_key | TEXT | 検索キー |
| normal_balance | TEXT | `debit`/`credit` |
| is_active | INTEGER | 使用 0/1。0 は「使わない」＝候補に出さないだけで、過去の仕訳はそのまま |
| is_system | INTEGER | 標準科目 1 / ユーザー追加 0。標準科目は削除できない |
| sort_order | INTEGER | |
| created_at / updated_at | TEXT | |

#### 2.3.4 `sub_accounts`（補助科目）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| account_id | INTEGER FK→accounts | |
| name | TEXT | 例「三菱UFJ銀行 普通1234567」「青葉商事株式会社」 |
| default_tax_category_id | INTEGER FK→tax_categories | 任意 |
| counterparty_id | INTEGER FK→counterparties | 任意（取引先補助科目）。同一(account_id, counterparty_id)は1件のみ（get-or-create で一意化） |
| linked_account_ref | TEXT | 取込元口座/カードの識別子 |
| import_source_type | TEXT | 取込口座の種類（`bank_ufj` など。取込口座でなければ NULL） |
| is_active | INTEGER | |
| sort_order | INTEGER | |
| created_at / updated_at | TEXT | 「補助科目なし」はNULLで表現 |

> 取引先補助科目（売掛/買掛の取引先別繰越）は、請求書起票（§2.13）と開始残高グリッドの「取引先別の繰越を追加」の両経路で `getOrCreateCounterpartySubAccount` を通じ作成され、同一(勘定, 取引先)に**収束**する（`createSubAccount` も同一取引先の二重作成を拒否）。開始残高で先に作っても、後の請求書起票は同じ補助科目へ計上される。

#### 2.3.5 `tax_categories`（税区分マスタ）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| code | TEXT | 一意コード（例 `SALE_10_C5`, `PUR_8`, `OUT`） |
| label | TEXT | 原表記（例「課売 8% 五種」） |
| taxability | TEXT | `taxable`/`zero_rated`(輸出免税)/`non_taxable`/`out_of_scope` |
| direction | TEXT | `sale`/`purchase`/`none` |
| rate | INTEGER | 税率%（10/8/1/0、NULL=対象外）。1 は 2027年4月1日〜2029年3月31日の飲食料品（[accounting-spec.md] §2.2） |
| simplified_category | TEXT | 簡易課税 事業区分（売上系のみ）。NULL は年度の既定に従う |
| adjustment | TEXT | `none`/`return`(返還)/`bad_debt`(貸倒) |
| is_active | INTEGER | |

---

### 2.4 `departments`（部門マスタ）
仕訳帳CSVの「借方部門/貸方部門」に対応。個人事業主では通常未使用だが、明細レベルの区分として保持。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| name | TEXT | 部門名 |
| is_active | INTEGER | |
| sort_order | INTEGER | |

### 2.5 `counterparties`（取引先マスタ）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| name | TEXT | 取引先名 |
| name_kana | TEXT | カナ |
| honorific | TEXT | 敬称（御中/様…） |
| customer_code | TEXT | 顧客コード |
| invoice_reg_no | TEXT | 適格請求書発行事業者 登録番号 |
| peppol_id | TEXT | Peppol ID（電子インボイス） |
| payment_term_month | TEXT | 支払期限・月（当月/翌月…） |
| payment_term_day | TEXT | 支払期限・日（末日/15日…） |
| holiday_adjustment | TEXT | 土日祝調整（変更しない/前営業日/翌営業日） |
| zip / prefecture / address1 / address2 | TEXT | 連絡先住所 |
| phone / email / cc_email | TEXT | 連絡先 |
| contact_name / contact_title | TEXT | 担当者（MVPは1件内包。複数=将来 `counterparty_departments`） |
| memo | TEXT | |
| is_active | INTEGER | |
| created_at / updated_at | TEXT | |

> **同じ名前の取引先は2つ作れない**（㈱ と 株式会社、全角と半角、空白の違いは同じ名前とみる。`partnerKey`）。売掛金の残高と入金の照合が2つに分かれるのを防ぐ。
> もう2つあるものは、1つに**まとめられる**（`masters/mergeCounterparties.ts`）: 仕訳・書類・補助科目・開始残高・支払先ごとの按分をまとめる先に移し、
> もとの取引先は使わないことにする。金額は変わらないので、締めた年度の仕訳の名前も移す。
>
> 連絡先は1件だけ持つ。取引先の中に複数の担当を持つ必要が出たら `counterparty_departments` を足す。
> 「繰越残高額」は取引先別の売掛/買掛繰越 → `opening_balances`（補助科目=取引先）で表現。

### 2.6 `items`（品目マスタ）
請求書明細から参照（直接入力も可）。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| name | TEXT | 品目（品名/品番） |
| item_code | TEXT | 品目コード |
| unit_price | INTEGER | 単価 |
| default_quantity | INTEGER | 既定数量 |
| unit | TEXT | 単位 |
| detail | TEXT | 品目詳細 |
| tax_rate | INTEGER | 消費税率%（10/8、0=輸出免税、NULL=対象外）。8 は飲食料品の意味で、書類に入れるときに書類の日付の税率（8% または 1%）に直す |
| withholding | INTEGER | 源泉徴収する 0/1 |
| is_active | INTEGER | |

---

### 2.7 開始残高 `opening_balances`
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| fiscal_year_id | INTEGER FK→fiscal_years | |
| account_id | INTEGER FK→accounts | |
| sub_account_id | INTEGER FK→sub_accounts | NULL可 |
| side | TEXT | `debit`/`credit` |
| amount | INTEGER | |

> 元入金もこの表で表現。貸借合計一致を整合性チェックで担保。口座の明細や固定資産台帳に合わせてまとめて動かす規則は [accounting-spec.md] §1.6。

### 2.7.1 申告の入力 `tax_return_inputs` / `consumption_tax_inputs`（年度別・1行）

帳簿から導けない、年ごとの入力だけを持つ。計算結果は持たない（毎回 core で計算する）。

| `tax_return_inputs` | 型 | 説明 |
|---|---|---|
| fiscal_year_id | INTEGER FK→fiscal_years | UNIQUE |
| social_insurance … donation | INTEGER | 所得控除の額（申告書 第一表の欄ごと）。`social_insurance`・`small_business_mutual_aid`・`estimated_prepaid` は **NULL なら帳簿の支払いの合計を使う**（0 は「無い」と入れたこと） |
| worksheet_json | TEXT | 控除の計算欄（支払った保険料・生年月日など）。欄があれば、直接入れた額より優先する |
| salaries | TEXT(JSON) | 給与の源泉徴収票の一覧（支払者・所在地・支払金額・源泉徴収税額・社会保険料・年末調整の有無）。無ければ NULL |
| other_income | INTEGER | 事業と給与のほかに、この帳簿で計算しない所得がある 0/1 |
| carried_losses | TEXT(JSON) | 前の3年の赤字のうち、入力した額（`{"2024": 1500000}`）。書いていない年は、前の年度の帳簿から計算する |
| family_workers | TEXT(JSON) | 白色申告の事業専従者（`{"spouse": true, "others": 1}`）。いなければ NULL |
| special_notes | TEXT | 決算書の「本年中における特殊事情」 |
| housing_loan_credit | INTEGER | 住宅借入金等特別控除（税額控除） |
| estimated_prepaid | INTEGER | 予定納税額。NULL なら帳簿で払った額 |
| basic_deduction | INTEGER | **読まない**（基礎控除は年分と合計所得金額で決まる。列は互換のため残す） |
| other_deductions | INTEGER | 欄を分ける前に入れた「その他」 |

| `consumption_tax_inputs` | 型 | 説明 |
|---|---|---|
| fiscal_year_id | INTEGER PK FK→fiscal_years | |
| special_relief | INTEGER | 2割特例・3割特例を使う 0/1 |
| base_period_sales | INTEGER | 基準期間（前々年）の課税売上高。帳簿があれば帳簿から計算する |
| interim_national / interim_local | INTEGER | 中間納付した額（国税・地方） |

### 2.7.2 提出の記録 `filing_records`

提出した事実を記録する。有効性や手続きの要否は判定しない。同じ年度に複数持てる（税目違い・出し直し）。

| 列 | 型 | 説明 |
|---|---|---|
| fiscal_year_id | INTEGER FK→fiscal_years | 締めた年度にも記録できる |
| tax_kind | TEXT | `income_tax` / `consumption` |
| method | TEXT | `corner_etax` / `paper` / `other` |
| submitted_on | TEXT | 提出日（その年が終わったあとの日） |
| receipt_number / memo | TEXT | 受付番号・メモ |
| amount | INTEGER | 記録したときの帳簿で計算した税額（戻るときは負）。あとで帳簿が変わって違ってきたら知らせる |

---

### 2.8 仕訳

#### 2.8.1 `journal_entries`（ヘッダ）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | CSVの「取引No」に対応 |
| fiscal_year_id | INTEGER FK→fiscal_years | |
| entry_date | TEXT | 取引日 |
| slip_no | TEXT | 伝票番号（任意） |
| description | TEXT | 摘要 |
| memo | TEXT | メモ（摘要とは別。200字） |
| source | TEXT | 手入力 `manual` / 取込 `import`・`auto_rule`・`auto_institution`・`transfer`（口座間の振替）/ ほかの会計ソフトの仕訳帳 `journal_csv` / 請求書 `invoice` / 決算 `depreciation`・`proration`・`stock`・`allowance`・`consumption_tax`・`rollover` / 資産の処分 `retirement`・`sale` |
| source_ref | TEXT | 生成元参照。取込は raw_transactions.id（振替は `出金:入金`）、仕訳帳の取り込みは `取込の id:中身の印`（[csv-format §9.2]）、償却と処分は fixed_assets.id、台帳の登録と一緒に作った受け入れの仕訳は `asset:<id>`（資産を消すと一緒に消す） |
| status | TEXT | `confirmed`/`draft`（[案B] D-10参照） |
| created_at / updated_at | TEXT | |

> 決算と資産の処分の仕訳は、仕訳帳からは直せない（計算し直すと消えるため）。直す場所は、それを作った画面。

#### 2.8.2 `journal_lines`（明細）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| entry_id | INTEGER FK→journal_entries | |
| line_no | INTEGER | |
| side | TEXT | `debit`(借方)/`credit`(貸方) |
| account_id | INTEGER FK→accounts | |
| sub_account_id | INTEGER FK→sub_accounts | NULL可 |
| department_id | INTEGER FK→departments | NULL可（CSVの部門列） |
| counterparty_id | INTEGER FK→counterparties | NULL可（明細直付け。CSVの取引先列） |
| amount | INTEGER | 金額（税込/税抜は経理方式に従う） |
| tax_category_id | INTEGER FK→tax_categories | 明細ごとの税区分 |
| tax_amount | INTEGER | 消費税額（算出値） |
| is_qualified_invoice | INTEGER | 適格（インボイス）0/1。CSVのインボイス列 |
| proration_applied | INTEGER | 家事按分適用済み 0/1 |
| description | TEXT | 明細摘要（任意） |

> 整合性: entry内で Σ借方 = Σ貸方。総勘定元帳の「相手勘定科目・残高」は明細からの**導出ビュー**（テーブル化しない）。

#### 2.8.3 `attachments`（証憑・添付ファイル）
仕訳の証憑のほか、提出の記録の控え、発行した請求書の控え（PDF）、請求書に載せる角印・ロゴの画像も同じ表に置く。
取り込んだ明細から来た証憑は、仕訳を消すと明細に移し、作り直した仕訳に戻す（証憑だけが消えないように）。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| target_type | TEXT | `journal_entry`（証憑）/`raw_transaction`（仕訳を消した明細の証憑）/`filing_record`（申告の控え）/`document`（発行した書類の控え。出し直しても前の控えを残す）/`seal`（書類に載せる角印・ロゴ。`target_id` は 1 だけで、差し替えると前の画像は消す） |
| target_id | INTEGER | 対象ID（index `attachments_target_idx` on (target_type,target_id)） |
| raw_id | INTEGER | 取り込んだ明細から来た証憑なら、その明細。2つの明細を振替の1件の仕訳にまとめても、やめたときに元の明細へ戻す |
| file_name | TEXT | 表示名（クライアント申告。DL 時に RFC5987 エンコード） |
| storage_path | TEXT | `DATA_DIR/books/{bookId}/attachments/` 配下の**サーバ生成リーフ名**（クライアント名は使わない＝traversal 防止）。クライアントへは返さない |
| content_type | TEXT | MIME（PDF/JPEG/PNG/HEIC/HEIF を受理） |
| sha256 | TEXT | SHA-256 hex（slice8 追加・電帳法 真実性確保の基盤＝改ざん検知用） |
| file_size | INTEGER | バイト数（slice8 追加） |
| uploaded_at | TEXT | アプリ層 ISO 文字列（**認定タイムスタンプ＝TSA ではない**） |

> ⚠️ 真実性確保の基盤（sha256・サイズ・検索インデックス）は用意するが、**電帳法の保存要件
> （検索要件・訂正削除履歴・タイムスタンプ認定・見読性）の充足判断は申告者/税理士の責任**であり、
> システムは「電帳法準拠」を宣言しない。保存時暗号化・鍵管理・TSA・OCR・添付の訂正削除履歴は
> スコープ外（人間/専門家ゲート。[architecture] A-3）。

#### 2.8.4 `tags` / `entry_tags`
| `tags` | 型 | |
|---|---|---|
| id | INTEGER PK | |
| name | TEXT | UNIQUE |

| `entry_tags` | 型 | |
|---|---|---|
| entry_id | INTEGER FK→journal_entries | |
| tag_id | INTEGER FK→tags | PK(entry_id, tag_id) |

> 請求書のタグも同 `tags` を参照（`document_tags` を将来追加）。

#### 2.8.5 `audit_logs`（仕訳の変更の記録）
確定した仕訳を直した・消した・確定を取り消したときに、前と後の内容を残す。追記だけで、直したり消したりはしない。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| target_type / target_id | TEXT / INTEGER | `journal_entry` と仕訳の id。仕訳を消しても残る |
| action | TEXT | `update` / `unconfirm` / `delete` |
| before / after | TEXT(JSON) | 日付・摘要・明細。`delete` の after は NULL |
| note | TEXT | 理由。アプリが消した・入れ替えた仕訳（決算の入れ直し・仕訳帳の取り消しなど）には、アプリが書く |
| at | TEXT | 日時 |

> 年度をまたいで日付を直した仕訳は、前の年度と後の年度の両方の一覧に出る。

---

### 2.9 自動仕訳

> **推測の順（重要）**: データは手元にしか無いので、ほかの利用者の傾向は使えない。(1) **自分で決めたルール** →
> (2) **自分が確定した履歴** → (3) 金融機関の決まった摘要・追加したカードや EC の引き落とし・得意先からの入金 → (4) ほかの会計ソフトから移した仕訳帳の科目 →
> (5) 店名の辞書、の順に、先に当たったものを1つだけ採り、理由を添えて出す（`journal/counterAccount.ts`）。
> ただし、カードや EC を追加する前に覚えた履歴は、そこへの支払いには使わない（二重計上になる。[csv-format §8.5]）。

> **AI の提案との関係（重要）**: 取込スキルが **AI の提案を付けて**送ってきた明細では、科目の分類は AI が担い（確定履歴 ▶ md ポリシー。[acquisition-skill-spec §7]）、本節の推測は関与しない。提案の無い明細（CSV の取込・アプリ内の巡回）は、本節の推測で埋める。両者を繋ぐのが `mapping_history`（§2.9.2）＝UIでの確定実績を次回のAI提案へ優先反映する学習ループ。

#### 2.9.1 `auto_journal_rules`（ユーザー定義ルール）
> AI の提案が付いた明細には当てはめない（[acquisition-skill-spec §7.1]）。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| memo | TEXT | メモ（任意） |
| priority | INTEGER | 小さいほど先。画面の並び順 |
| match_op | TEXT | contains / equals / regex。大文字小文字・全角半角・空白の違いは無視する |
| match_value | TEXT | 摘要の条件。空なら摘要は問わない |
| direction | TEXT | in / out / any |
| amount_min / amount_max | INTEGER | 金額の範囲（NULL は問わない） |
| account_ref | TEXT | 取込口座（sub_accounts.linked_account_ref）。NULL はすべて |
| result_account_id | INTEGER FK→accounts | |
| result_sub_account_id | INTEGER FK→sub_accounts | 任意 |
| result_tax_category_id | INTEGER FK→tax_categories | 任意 |
| is_active | INTEGER | |
| created_at / updated_at | TEXT | |

> 書いた条件のすべてに合う明細に当てはめる。摘要・金額・口座のどれも書いていないルールは作れない。

#### 2.9.2 `mapping_history`（履歴学習）
過去に確定した「摘要パターン→科目」を記録し、次回の取込でサジェスト。ほかの会計ソフトから移した仕訳帳の分は、`source_type='journal_csv'` で別に持つ（[csv-format §9.6]。取り込みと取り消しのたびに数え直す）。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| source_type | TEXT | 口座/カード種別 |
| pattern | TEXT | 正規化した摘要キー |
| account_id | INTEGER FK→accounts | |
| sub_account_id | INTEGER FK→sub_accounts | 任意 |
| tax_category_id | INTEGER FK→tax_categories | 任意 |
| is_split | INTEGER | 直近の仕訳が複数の科目に分かれていた 0/1（借入金の返済など）。同じ科目1つで確定させない目印 |
| hit_count | INTEGER | 採用回数（サジェスト順位） |
| last_used_at | TEXT | 最後に確定した日時 |

- **EC連携への転用（スキルトラック）**: `source_type=amazon/rakuten`・`pattern=正規化 item_name` で同テーブルを使う。**UIで draft を確定した時に「品目→科目」を書き戻す**フックを持ち、これがスキルのAI分類の最優先入力になる（学習ループ・[acquisition-skill-spec §7.2]）。
- **AIへの注入は絞る（payload を履歴総量から切り離す）**: スキルが叩く `GET 分類履歴` API は今回バッチの品名に**関連する行**だけ返す＝① 集約済みペア（`hit_count`）② 品名トークン一致のプレフィルタ ③ `last_used_at` 直近 **12か月以内** ④ `recency × hit_count` 上位K件（例 200）。**行は削除しない**（忘却＝注入ポリシーであり監査・再学習用に残す）。詳細 [acquisition-skill-spec §7.3]。
- **学習汚染の境界**: institution（源泉/消費税/利息）は決定的再導出のため学習しない（[csv-format §5]）。EC経費の品目分類はユーザー自身の明示判断・税影響限定のため学習してよい。

---

### 2.10 取込（CSV / EC）

#### 2.10.1 `import_batches`
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| source_type | TEXT | bank_ufj / bank_shinsei / card_mufg_visa / amazon / rakuten / `format:{id}`（§2.10.3）。仕訳帳の取り込みは `journal_csv`（`raw_transactions` は作らない） |
| account_ref | TEXT | 口座識別子（sub_accounts.linked_account_ref と対応） |
| file_name | TEXT | |
| imported_at | TEXT | 取り込んだ日時。新しい明細が無かった回も行を残す（年が明けてから取り込んだかを、決算の点検が見る。[accounting-spec.md] §9.2） |
| row_count | INTEGER | |
| status | TEXT | done / partial / failed |
| made | TEXT | 仕訳帳の取り込みで作った年度・決算書の行・科目・補助科目・取引先・部門の id（JSON）。取り消すときに、ほかで使っていないものを消す |

#### 2.10.2 `raw_transactions`
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| batch_id | INTEGER FK→import_batches | |
| txn_date | TEXT | |
| amount | INTEGER | いつも 0 以上。増えたか減ったかは `direction` で表す（返品や取り消しは、反対の向きの行になる） |
| direction | TEXT | in(入金)/out(出金) |
| balance | INTEGER | CSV の残高（銀行のみ。突合に使う） |
| description | TEXT | 正規化後摘要 |
| raw_payload | TEXT | 元CSV行(JSON)。監査用 |
| proposal_json | TEXT | 後付け分類（acquisition classify）の根拠（proposedAccount/reason/confidence/policyRef の JSON）。raw_payload は取込時の原本で UI CSV の配列 payload には相乗りできないため独立列に持つ（由来表示は 新列 → payload → entry.source の順で解決） |
| dedup_hash | TEXT | 重複検出キー |
| account_ref | TEXT | 口座/カード識別子（import_batches と同値を非正規化）。UNIQUE(account_ref, dedup_hash) |
| settlement_raw_id | INTEGER | 口座間の振替でまとめた、相手の明細（互いに指す） |
| suggested_account_id | INTEGER FK→accounts | 推測科目。UIトラック=ルール/履歴、スキルトラック=AI仕訳候補（[csv-format §4.2] `proposed_account` を検証） |
| suggested_sub_account_id | INTEGER FK→sub_accounts | 任意 |
| suggested_tax_category_id | INTEGER FK→tax_categories | 任意 |
| status | TEXT | pending / journalized / ignored |
| journal_entry_id | INTEGER FK→journal_entries | 確定後リンク |

> 取込と同時に draft の仕訳を作る（[案B]）。`suggested_*` は、その仕訳を作ったときの候補の記録。
> **スキルトラック（EC）**: `suggested_*` は外部スキルのAI仕訳候補（[csv-format §4.2] `proposed_account`/`treatment`）由来。本体は `account_id` へ検証し未知/曖昧は未確定勘定＋flag。提案があれば本体の推測は使わない（[acquisition-skill-spec §7.1]）。借方＝AI科目、貸方＝未払金（[csv-format §4.3]）。
> **会計期間ゲート**: 本テーブルには**開いている会計期間（`fiscal_years.status='open'`）の取引のみ**を登録する。翌期分は登録しない（保留テーブルは設けない）。年度繰越で翌期が open になってから取り込む（[csv-format C-8] / [acquisition-skill-spec §5]）。`txn_date` で判定。
> **仕訳化にも同じゲートが効く**: 取込時だけでなく、**draft 仕訳を作る時点でも** `txn_date` が open 年度の範囲内であることを要求する（`journal/fiscalPeriod`）。本テーブルは物理削除も年度移動もしないため、繰越を跨ぐと過年度の `pending`/`ignored` 行が残る。これを仕訳化すると `fiscal_year_id` は当期・`entry_date` は過年度という食い違った仕訳ができ、試算表には載るが推移表からは落ちる。単発（復帰）は拒否、バッチは件数を返してスキップする。
> **年スコープ**: `fiscal_year_id` 列は持たない。一覧（`GET /api/raw-transactions`）は既定で open 年度の `[start_date, end_date]` に閉じ、`?years=all` で解除する。スコープ外の件数は `outOfYearTotal` で返す（黙って隠さない）。**行は残す。一覧から外すだけ**（`raw_payload` の原文・`journal_entry_id` の逆引き・`settlement_raw_id` の名寄せリンクは証跡として要る）。

#### 2.10.3 `import_formats`（読み方を組み込んでいない銀行・カードの CSV の読み方）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | 種類としては `format:{id}` と書く |
| name | TEXT | 銀行・カードの名前 |
| layout | TEXT(JSON) | 見出しの文字と、列ごとの役割（日付・入金・出金・金額・残高・摘要）。列番号では持たない（[csv-format.md] §8） |
| created_at / updated_at | TEXT | |

---

### 2.11 固定資産

#### 2.11.1 `fixed_assets`
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| management_no | TEXT | 管理番号 |
| name | TEXT | 資産の名前 |
| reflect_name_to_description | INTEGER | 仕訳摘要に反映 0/1 |
| account_id | INTEGER FK→accounts | 計上科目（車両運搬具・ソフトウェア・開業費・長期前払費用など） |
| acquisition_cost | INTEGER | 取得価額 |
| quantity_or_area | REAL | 数量または面積（既定1） |
| acquired_date | TEXT | 取得日 |
| business_start_date | TEXT | **事業供用開始日**（取得日と別。償却開始判定） |
| depreciation_method | TEXT | straight_line(定額)/declining_balance(定率)/old_straight_line(旧定額)/lump_sum(一括償却)/minor_special(少額特例)/voluntary(任意償却)/equal(均等償却)。以前に登録した old_declining_balance(旧定率) は残るが計算しない |
| useful_life | INTEGER | 耐用年数 |
| depreciation_rate | REAL | 償却率（耐用年数表より） |
| business_use_ratio | REAL | 事業利用比率 0.01–100% |
| real_estate_ratio | REAL | 事業利用のうち不動産割合 0–100% |
| opening_year / opening_book_value | INTEGER | その年のはじめ（使い始めた年なら使い始めた日）の未償却残高。前から償却している物・家で使っていた物に入れる |
| first_used_month / legal_life | TEXT / INTEGER | 中古で買った物の、最初に使われた年月と、新品としての耐用年数 |
| chosen_amounts | TEXT(JSON) | 任意償却で決めた、年ごとの額（`{"2026": 100000}`） |
| purchase_entry_id | INTEGER FK→journal_entries | 購入の仕訳（または受け入れの仕訳） |
| special_depreciation_amount | INTEGER | 特別償却額（未使用） |
| retired_date | TEXT | 除却・売却した日 |
| sale_price | INTEGER | 売った代金（事業の割合を掛ける前） |
| include_in_blue_return | INTEGER | 青色申告決算書への計上 0/1 |
| note | TEXT | 摘要 |
| status | TEXT | active / retired（除却）/ sold（売却） |
| created_at / updated_at | TEXT | |

> 少額特例・一括償却は独立フラグでなく `depreciation_method` の選択肢として表現（v1の `special_treatment` を統合）。

#### 2.11.2 `depreciation_entries`（年度別）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| fixed_asset_id | INTEGER FK→fixed_assets | |
| fiscal_year_id | INTEGER FK→fiscal_years | |
| opening_book_value | INTEGER | 今期償却前残高 |
| depreciation_amount | INTEGER | 今期償却(予定)額 |
| business_amount | INTEGER | 経費算入額（事業利用比率適用後） |
| closing_book_value | INTEGER | 今期償却後残高 |
| business_use_ratio | REAL | 償却したときの事業割合（%）。台帳の割合をあとで変えても、入れた年の値は変わらない |
| journal_entry_id | INTEGER FK→journal_entries | 期末に生成した償却仕訳 |

> 記帳方法（直接/間接）で貸方科目（資産直接 or 減価償却累計額）を切替。一覧の各列に対応。

---

### 2.12 家事按分 `proration_settings`
> **位置づけ**: 按分は申告項目ではなく**仕訳生成設定**。期末に `事業主貸 / 経費科目` の按分仕訳（source='proration'）を生成し、通常の経費減として損益に反映。決算書への専用マッピングは不要。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| fiscal_year_id | INTEGER FK→fiscal_years | 年度ごとに比率可変 |
| account_id | INTEGER FK→accounts | 対象科目（水道光熱費/車両費 等） |
| sub_account_id | INTEGER FK→sub_accounts | NULL=その科目の全補助科目（画面の「全て」） |
| business_ratio | REAL | 事業利用比率%（50.0等） |
| method | TEXT | year_end(期末一括)/each(都度) |
| note | TEXT | 按分根拠 |

> 一覧の「経費対象/対象外の金額」は仕訳登録済経費×比率からの算出値。

#### 2.12.1 支払先だけの割合 `proration_payees`
科目の割合と違う割合にする支払先（仕事だけに使うものは 100%）。見分け方と計算は accounting-spec §7.1。

| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| setting_id | INTEGER FK→proration_settings | 設定を消すと一緒に消える |
| counterparty_id | INTEGER FK→counterparties | 取引先で見分けるとき。`description` とどちらか1つ |
| description | TEXT | 取引先が無い支払いを摘要で見分けるときの名前（月や番号を除いたもの） |
| business_ratio | REAL | この支払先の事業利用比率% |

---

### 2.13 請求書系

> - 合計（小計・消費税・源泉・総額）は保存のたびにサーバが計算する。税率ごとに1回だけ端数処理する。
> - **発行**すると売掛金の仕訳を作る（税込経理: 借)売掛金[総額]/貸)売上高[税率別・税区分]。源泉あり: 借)売掛金[総額−源泉]・借)事業主貸(源泉所得税)[源泉]）。
>   `journal_entries.source='invoice'`・確定済みで、`journal_entry_id` が指す。取り消すと仕訳を消して下書きに戻す。
> - **入金**の仕訳は `payment_entry_id` が指す。取り込んだ明細から充てたときも、請求書から記録したときも同じ形になる。
>   まとめて振り込まれた分は、複数の請求書が同じ仕訳を指す。最初の借方の行が入金で、ほかの借方は振込手数料。
> - 売掛金は**取引先別の補助科目**で持つ（`sub_accounts.counterparty_id`）。無ければ発行のときに作る。取引先を指定していない請求書は補助科目なしで立てる。
> - 発行した紙面は `attachments`（`target_type='document'`）に残し、控えはそこから出す。
> - **売上の計上時期・源泉・消費税の区分は税理士の確認の対象**。

#### 2.13.1 `documents`（見積/納品/請求/領収）
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| doc_type | TEXT | quote / delivery / invoice / receipt |
| doc_no | TEXT | 帳票番号（請求書番号等） |
| counterparty_id | INTEGER FK→counterparties | |
| honorific | TEXT | 敬称（御中等） |
| subject | TEXT | 件名 |
| issue_date | TEXT | 請求日/発行日 |
| due_date | TEXT | 支払期限 |
| revenue_recognition_date | TEXT | **売上計上日**（請求日と別。売上仕訳の日付） |
| payment_info | TEXT | 振込先 |
| remarks | TEXT | 備考 |
| memo | TEXT | 管理用メモ |
| subtotal | INTEGER | 税抜小計 |
| tax_total | INTEGER | 消費税合計 |
| withholding_total | INTEGER | 源泉徴収税額合計 |
| total | INTEGER | 合計 |
| status | TEXT | draft（下書き）/ issued（発行済み）/ collected（入金済み）/ void（削除。復帰できる） |
| converted_from_id | INTEGER | もとになった書類（見積→請求、請求→領収など） |
| journal_entry_id | INTEGER FK→journal_entries | 売上の仕訳 |
| payment_entry_id | INTEGER FK→journal_entries | 入金の仕訳 |
| created_at / updated_at | TEXT | |

#### 2.13.2 `document_lines`
| 列 | 型 | 説明 |
|---|---|---|
| id | INTEGER PK | |
| document_id | INTEGER FK→documents | |
| line_no | INTEGER | |
| item_id | INTEGER FK→items | 任意（直接入力可） |
| description | TEXT | 品目 |
| delivery_date | TEXT | 納品日 |
| unit_price | INTEGER | 単価 |
| quantity | REAL | 数量 |
| unit | TEXT | 単位（時間・式・個など） |
| amount | INTEGER | 金額（税抜）。値引きはマイナス |
| tax_rate | INTEGER | 税率%（10/8/1、0=輸出免税、NULL=対象外） |
| withholding | INTEGER | 源泉徴収 0/1 |
| delivery_doc_no | TEXT | 納品書番号 |

---

## 3. ER図（data plane 主要部）

```mermaid
erDiagram
    fiscal_years ||--o{ journal_entries : has
    fiscal_years ||--o{ opening_balances : has
    fiscal_years ||--o{ depreciation_entries : has
    fiscal_years ||--o{ proration_settings : has
    fiscal_years ||--o| tax_return_inputs : has
    fiscal_years ||--o| consumption_tax_inputs : has
    fiscal_years ||--o{ filing_records : has

    account_categories ||--o{ statement_items : groups
    statement_items ||--o{ accounts : rolls_up
    accounts ||--o{ sub_accounts : has
    tax_categories ||--o{ accounts : default_for
    tax_categories ||--o{ journal_lines : classifies

    journal_entries ||--o{ journal_lines : contains
    journal_entries ||--o{ entry_tags : tagged
    tags ||--o{ entry_tags : in
    journal_entries ||--o{ attachments : evidences
    accounts ||--o{ journal_lines : posted_to
    sub_accounts ||--o{ journal_lines : posted_to
    departments ||--o{ journal_lines : segments
    counterparties ||--o{ journal_lines : party_of

    accounts ||--o{ opening_balances : balance_of
    counterparties ||--o{ sub_accounts : maps_to
    counterparties ||--o{ documents : billed_to

    auto_journal_rules ||--o{ raw_transactions : suggests
    mapping_history ||--o{ raw_transactions : suggests
    import_batches ||--o{ raw_transactions : contains
    raw_transactions ||--o| journal_entries : journalized_as

    fixed_assets ||--o{ depreciation_entries : depreciates
    accounts ||--o{ fixed_assets : recorded_in

    documents ||--o{ document_lines : contains
    items ||--o{ document_lines : selected_in
    documents ||--o| journal_entries : posts
```

---

## 4. 主要な設計判断（メモ）

| # | 判断 | 理由 |
|---|---|---|
| M-1 | 決算書科目と勘定科目を別テーブル | 1決算書科目に複数勘定科目（棚卸資産/福利厚生費） |
| M-2 | 仕訳をヘッダ+明細（複合仕訳対応） | 源泉徴収・税抜経理・按分など1:1で表せない取引 |
| M-3 | 税区分をマスタ+構造化列 | 簡易課税の事業区分・税率・返還/貸倒を計算で扱う |
| M-4 | raw_transactions に原データ＋dedup_hash | 取込の冪等性・電子帳簿保存・監査 |
| M-5 | 取引先・部門・インボイスを明細レベルに | 仕訳帳/総勘定元帳CSVが明細単位で持つため |
| M-6 | account_categories に section | 決算書のセクション（流動資産等）グルーピング |
| M-7 | 自動仕訳は自分のルールと履歴を先に見る | データは手元にしか無く、根拠を文で示せる推測だけを出すため |
| M-8 | 家事按分は仕訳生成設定（申告項目でない） | 按分結果は事業主貸/経費の仕訳として損益に反映 |
| M-9 | 少額特例/一括償却は償却方法に統合 | 1つの資産に当てはまるしかたは1つで、組み合わせが起きないため |
| M-10 | 証憑 `attachments` を polymorphic | 仕訳・請求書の双方に添付（電子帳簿保存） |

---

## 5. 帳票・CSVマッピング（参照）

### 5.1 決算書(貸借対照表)の構造
- 資産の部 = section ∈ {流動資産, 固定資産, 繰延資産}、負債の部 = {流動負債, 固定負債}、資本の部 = {資本}
- 各 section 配下に decision書科目を集計、section合計・部合計を算出
- **控除前所得金額**（資本の部）= 損益計算書の当期所得を連結する算出行
- → `account_categories.section` + `statement_items.statement_line_code` で表現。詳細は別途「帳票マッピング仕様」

### 5.2 仕訳帳の CSV（書き出し）
1行に1明細。同じ「仕訳No」の行をまとめると1つの仕訳になる。ほかの帳簿の「仕訳帳の取り込み」（[csv-format.md] §9）でそのまま読める。
```
仕訳No, 日付, 摘要, 借/貸, 勘定科目, 補助科目, 取引先, 部門, 税区分, 借方, 貸方, 税額, 登録日時, 更新日時
```

### 5.3 総勘定元帳・補助元帳の CSV（書き出し）
科目ごとに、繰越 → 明細 → 期末残高の順。相手科目と残高は `journal_lines` から求める（どこにも保存しない）。
```
日付, 仕訳No, 摘要, 補助科目, 相手科目, 取引先, 税区分, 借方, 貸方, 残高
```

---

## 6. 未確定・次文書で詰める点

- [x] **会計仕様書**: tax_categories 全コード定義、みなし仕入率、端数処理、normal_balance 決定規則 → [accounting-spec.md](./accounting-spec.md)
- [x] **帳票マッピング仕様（PDF層）**: statement_line_code → 決算書/確定申告書/消費税申告書(簡易)の各欄 → [form-mapping.md](./form-mapping.md)
- [x] **減価償却計算仕様**: 償却率・月割・備忘1円・少額特例/一括償却・除却 → [depreciation-spec.md](./depreciation-spec.md)
- [x] **CSVフォーマット定義書**: 各 source_type の取込列 → raw_transactions → [csv-format.md](./csv-format.md)
- [x] 標準シードデータ（勘定科目・税区分は server のシード、耐用年数の候補は web `lib/assets.ts`）
- [ ] SQLite暗号化（SQLCipher等）の採否
- [x] [案B]の実装詳細: 取込と同時に draft の仕訳を作る（§2.10.2）
- [x] **取込元をまたぐ決済リンク**: 口座間の振替は `raw_transactions.settlement_raw_id`。EC・カードは、チャネル別の未払金の補助科目を経由して消し込む（[csv-format §3.1](./csv-format.md)）
