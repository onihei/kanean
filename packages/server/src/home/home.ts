import type {
  HomeAccount,
  HomeFiling,
  HomeReceivable,
  HomeResult,
  HomeSummary,
  HomeTodo,
} from '@kanean/shared'
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm'
import { taxYearOf } from '@kanean/core'
import { addDays, compareCell, yen } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { isFiledElsewhere } from '../closing/checks.js'
import { CLOSING_SOURCES } from '../closing/entries.js'
import { oddBalances } from '../closing/oddBalances.js'
import {
  accountBalanceCheck,
  countUnbookedRows,
  openingState,
  SUSPENSE,
} from '../closing/status.js'
import {
  fiscalYears,
  importBatches,
  journalEntries,
  journalLines,
  openingBalances,
  subAccounts,
} from '../db/data/schema.js'
import {
  localToday,
  openFiscalYears,
  requireFiscalYear,
  type FiscalYearRow,
} from '../db/lookups.js'
import { listOpenInvoices } from '../documents/receivables.js'
import { filingState } from '../filing/deadlines.js'
import { currentTax } from '../filing/records.js'
import { countEntries } from '../journal/confirm.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { listServices } from '../masters/services.js'
import { accountMetaById } from '../reports/base.js'
import { priorFiscalYearId, samePeriodOf } from '../reports/comparative.js'
import { accountAggregates, profitAndLoss } from '../reports/reports.js'

/** 最後の取込からこの日数を過ぎた口座を知らせる。月に1度の取込なら出ない長さにする。 */
const STALE_DAYS = 40

/** 仕訳がこの数になれば、帳簿を付け始めたとみる（試しに入れた数件では、仕訳帳を取り込む案内を消さない）。 */
const STARTED = 10

/** ホームに出す事実をまとめる。fiscalYearId は残高を見る年度。 */
export function buildHome(db: DataDb, fiscalYearId: number, now = new Date()): HomeSummary {
  const today = localToday(now)
  const open = openFiscalYears(db)
  const services = listServices(db)
  return {
    today,
    todo: {
      drafts: countEntries(
        db,
        open.map((y) => y.id),
        'draft',
      ),
      ...bookIssues(db, open),
      staleImports: staleImports(db, services, now),
      filings: dueFilings(db, today),
      handovers: open.filter((y) => isFiledElsewhere(y)).map((y) => taxYearOf(y.startDate)),
      nextYear: nextYear(db, today),
    },
    setup: {
      business: getBusinessSettings(db).configured,
      opening:
        openingState(
          db,
          db.select().from(fiscalYears).orderBy(asc(fiscalYears.startDate)).limit(1).get()!,
        ) !== 'missing',
      service: services.length > 0,
      entries:
        db.select({ id: journalEntries.id }).from(journalEntries).limit(STARTED).all().length ===
        STARTED,
    },
    result: resultOf(db, requireFiscalYear(db, fiscalYearId), today),
    accounts: accountBalances(
      db,
      fiscalYearId,
      services.filter((s) => s.kind === 'card').map((s) => s.subAccountId),
    ),
    receivables: listOpenInvoices(db)
      .map((i): HomeReceivable => ({
        documentId: i.id,
        docNo: i.docNo,
        counterpartyName: i.counterpartyName,
        dueDate: i.dueDate,
        amount: yen(i.receivable),
      }))
      .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')),
  }
}

/**
 * 開いている年度（古い順）の、帳簿の気になるところ。資産と負債の残高は翌年度へ持ち越すので、
 * 前の年度から続いているものは、原因のある始めの年度にだけ出す（同じことを2行にしない）。
 */
