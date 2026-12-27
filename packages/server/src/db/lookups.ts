import { asc, eq } from 'drizzle-orm'
import { taxYearOf } from '@kanean/core'
import type { DataDb, DataTx } from './router.js'
import { accounts, fiscalYears, taxCategories } from './data/schema.js'
import {
  isInFiscalPeriod,
  namedDate,
  OutOfFiscalPeriodError,
  type FiscalPeriod,
} from '../journal/fiscalPeriod.js'

/**
 * 名前→id・open 年度の共有ルックアップ（B9=#121）。
 * 同じ select が10ファイル超にコピーされ、throw 版/null 版の2系統とエラー文言が
 * 不統一だった。**挙動の判断（0 フォールバック・PreconditionError 化・文言差）は
 * 呼び出し側に残し**、ここは選択句だけを一本化する。
 */

/** 勘定科目名 → id。見つからなければ null（「補助科目なし→0」等の解釈は呼び出し側の責務）。 */
export function findAccountIdByName(db: DataDb | DataTx, name: string): number | null {
  return (
    db.select({ id: accounts.id }).from(accounts).where(eq(accounts.name, name)).all()[0]?.id ??
    null
  )
}

/** 勘定科目名 → id。見つからなければ throw（シード済みの前提科目が消えている＝データ異常）。 */
export function requireAccountIdByName(db: DataDb | DataTx, name: string): number {
  const id = findAccountIdByName(db, name)
  if (id == null) throw new Error(`勘定科目 "${name}" が見つかりません`)
  return id
}

/** 税区分コード → id。 */
export function requireTaxCategoryId(db: DataDb | DataTx, code: string): number {
  const row = db
    .select({ id: taxCategories.id })
    .from(taxCategories)
    .where(eq(taxCategories.code, code))
    .all()[0]
  if (!row) throw new Error(`税区分 "${code}" が見つかりません`)
  return row.id
}

export type FiscalYearRow = typeof fiscalYears.$inferSelect

/**
 * 開いている会計年度（古い順）。ふだんは1本で、前年度を締める前に翌年度を始めた時期だけ2本以上になる。
 * 締めるのも取り消すのも古い順・新しい順に限るので、開いている年度は必ず連続する。
 */
export function openFiscalYears(db: DataDb | DataTx): FiscalYearRow[] {
  return db
    .select()
    .from(fiscalYears)
    .where(eq(fiscalYears.status, 'open'))
    .orderBy(asc(fiscalYears.startDate))
    .all()
}

/**
 * 年度を選んでいないときに対象とする年度。開いている年度のうち、もう始まっている一番新しいもの
 * （年明けに翌年度を始めたら、そちらが既定になる）。開いている年度が無ければ undefined。
 */
export function getOpenFiscalYear(
  db: DataDb | DataTx,
  today = localToday(),
): FiscalYearRow | undefined {
  const open = openFiscalYears(db)
  return open.filter((y) => y.startDate <= today).at(-1) ?? open[0]
}

/**
 * 開いている会計年度。無ければ throw。
 * 取込系（bank/ecImport）は 409 になる PreconditionError を投げる必要があるため、
 * ここではなく get 版＋呼び出し側 throw を使う（素の Error にすると 409→500 に退行する）。
 */
export function requireOpenFiscalYear(db: DataDb | DataTx): FiscalYearRow {
  const open = getOpenFiscalYear(db)
  if (!open) throw new Error(NO_OPEN_YEAR)
  return open
}

/** id の会計年度。無ければ throw。 */
export function requireFiscalYear(db: DataDb | DataTx, id: number): FiscalYearRow {
  const row = db.select().from(fiscalYears).where(eq(fiscalYears.id, id)).all()[0]
  if (!row) throw new Error(`会計年度 ${id} が見つかりません`)
  return row
}

/** 会計年度が開いているか（中の仕訳を変えてよいか）を確かめる。 */
export function requireOpenYearId(db: DataDb | DataTx, id: number): FiscalYearRow {
  const year = requireFiscalYear(db, id)
  if (year.status !== 'open') throw new Error(closedYearMessage(year.startDate))
  return year
}

/** 開いている年度をまとめた期間（取込の会計期間ゲート）。開いている年度が無ければ undefined。 */
export function openFiscalPeriod(db: DataDb | DataTx): FiscalPeriod | undefined {
  const open = openFiscalYears(db)
  if (open.length === 0) return undefined
  return { startDate: open[0].startDate, endDate: open[open.length - 1].endDate }
}

/**
 * 日付が入る、開いている会計年度。起票先の年度は、画面で選んでいる年度ではなく取引日で決める。
 * どの年度にも入らなければ、その理由を書いた会計期間ゲートの例外になる。
 */
export function requireOpenYearOn(
  db: DataDb | DataTx,
  date: string,
  label?: string,
): FiscalYearRow {
  const open = openFiscalYears(db)
  if (open.length === 0) throw new Error(NO_OPEN_YEAR)
  const hit = open.find((y) => isInFiscalPeriod(y, date))
  if (hit) return hit
  const named = namedDate(date, label)
  const year = date.slice(0, 4)
  if (date > open.at(-1)!.endDate)
    throw new OutOfFiscalPeriodError(`${named}は、まだ始めていない${year}年度の日付です`)
  const closed = db
    .select()
    .from(fiscalYears)
    .all()
    .some((y) => isInFiscalPeriod(y, date))
  throw new OutOfFiscalPeriodError(
    closed
      ? `${named}は、締めた${year}年度の日付です（使うには、決算整理で締めを取り消してください）`
      : `${named}の年度は、この帳簿にありません`,
  )
}

const NO_OPEN_YEAR = '開いている会計年度がありません'

/** 締めた年度を変えようとしたときの案内。 */
export function closedYearMessage(startDate: string): string {
  return `${startDate.slice(0, 4)}年度は締めているため変更できません（変更するには、決算整理で締めを取り消してください）`
}

/** 端末の今日（YYYY-MM-DD）。 */
export function localToday(now = new Date()): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

/** 会計年度の年分（西暦）。年分で変わる税制の数値を引くために使う。 */
export function taxYearOfFiscalYear(db: DataDb | DataTx, fiscalYearId: number): number {
  const fy = requireFiscalYear(db, fiscalYearId)
  return taxYearOf(fy.startDate)
}
