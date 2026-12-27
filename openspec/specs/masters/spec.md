# masters Specification

## Purpose

会計データの軸となるマスタ（勘定科目・補助科目・税区分・取引先・部門・品目・タグ）、
事業者設定（`business_settings`）、および連携サービスの登録カタログを管理する。
削除は原則として論理削除（`isActive`）とし、参照済みデータの整合を壊さない。
（[docs/data-model.md]・[docs/accounting-spec.md] §1.2/§2・[docs/roadmap.md] Phase 1）

## Requirements

### Requirement: 勘定科目と税区分の参照

システムは有効な勘定科目と税区分を、分類・表示区分つきで参照できる SHALL。

#### Scenario: 勘定科目を一覧する

- **WHEN** `GET /api/accounts` を呼ぶ
- **THEN** 有効な科目を `id`・`name`・`normalBalance`・`category`（分類名）・`reportType`（BS/PL）とともに返す

#### Scenario: 税区分を一覧する

- **WHEN** `GET /api/tax-categories` を呼ぶ
- **THEN** 有効な税区分を `code`・`label`・`taxability`・`direction`・`rate` とともに返す

### Requirement: 補助科目の管理

システムは勘定科目配下の補助科目を管理し、既定税区分・取引先・取込口座参照を保持する SHALL。
親の勘定科目と取込口座の目印は、作ったあとで変えられない（過去の仕訳と明細の結びつきを壊さないため）。

#### Scenario: 補助科目を作成・更新する

- **WHEN** `POST /api/sub-accounts` に `accountId`・`name`（＋ `defaultTaxCategoryId`・`counterpartyId`）を送る
- **THEN** 当該勘定科目配下に補助科目を作成する。作ったあとは `PATCH /api/sub-accounts/:id` で直す
- **AND** 同じ勘定科目に、同じ取引先・同じ名前の補助科目を2つ作らせない（残高が割れるため）

#### Scenario: 補助科目の一部を直す

- **WHEN** `PATCH /api/sub-accounts/:id` に変えたい項目だけを送る
- **THEN** 送った項目だけを更新し、送らなかった項目は残す

#### Scenario: 勘定科目で絞り込む

- **WHEN** `GET /api/sub-accounts?accountId=` を呼ぶ
- **THEN** 当該勘定配下の補助科目のみを返す（`includeInactive=1` で無効も含める）

#### Scenario: 取引先別の補助科目を get-or-create する

- **WHEN** `POST /api/sub-accounts/by-counterparty` に `accountId`・`counterpartyId` を送る
- **THEN** 既存があればその id を返し、無ければ作成して返す（開始残高と請求書起票が同一の補助科目に収束する）

### Requirement: 取引先・部門・品目・タグの管理

システムはこれらのマスタを CRUD で管理し、仕訳明細や書類から参照できる SHALL。

#### Scenario: 取引先を管理する

- **WHEN** `POST /api/counterparties` / `PUT /api/counterparties/:id` を呼ぶ
- **THEN** 名称・カナ・敬称・住所・担当者・支払条件（請求日の何か月後の何日か）・適格請求書登録番号（`invoice_reg_no`）等を保存する

#### Scenario: 登録番号と郵便番号の書き方をそろえる

- **WHEN** 登録番号を全角・ハイフン入り・`T` なしで、または郵便番号を全角・ハイフンなしで送る
- **THEN** 登録番号は `T`＋13桁、郵便番号は `NNN-NNNN` にそろえて保存する
- **AND** 桁数が合わなければ 400 を返し、正しい形を示す

#### Scenario: 同じ名前の取引先を2つ作らせない

- **WHEN** 既にある取引先と同じ名前で登録する、または名前を直す（「㈱」と「株式会社」・全角と半角・空白の違いは、同じ名前とみる）
- **THEN** 400 を返し、すでにある取引先を示す（売掛金の残高と入金の照合が2つに分かれないようにする）

#### Scenario: 2つに分かれた取引先を1つにまとめる

- **WHEN** `POST /api/counterparties/:id/merge` に、まとめる先（`into`）を送る
- **THEN** 仕訳・書類・補助科目・開始残高・支払先ごとの按分を、まとめる先に付け替え、もとの取引先は使わないことにする
- **AND** 金額と科目は変わらないので、締めた年度の仕訳の名前も付け替える
- **AND** まとめる先に無い連絡先・登録番号などは、もとの取引先のものを写す
- **AND** もとの取引先の補助科目が、明細を取り込むカードや口座なら、その登録もまとめる先に引き継ぐ。どちらも取り込む口座・カードなら 400 を返す
- **AND** 元に戻せないので、画面は、付け替わるものを示して確かめてから行う

#### Scenario: 論理削除で無効化する

- **WHEN** `POST /api/{counterparties|sub-accounts|departments|items}/:id/active` に `isActive:false` を送る
- **THEN** 当該マスタを無効化し、既定では一覧から除外する（`includeInactive=1` で表示）

#### Scenario: タグのみ物理削除する

- **WHEN** `DELETE /api/tags/:id` を呼ぶ
- **THEN** タグを物理削除する（タグを付ける・絞り込む画面は持たない。API とデータは残す）

#### Scenario: 名称必須を検証する

- **WHEN** `name` の無いリクエストを送る
- **THEN** 400 を返す

#### Scenario: 同じ名前の部門を2つ作らせない

- **WHEN** 既にある名前（使わないことにした部門を含む）で部門を作る
- **THEN** 400 を返し、使わないことにしたものなら、また使うように戻せることを示す

