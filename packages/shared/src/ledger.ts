/**
 * 複式簿記の基本語彙（accounting-spec §1）。core の計算と API の DTO（server/web）が共有する。
 * 実装（貸借検証・残高計算）は @kanean/core にある。
 */

/** 借方（debit）/ 貸方（credit）。 */
export type Side = 'debit' | 'credit'

/**
 * 帳票の区分（並べる順）。事業主貸は元入金から差し引く科目だが、青色申告決算書と同じく資産の部に独立して置く。
 * 「その他」は繰戻額等（貸倒引当金戻入）で、所得に加算する。
 */
export const STATEMENT_SECTIONS = [
  '流動資産',
  '固定資産',
  '繰延資産',
  '事業主貸',
  '流動負債',
  '固定負債',
  '資本',
  '売上',
  '売上原価',
  '経費',
  'その他',
] as const
