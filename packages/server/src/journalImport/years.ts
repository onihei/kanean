import { filingDeadline } from '@kanean/core'
import type { JournalImportPlan, JournalImportYear } from '@kanean/shared'
import { asc } from 'drizzle-orm'
import { hasFirstOpening } from '../closing/openingBalances.js'
import { appendFiscalYear } from '../closing/rollover.js'
import { fiscalYears } from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { createInitialFiscalYear } from '../fiscalYear/setup.js'
import { nextYearProfile } from '../taxreturn/profile.js'

/**
 * 仕訳帳を取り込む年度（csv-format §9.4）。
 *
 * 会計年度は途切れずに続くので、足せるのは、いまある年度に続く年か、すぐ前の年だけ。
 * 前の年を足すと、いちばん古い年度の開始残高は「前の年の期末」から決まる値に変わる。人が入れた開始残高が
 * あるときは、それを黙って変えないように断る。
 */

const OLDEST = 2000

export interface BookYears {
  years: { year: number; status: string }[]
  /** いちばん古い年度に、開始残高が入っている。 */
  hasOpening: boolean
}

export function bookYears(db: DataDb): BookYears {
  const rows = db.select().from(fiscalYears).orderBy(asc(fiscalYears.startDate)).all()
  return {
    years: rows.map((y) => ({ year: Number(y.startDate.slice(0, 4)), status: y.status })),
    hasOpening: hasFirstOpening(db),
  }
}

/**
 * ファイルにある年を、取り込めるものと取り込めないものに分ける。counts は年 → 仕訳の数。
 * 新しく作る年度のうち、申告の期限を過ぎた年は、前の会計ソフトで申告ずみとみなす（人が選び直せる）。
 */
export function planYears(
  counts: ReadonlyMap<number, number>,
  { years, hasOpening }: BookYears,
  today: string,
  { years: chosen, filed }: Pick<JournalImportPlan, 'years' | 'filed'> = {},
): JournalImportYear[] {
  const thisYear = Number(today.slice(0, 4))
  const inFile = [...counts.keys()].sort((a, b) => a - b)
  // まだ年度の無い帳簿は、仕訳がいちばん多い年から始める。日付の打ち間違いで、離れた年の帳簿ができないようにする。
  // 選び直しているときは、選んだ年から始める。1つも選んでいなければ、どの年からでも始められる。
  const eligible = inFile.filter((y) => y >= OLDEST && y <= thisYear)
  const wanted =
    years.length === 0 && chosen ? eligible.filter((y) => chosen.includes(y)) : eligible
  const anyYear = years.length === 0 && wanted.length === 0
  const busiest = wanted.sort((a, b) => counts.get(b)! - counts.get(a)!)[0]
  const book =
    years.length > 0 ? years : busiest === undefined ? [] : [{ year: busiest, status: 'new' }]
  const known = new Map(book.map((y) => [y.year, y.status]))
  const [first, last] = [book[0], book.at(-1)]
  const linked = (from: number, to: number) =>
    inFile.filter((y) => y >= from && y <= to).length === to - from + 1

  const stateOf = (year: number): JournalImportYear['state'] => {
    const status = known.get(year)
    if (status !== undefined) return status as 'open' | 'closed' | 'new'
    if (anyYear && eligible.includes(year)) return 'new'
    if (year > thisYear || !first || !last) return 'future'
    if (year > last.year) return linked(last.year + 1, year) ? 'new' : 'gap'
    if (year < OLDEST) return 'gap'
    if (first.status === 'closed') return 'before'
    if (hasOpening) return 'opening'
    return linked(year, first.year - 1) ? 'new' : 'gap'
  }
  return inFile.map((year) => {
    const state = stateOf(year)
    const usable = state === 'open' || state === 'new'
    return {
      year,
      count: counts.get(year)!,
      state,
      chosen: usable && (chosen?.includes(year) ?? true),
      filed:
        usable && year < thisYear
          ? (filed?.includes(year) ??
            (state === 'new' && today > filingDeadline(year, 'income_tax')))
          : null,
    }
  })
}

/** 取り込む年度を帳簿に足し、足した年度の id を返す。もうある年度はそのままにする。 */
export function addYears(db: DataDb, years: readonly number[]): number[] {
  const rows = () => db.select().from(fiscalYears).orderBy(asc(fiscalYears.startDate)).all()
  const added: number[] = []
  if (rows().length === 0) added.push(createInitialFiscalYear(db, Math.min(...years)).id)
  const [first] = rows()
  for (let year = Number(first.startDate.slice(0, 4)) - 1; year >= Math.min(...years); year--) {
    const { id } = db
      .insert(fiscalYears)
      .values({
        ...nextYearProfile(first),
        startDate: `${year}-01-01`,
        endDate: `${year}-12-31`,
        status: 'open',
        createdAt: new Date().toISOString(),
      })
      .returning({ id: fiscalYears.id })
      .get()
    added.push(id)
  }
  for (
    let last = rows().at(-1)!;
    Number(last.startDate.slice(0, 4)) < Math.max(...years);
    added.push(last.id)
  )
    last = appendFiscalYear(db, last)
  return added
}