### Requirement: 事業者設定

システムは事業者の名前と住所・開業した日・端数処理・償却の記帳方法などの事業者設定を単一行として保持し、更新できる SHALL。
申告書と請求書に載る項目（屋号・氏名・住所・電話・職業・税務署・登録番号・振込先）はここだけに持つ。
青色か白色か・消費税の計算方法のように、年分ごとに決まるものはここに持たず、年度が持つ（[[tax-return]]）。

#### Scenario: 設定を取得・更新する

- **WHEN** `GET /api/business-settings` / `PUT /api/business-settings` を呼ぶ
- **THEN** 現在の設定を返し、更新は送った項目だけを変えて、更新後の設定を返す

#### Scenario: 不正な値を拒否する

- **WHEN** 許容外の値（桁の合わない登録番号、実在しない開業日等）を送る
- **THEN** 400 を返し、設定を変更しない

#### Scenario: 書類に載せる角印・ロゴを登録する

- **WHEN** `PUT /api/business-settings/seal` に PNG か JPEG の画像（2MB・縦横2,000ピクセルまで）を送る
- **THEN** 1つだけ保存し（差し替えると前の画像は消す）、これから作る書類の紙面に載せる
- **AND** 帳簿の控えと書き出しに含める。発行ずみの書類の控えは変えない
- **AND** 読み取れない画像や大きすぎる画像は 400 を返し、受け付ける形式と大きさを示す

#### Scenario: 電話番号の書き方をそろえる

- **WHEN** 電話番号をハイフンなし、または全角で送る
- **THEN** 市外局番・市内局番・番号の3つに分けて保存する（申告書に、3つに分けて書く欄があるため）
- **AND** 分けられない番号は 400 を返し、ハイフンで区切って入れるよう示す

### Requirement: 連携サービスの登録

システムはカタログ駆動で連携サービス（EC・銀行・カード）を登録し、対応する補助科目チャネルを自動作成する SHALL。
カタログに無い銀行・カードは、CSV の読み方と一緒に登録できる（[[csv-import]]）。よく使われる銀行・カードは名前で探せる。

#### Scenario: カタログを参照する

- **WHEN** `GET /api/services/catalog` を呼ぶ
- **THEN** 登録可能なサービス（`kind`＝ec/bank/card と親勘定科目を含む）を返す

#### Scenario: サービスを登録する

- **WHEN** `POST /api/services` に `serviceKey`（＋ 口座の名前 `name`）を送る
- **THEN** 親勘定科目（EC/カード＝未払金、銀行＝普通預金）配下に `linked_account_ref` と `import_source_type` を持つ補助科目を作成する
- **AND** 以後 `GET /api/services` と `/skill/linked-services` の巡回対象に現れる

#### Scenario: 同じ銀行の口座をいくつも登録する

- **WHEN** すでに登録したサービスを、もう一度登録する
- **THEN** 別の口座として作り、互いの明細と残高を混ぜない

#### Scenario: 登録済みの口座の様子を返す

- **WHEN** `GET /api/services` を呼ぶ
- **THEN** 口座ごとに、確認待ちの件数と、取り込んだ一番新しい取引の日付を返す（`includeInactive=1` で使わない口座も返す）

#### Scenario: 未知のサービスキーを拒否する

- **WHEN** カタログにも登録済みの読み方にも無い `serviceKey` を送る
- **THEN** 400 を返す

### Requirement: 勘定科目の追加と編集

システムは利用者が勘定科目を足し、読みと既定の税区分を直せるようにする SHALL。標準の科目は帳票と申告の計算が名前で参照するため、
名前と集計先を変えさせない。

#### Scenario: 科目を追加する

- **WHEN** `POST /api/accounts` に名前と、決算書のどの科目に集計するか（`statementItemId`）を送る
- **THEN** 科目を作り、残高の向き（借方・貸方）は同じ集計先の標準の科目に合わせる

#### Scenario: 決算書の空欄の行に載せる

- **WHEN** 集計先を指定せずに科目を追加する
- **THEN** 決算書の経費の空欄の行に、科目名のまま載る科目として作る

#### Scenario: 標準の科目を守る

- **WHEN** 標準の科目の名前または集計先を変えようとする
- **THEN** 400 を返す（読みと既定の税区分は直せる）

#### Scenario: 締めた年度で使った科目の集計先を変えさせない

- **WHEN** 締めた年度の仕訳で使っている科目の、集計先（決算書の科目）を変えようとする
- **THEN** 400 を返し、新しい科目を作るよう示す（もう出した決算書の数字が変わってしまうため）
- **AND** まだ締めた年度で使っていない科目なら変えられ、残高の向きは新しい集計先に合わせる

#### Scenario: 同じ名前の科目を作らせない

- **WHEN** 既にある名前（無効にした科目を含む）で科目を作る
- **THEN** 400 を返し、無効になっているなら有効に戻すよう示す

#### Scenario: 使わない科目を下げる

- **WHEN** `POST /api/accounts/:id/active` に `isActive:false` を送る
- **THEN** 入力の候補から下げる。過去の仕訳と帳票は変わらない

#### Scenario: 読みと使った回数を返す

- **WHEN** `GET /api/accounts` を呼ぶ
- **THEN** 読み（検索用）と、この帳簿の仕訳で使った回数を添えて返す（かなで探せ、よく使う科目を先に出せるように）
