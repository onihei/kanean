import type { BsFormRow, BlueBalanceSheet } from '@kanean/shared'
export type { BsFormRow, BlueBalanceSheet }
import { eq } from 'drizzle-orm'
import { yen } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { openingBalances } from '../db/data/schema.js'
import { taxYearOfFiscalYear } from '../db/lookups.js'
import { accountAggregates, profitAndLoss } from './reports.js'

/**
 * 貸借対照表（青色決算書4ページ目）の様式行マッピング。各勘定を、その「決算書の科目」の行へ寄せ、
 * 期首（opening_balances）と期末（accountAggregates の残高）を両方持つ。固定行に無い科目は
 * 各部の空欄行へ順に割当て（科目名も持たせる）。評価勘定（減価償却累計額・貸倒引当金）は
 * normal_balance に従って符号反転し、資産/負債合計が貸借一致するようにする。
 *
 * 不変条件: assetTotal.closing == liabTotal.closing（balanceSheet().balanced と一致）。
 */

const ASSET_SECTIONS = ['流動資産', '固定資産', '繰延資産', '事業主貸']

// 様式の行番号（1..24）。令和5年分以降用の印字順を基準にし、令和8年分以降用（22行）でも同じ番号を使う。
// 令和8年分以降用は空欄行が資産・負債とも2行少ないため、20〜23 のうち空欄行だった番号を使わない。
const ASSET_FIXED_ROW: Record<string, number> = {
  現金: 1,
  当座預金: 2,
  定期預金: 3,
  その他の預金: 4,
  普通預金: 4,
  受取手形: 5,
  売掛金: 6,
  有価証券: 7,
  棚卸資産: 8,
  前払金: 9,
  貸付金: 10,
  建物: 11,
  建物附属設備: 12,
  機械装置: 13,
  車両運搬具: 14,
  工具器具備品: 15,
  土地: 16,
  事業主貸: 24,
}

const LIAB_FIXED_ROW: Record<string, number> = {
  支払手形: 1,
  買掛金: 2,
  借入金: 3,
  未払金: 4,
  前受金: 5,
  預り金: 6,
  貸倒引当金: 14,
  事業主借: 22,
  元入金: 23,
}
const INCOME_ROW = 24 // 青色申告特別控除前の所得金額

/** 様式の空欄行（資産・負債）。 */
function blankRows(year: number): { assets: number[]; liabilities: number[] } {
  const assets = [17, 18, 19, 20, 21]
  const liabilities = [7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19]
  return year >= 2026
    ? { assets, liabilities }
    : { assets: [...assets, 22, 23], liabilities: [...liabilities, 20, 21] }
}

/** 固定行に無い勘定を空欄行へ置く。行が足りなければ、最後の行に残りを合算して「その他」とする。 */
function placeExtras(rows: Map<number, BsFormRow>, extras: BsFormRow[], blanks: number[]): void {
  const fits = extras.length <= blanks.length
  const alone = fits ? extras.length : blanks.length - 1
  extras.slice(0, alone).forEach((e, i) => rows.set(blanks[i], { ...e, row: blanks[i] }))
  if (fits) return
  const rest = extras.slice(alone)
  const row = blanks[blanks.length - 1]
  rows.set(row, {
    row,
    label: 'その他',
    opening: yen(rest.reduce((t, e) => t + e.opening, 0)),
    closing: yen(rest.reduce((t, e) => t + e.closing, 0)),
  })
}

export function buildBlueBalanceSheet(db: DataDb, fiscalYearId: number): BlueBalanceSheet {
  const closing = accountAggregates(db, fiscalYearId)
  const netIncome = profitAndLoss(db, fiscalYearId).netIncome

  // 期首残高（normal 方向）を accountId ごとに集計。
  const ob = new Map<number, { d: number; c: number }>()
  for (const r of db
    .select()
    .from(openingBalances)
    .where(eq(openingBalances.fiscalYearId, fiscalYearId))
    .all()) {
    const a = ob.get(r.accountId) ?? { d: 0, c: 0 }
    if (r.side === 'debit') a.d += r.amount
    else a.c += r.amount
    ob.set(r.accountId, a)
  }
  const openingOf = (accountId: number, normal: string): number => {
    const a = ob.get(accountId)
    if (!a) return 0
    return normal === 'debit' ? a.d - a.c : a.c - a.d
  }

  const assetRows = new Map<number, BsFormRow>()
  const liabRows = new Map<number, BsFormRow>()
  const blanks = blankRows(taxYearOfFiscalYear(db, fiscalYearId))

  /** 固定行に無い科目。空欄行へ順に入れ、入りきらなければ、合算した最後の行を「その他」にする。 */
  const assetExtras = new Map<string, BsFormRow>()
  const liabExtras = new Map<string, BsFormRow>()
  const add = <K>(
    rows: Map<K, BsFormRow>,
    key: K,
    row: Pick<BsFormRow, 'row' | 'label'>,
    opening: number,
    closing: number,
  ): void => {
    const cur = rows.get(key)
    rows.set(key, {
      ...row,
      opening: yen((cur?.opening ?? 0) + opening),
      closing: yen((cur?.closing ?? 0) + closing),
    })
  }

  for (const r of closing) {
    if (r.reportType !== 'BS') continue
    const opening = openingOf(r.accountId, r.normalBalance)
    const closingBal = r.balance
    if (opening === 0 && closingBal === 0) continue

    // 資産の部は借方が正、負債・資本の部は貸方が正（控除する評価勘定は負の額で入る）。
    const asset = ASSET_SECTIONS.includes(r.section)
    const sign = (r.normalBalance === 'debit') === asset ? 1 : -1
    const fixed = (asset ? ASSET_FIXED_ROW : LIAB_FIXED_ROW)[r.itemName]
    if (fixed)
      add(asset ? assetRows : liabRows, fixed, { row: fixed }, sign * opening, sign * closingBal)
    else
      add(
        asset ? assetExtras : liabExtras,
        r.itemName,
        { row: 0, label: r.itemName },
        sign * opening,
        sign * closingBal,
      )
  }
  placeExtras(assetRows, [...assetExtras.values()], blanks.assets)
  placeExtras(liabRows, [...liabExtras.values()], blanks.liabilities)

  // 青色申告特別控除前の所得金額（期末のみ）。
  add(liabRows, INCOME_ROW, { row: INCOME_ROW }, 0, netIncome)

  const assets = [...assetRows.values()].sort((a, b) => a.row - b.row)
  const liabilities = [...liabRows.values()].sort((a, b) => a.row - b.row)
  const assetTotal = {
    opening: yen(assets.reduce((s, r) => s + r.opening, 0)),
    closing: yen(assets.reduce((s, r) => s + r.closing, 0)),
  }
  const liabTotal = {
    opening: yen(liabilities.reduce((s, r) => s + r.opening, 0)),
    closing: yen(liabilities.reduce((s, r) => s + r.closing, 0)),
  }
  return {
    assets,
    liabilities,
    incomeBeforeDeduction: netIncome,
    assetTotal,
    liabTotal,
    balanced: assetTotal.closing === liabTotal.closing,
  }
}