function bookIssues(
  db: DataDb,
  open: readonly FiscalYearRow[],
): Pick<HomeTodo, 'unbookedRows' | 'unbalanced' | 'oddBalances' | 'suspense'> {
  const meta = accountMetaById(db)
  const years = open.map((fy) => {
    const year = taxYearOf(fy.startDate)
    const suspense = accountAggregates(db, fy.id).filter(
      (r) => r.accountName === SUSPENSE && r.balance !== 0,
    )
    return {
      unbookedRows: [{ year, count: countUnbookedRows(db, fy.startDate, fy.endDate) }].filter(
        (r) => r.count > 0,
      ),
      unbalanced: accountBalanceCheck(db, fy).unbalanced.map((u) => ({ ...u, year })),
      oddBalances: oddBalances(db, fy.id).map((o) => ({ ...o, year })),
      suspense: suspense.map((r) => ({
        year,
        accountId: r.accountId,
        amount: yen(Math.abs(r.balance)),
      })),
    }
  })
  return {
    unbookedRows: years.flatMap((y) => y.unbookedRows),
    unbalanced: firstOfEach(
      years.flatMap((y) => y.unbalanced),
      (u) => u.label,
    ),
    // 損益の科目は年ごとに0から始まるので、年度が違えば別のこと。
    oddBalances: firstOfEach(
      years.flatMap((y) => y.oddBalances),
      (o) =>
        [o.accountId, o.subAccountId, meta.get(o.accountId)?.reportType === 'PL' && o.year].join(
          '/',
        ),
    ),
    suspense: firstOfEach(
      years.flatMap((y) => y.suspense),
      (s) => String(s.accountId),
    ),
  }
}

/** 同じ key のうち、先に出てきたものだけを残す。 */
function firstOfEach<T>(items: readonly T[], key: (item: T) => string): T[] {
  const first = new Map<string, T>()
  for (const item of items) if (!first.has(key(item))) first.set(key(item), item)
  return [...first.values()]
}

/**
 * 売上・経費・所得と、前の年との比較。
 * 今年の額は損益計算書とそろえる。前の年は同じ日までにするが、期末の日付で入る決算の仕訳（減価償却など）は、
 * 今年の分がもう入っていれば、前の年の分も足す（片方だけに入っていると、増減が決算の仕訳のせいになる）。
 */
function resultOf(db: DataDb, year: FiscalYearRow, today: string): HomeResult {
  const current = profitAndLoss(db, year.id)
  const priorId = priorFiscalYearId(db, year.id)
  const inProgress = today >= year.startDate && today < year.endDate
  const booked = db
    .selectDistinct({ source: journalEntries.source })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.fiscalYearId, year.id),
        inArray(journalEntries.source, [...CLOSING_SOURCES]),
      ),
    )
    .all()
    .map((e) => e.source)
  const prior =
    priorId === null
      ? null
      : profitAndLoss(
          db,
          priorId,
          inProgress
            ? { ...samePeriodOf(db, { to: today }, year.id, priorId), including: booked }
            : undefined,
        )
  return {
    comparedWith: prior === null ? null : inProgress ? 'same_day' : 'year',
    sales: compareCell(current.sales.total, prior?.sales.total ?? 0),
    costOfSales: compareCell(current.costOfSales.total, prior?.costOfSales.total ?? 0),
    expenses: compareCell(current.expenses.total, prior?.expenses.total ?? 0),
    income: compareCell(current.netIncome, prior?.netIncome ?? 0),
  }
}

/** 前に取り込んだことのある銀行・カードで、間が空いているもの。 */
function staleImports(
  db: DataDb,
  services: ReturnType<typeof listServices>,
  now: Date,
): HomeSummary['todo']['staleImports'] {
  const limit = localToday(new Date(now.getFullYear(), now.getMonth(), now.getDate() - STALE_DAYS))
  const last = new Map(
    db
      .select({ ref: importBatches.accountRef, at: max(importBatches.importedAt) })
      .from(importBatches)
      .groupBy(importBatches.accountRef)
      .all()
      .map((b) => [b.ref, b.at]),
  )
  return services.flatMap((s) => {
    const at = last.get(s.accountRef)
    const lastImportedOn = at && localToday(new Date(at))
    return s.kind !== 'ec' && lastImportedOn && lastImportedOn < limit
      ? [{ subAccountId: s.subAccountId, name: s.name, lastImportedOn }]
      : []
  })
}

/** 締めた年度の申告を、期限が過ぎてからも知らせておく日数。 */
const REMIND_DAYS = 30

/**
 * 決算と申告の時期に入った年度のうち、まだ出していない申告か、出した後に税額が変わった申告があるもの。
 * 申告より先に年度を締める人もいるので、締めた年度も、期限が過ぎてしばらくするまでは額と一緒に知らせる。
 */
function dueFilings(db: DataDb, today: string): HomeFiling[] {
  // まだ1件も記帳していない年度は、申告の時期が来ても知らせない。
  const recorded = (y: FiscalYearRow) =>
    db
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(and(eq(journalEntries.fiscalYearId, y.id), eq(journalEntries.status, 'confirmed')))
      .limit(1)
      .all().length > 0
  const pending = ({ incomeTax, consumption }: HomeFiling) =>
    [incomeTax, consumption].some((t) => t && (!t.filed || t.difference))
  return db
    .select()
    .from(fiscalYears)
    .orderBy(asc(fiscalYears.startDate))
    .all()
    .filter((y) => today >= `${y.endDate.slice(0, 4)}-12-01` && recorded(y))
    .map((y) => ({ id: y.id, ...filingState(db, y) }))
    .filter(
      (f) =>
        pending(f) &&
        (!f.closed || today <= addDays(f.consumption?.due ?? f.incomeTax.due, REMIND_DAYS)),
    )
    .map(({ id, ...f }) => {
      if (!f.closed) return f
      const { incomeTax, consumption } = f
      return {
        ...f,
        incomeTax: { ...incomeTax, amount: currentTax(db, id, 'income_tax') },
        consumption: consumption && { ...consumption, amount: currentTax(db, id, 'consumption') },
      }
    })
}

/** 今日がどの年度にも入らなければ、最後の年度の次の年。 */
function nextYear(db: DataDb, today: string): number | null {
  const last = db
    .select({ endDate: max(fiscalYears.endDate) })
    .from(fiscalYears)
    .all()[0].endDate
  return last !== null && today > last ? Number(last.slice(0, 4)) + 1 : null
}

/** 現金・預金とカードの、口座ごとの残高（確定した仕訳と期首残高）。 */
function accountBalances(
  db: DataDb,
  fiscalYearId: number,
  cards: readonly number[],
): HomeAccount[] {
  const meta = accountMetaById(db)
  const kindOf = (accountId: number, subAccountId: number | null): HomeAccount['kind'] | null =>
    meta.get(accountId)?.categoryName === '現金及び預金'
      ? 'cash'
      : subAccountId !== null && cards.includes(subAccountId)
        ? 'card'
        : null
  const amounts = [
    ...db
      .select({
        accountId: openingBalances.accountId,
        subAccountId: openingBalances.subAccountId,
        side: openingBalances.side,
        amount: openingBalances.amount,
      })
      .from(openingBalances)
      .where(eq(openingBalances.fiscalYearId, fiscalYearId))
      .all(),
    ...db
      .select({
        accountId: journalLines.accountId,
        subAccountId: journalLines.subAccountId,
        side: journalLines.side,
        amount: sql<number>`sum(${journalLines.amount})`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(
        and(eq(journalEntries.fiscalYearId, fiscalYearId), eq(journalEntries.status, 'confirmed')),
      )
      .groupBy(journalLines.accountId, journalLines.subAccountId, journalLines.side)
      .all(),
  ]
  const subs = new Map(
    db
      .select()
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s]),
  )
  const balances = new Map<string, HomeAccount>()
  for (const { accountId, subAccountId, side, amount } of amounts) {
    const kind = kindOf(accountId, subAccountId)
    if (!kind) continue
    const key = `${accountId}/${subAccountId ?? ''}`
    const name =
      (subAccountId !== null && subs.get(subAccountId)?.name) || meta.get(accountId)!.accountName
    const account = balances.get(key) ?? { accountId, subAccountId, name, kind, balance: yen(0) }
    const increases = (side === 'debit') === (kind === 'cash')
    balances.set(key, {
      ...account,
      balance: yen(account.balance + (increases ? amount : -amount)),
    })
  }
  // 科目の順、口座の順。口座を分けていない額は、その科目の後ろに置く。
  const subOrder = (a: HomeAccount): number =>
    a.subAccountId === null ? Infinity : (subs.get(a.subAccountId)?.sortOrder ?? 0)
  const accountOrder = (a: HomeAccount): number => meta.get(a.accountId)!.sortOrder
  return [...balances.values()].sort(
    (a, b) =>
      accountOrder(a) - accountOrder(b) ||
      a.accountId - b.accountId ||
      (subOrder(a) === subOrder(b) ? 0 : subOrder(a) - subOrder(b)),
  )
}
