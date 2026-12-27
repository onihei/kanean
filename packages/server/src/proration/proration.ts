import type {
  ClosingEntriesState,
  ProrationPayee,
  ProrationPostingResult,
  ProrationSettingView,
  ProrationSetup,
  SetPayeeRatio,
  UpsertProrationSetting,
} from '@kanean/shared'
import { allot, householdTotal, householdWeight } from '@kanean/core'
import { yen, type Yen } from '@kanean/shared'
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm'
import type { DataDb, DataTx } from '../db/router.js'
import { isFiledElsewhere } from '../closing/checks.js'
import {
  bookedClosingEntries,
  closingEntriesState,
  debitTo,
  replaceClosingEntries,
  type ClosingEntry,
  type ClosingLine,
} from '../closing/entries.js'
import { NotFoundError } from '../http/errors.js'
import { requireAccountIdByName as accountIdByName, requireFiscalYear } from '../db/lookups.js'
import {
  accounts,
  counterparties,
  fiscalYears,
  journalEntries,
  journalLines,
  prorationPayees,
  prorationSettings,
  subAccounts,
} from '../db/data/schema.js'
import { lineTaxResolver } from '../journal/lineTax.js'
import { commonDescription, partnerResolver, payeeKey } from '../journal/payees.js'
import { accountMetaById } from '../reports/base.js'

/**
 * 家事按分（accounting-spec §7）。
 *
 * 家事と兼ねている経費の科目（と補助科目）に、事業で使う割合を決めておき、期末に家事分を事業主貸へ振り替える。
 *   借) 事業主貸 家事分 ／ 貸) 経費の科目 家事分（もとの経費の補助科目・部門・税区分ごと）
 * 同じ科目に仕事だけの支払い（自宅の家賃とコワーキングなど）が混ざるので、支払先だけの割合も持てる。
 * 手で入れた仕訳や前の会計ソフトから移した仕訳で、もう事業主貸に移してある分は差し引く（二重に除かない）。
 */

/** 自宅と兼ねることの多い経費。設定がまだで金額があるものを、画面で案内する。 */
const SHARED_EXPENSES = [
  '地代家賃',
  '水道光熱費',
  '通信費',
  '車両費',
  '損害保険料',
  '修繕費',
  '租税公課',
]

type Setting = ReturnType<typeof settingRows>[number]
type ExpenseLine = ReturnType<typeof expenseLines>[number]

const settingRows = (db: DataDb | DataTx, fiscalYearId: number) =>
  db
    .select({
      id: prorationSettings.id,
      accountId: prorationSettings.accountId,
      accountName: accounts.name,
      subAccountId: prorationSettings.subAccountId,
      subAccountName: subAccounts.name,
      businessRatio: prorationSettings.businessRatio,
      method: prorationSettings.method,
      note: prorationSettings.note,
    })
    .from(prorationSettings)
    .innerJoin(accounts, eq(prorationSettings.accountId, accounts.id))
    .leftJoin(subAccounts, eq(prorationSettings.subAccountId, subAccounts.id))
    .where(eq(prorationSettings.fiscalYearId, fiscalYearId))
    .orderBy(asc(accounts.sortOrder), asc(accounts.id), asc(prorationSettings.subAccountId))
    .all()

/** 確定した仕訳のうち、その科目の明細（新しい順）。按分の仕訳自身は除く（計算し直しても割合が重ねて掛からない）。 */
const expenseLines = (db: DataDb, fiscalYearId: number, accountIds: number[]) =>
  db
    .select({
      entryId: journalLines.entryId,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      departmentId: journalLines.departmentId,
      counterpartyId: journalLines.counterpartyId,
      taxCategoryId: journalLines.taxCategoryId,
      side: journalLines.side,
      amount: journalLines.amount,
      description: journalEntries.description,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        ne(journalEntries.source, 'proration'),
        inArray(journalLines.accountId, accountIds),
      ),
    )
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.id))
    .all()

const spentOn = (l: { side: string; amount: number }): number =>
  l.side === 'debit' ? l.amount : -l.amount

/** 仕事だけの税金（消費税・個人事業税）。租税公課に自動車税などが混ざっていても、割合を掛けない。 */
const BUSINESS_TAX = /消費税|シ[ヨョ]ウヒゼイ|事業税|ジギ[ヨョ]ウゼイ/
const isBusinessTax = (accountName: string, description: string | null): boolean =>
  accountName === '租税公課' && BUSINESS_TAX.test((description ?? '').normalize('NFKC'))

type DrawnLine = Pick<ExpenseLine, 'entryId' | 'accountId' | 'side' | 'amount'>

/**
 * 経費と事業主貸を分けた仕訳が、もう帳簿にあるもの（手で入れた按分や、前の会計ソフトから移した按分）。
 * - moved: 家事分を事業主貸へ移した行（借方 事業主貸 / 貸方 経費）。支払いと同じ額なら、その支払いの取り消しなので含めない。
 * - settled: 支払いを入れたときに家事分を分けてある行（借方が経費と事業主貸の2行だけ）。
 */
export function drawnLines<L extends DrawnLine>(
  db: DataDb,
  fiscalYearId: number,
  lines: readonly L[],
): { moved: Set<L>; settled: Set<L> } {
  const drawId = accountIdByName(db, '事業主貸')
  const debits = new Map(
    db
      .select({
        entryId: journalLines.entryId,
        drawn: sql<number>`sum(${journalLines.accountId} = ${drawId})`,
        count: sql<number>`count(*)`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(
        and(
          eq(journalEntries.fiscalYearId, fiscalYearId),
          ne(journalEntries.source, 'proration'),
          eq(journalLines.side, 'debit'),
        ),
      )
      .groupBy(journalLines.entryId)
      .all()
      .filter((e) => e.drawn > 0)
      .map((e) => [e.entryId, e]),
  )
  const moved = new Set<L>()
  const settled = new Set<L>()
  if (debits.size === 0) return { moved, settled }
  const paid = new Map<string, number>()
  const key = (l: L) => `${l.accountId}/${l.amount}`
  for (const l of lines) {
    if (l.side !== 'debit') continue
    paid.set(key(l), (paid.get(key(l)) ?? 0) + 1)
    if (debits.get(l.entryId)?.count === 2) settled.add(l)
  }
  for (const l of lines) {
    if (l.side !== 'credit' || !debits.has(l.entryId)) continue
    const same = paid.get(key(l)) ?? 0
    if (same > 0) paid.set(key(l), same - 1)
    else moved.add(l)
  }
  return { moved, settled }
}

type OwnRatio = typeof prorationPayees.$inferSelect

/** 設定ごとの、支払先だけの割合（支払先の鍵 → 割合）。 */
function ownRatios(
  db: DataDb | DataTx,
  settingIds: readonly number[],
): Map<number, Map<string, OwnRatio>> {
  const bySetting = new Map(settingIds.map((id) => [id, new Map<string, OwnRatio>()]))
  if (settingIds.length > 0) {
    for (const r of db
      .select()
      .from(prorationPayees)
      .where(inArray(prorationPayees.settingId, [...settingIds]))
      .orderBy(asc(prorationPayees.id))
      .all())
      bySetting.get(r.settingId)!.set(payeeKey(r), r)
  }
  return bySetting
}

/** 明細を、対象になる割合の設定と、その中の支払先に結びつける。 */
function sharing(db: DataDb, fiscalYearId: number) {
  const settings = settingRows(db, fiscalYearId)
  const own = ownRatios(
    db,
    settings.map((s) => s.id),
  )
  const partnerOf = partnerResolver(db, fiscalYearId)
  // 補助科目に別の割合があるときは、科目の割合をその補助科目の分に掛けない（二重の按分を防ぐ）。
  const settingOf = (l: Pick<ExpenseLine, 'accountId' | 'subAccountId'>): Setting | undefined => {
    const rows = settings.filter((s) => s.accountId === l.accountId)
    return (
      rows.find((s) => s.subAccountId !== null && s.subAccountId === l.subAccountId) ??
      rows.find((s) => s.subAccountId === null)
    )
  }
  // 摘要で決めた割合は、あとから取引先を付けても外れないように、取引先より先に見る。
  const keyOf = (
    setting: Setting,
    l: Pick<ExpenseLine, 'entryId' | 'counterpartyId' | 'description'>,
  ): string => {
    const byText = payeeKey({ counterpartyId: null, description: l.description })
    const counterpartyId = partnerOf(l)
    return counterpartyId === null || own.get(setting.id)!.has(byText)
      ? byText
      : payeeKey({ counterpartyId, description: null })
  }
  /** その支払いを、事業で使った割合。支払先に決めた割合がいちばん強い。 */
  const ratioOf = (
    setting: Setting,
    l: Pick<ExpenseLine, 'entryId' | 'counterpartyId' | 'description'>,
  ): number =>
    own.get(setting.id)!.get(keyOf(setting, l))?.businessRatio ??
    (isBusinessTax(setting.accountName, l.description) ? 100 : setting.businessRatio)
  return { settings, own, partnerOf, settingOf, keyOf, ratioOf }
}

/** 按分の仕訳（設定の id）の家事分が、どの明細にどれだけの重みで掛かっているか。支払先ごとの内訳に使う。 */
export function householdWeights(
  db: DataDb,
  fiscalYearId: number,
): (settingId: number) => (l: HouseholdLine) => number {
  const { settingOf, ratioOf } = sharing(db, fiscalYearId)
  return (settingId) => (l) => {
    const setting = settingOf(l)
    return setting?.id === settingId
      ? householdWeight({ amount: spentOn(l), businessRatio: ratioOf(setting, l) })
      : 0
  }
}

type HouseholdLine = Pick<
  ExpenseLine,
  'entryId' | 'accountId' | 'subAccountId' | 'counterpartyId' | 'side' | 'amount' | 'description'
>

/** 1つの設定の、いまの経費から計算した家事分。 */
interface Share {
  view: ProrationSettingView
  /** これから事業主貸へ移す額を、もとの経費の補助科目・部門・税区分ごとに分けたもの。 */
  parts: (Pick<ExpenseLine, 'subAccountId' | 'departmentId' | 'taxCategoryId'> & {
    amount: number
  })[]
}

/** 当年度の按分設定（科目の並び順、補助科目は科目の後ろ）と、いまの経費から計算した家事分。 */
function shares(db: DataDb, fiscalYearId: number): Share[] {
  const { settings, own, partnerOf, settingOf, keyOf, ratioOf } = sharing(db, fiscalYearId)
  if (settings.length === 0) return []
  const names = new Map(
    db
      .select({ id: counterparties.id, name: counterparties.name })
      .from(counterparties)
      .all()
      .map((c) => [c.id, c.name]),
  )
  const lines = expenseLines(
    db,
    fiscalYearId,
    settings.map((s) => s.accountId),
  )
  const { moved, settled } = drawnLines(db, fiscalYearId, lines)

  // 割合を決めてある支払先は、今年の支払いがまだ無くても出す（前の年から引き継いだ割合が見えるように）。
  const paid = new Map(
    settings.map((s) => [
      s.id,
      new Map<string, ExpenseLine[]>([...own.get(s.id)!.keys()].map((key) => [key, []])),
    ]),
  )
  const removed = new Map<number, number>()
  for (const l of lines) {
    const setting = settingOf(l)
    if (!setting) continue
    if (moved.has(l)) {
      removed.set(setting.id, (removed.get(setting.id) ?? 0) + l.amount)
      continue
    }
    const key = keyOf(setting, l)
    const payees = paid.get(setting.id)!
    if (!payees.has(key)) payees.set(key, [])
    payees.get(key)!.push(l)
  }

  return settings.map((s) => {
    const shareOf = (l: ExpenseLine) => ({
      amount: spentOn(l),
      businessRatio: settled.has(l) ? 100 : ratioOf(s, l),
    })
    const rows = [...paid.get(s.id)!]
      .map(([key, paidLines]) => {
        const ownRatio = own.get(s.id)!.get(key)
        const counterpartyId = ownRatio
          ? ownRatio.counterpartyId
          : key.startsWith('c:')
            ? partnerOf(paidLines[0])
            : null
        const description =
          counterpartyId !== null
            ? null
            : paidLines.length > 0
              ? commonDescription(paidLines.map((l) => l.description))
              : (ownRatio?.description ?? '')
        return {
          counterpartyId,
          description,
          name:
            (counterpartyId === null ? description : names.get(counterpartyId)) || '（摘要なし）',
          count: paidLines.length,
          amount: yen(paidLines.reduce((t, l) => t + spentOn(l), 0)),
          businessRatio: ownRatio?.businessRatio ?? null,
          onlyBusiness:
            paidLines.length > 0 &&
            paidLines.every((l) => isBusinessTax(s.accountName, l.description)),
          weight: paidLines.reduce((t, l) => t + householdWeight(shareOf(l)), 0),
        }
      })
      .sort((a, b) => b.amount - a.amount)
    const all = [...paid.get(s.id)!.values()].flat()
    const removedAmount = yen(removed.get(s.id) ?? 0)
    const householdAmount = yen(Math.max(householdTotal(all.map(shareOf)), removedAmount))
    const parts =
      allot(
        householdAmount,
        rows.map((r) => r.weight),
      ) ??
      allot(
        householdAmount,
        rows.map((r) => r.amount),
      )
    return {
      view: {
        ...s,
        payees: rows.map(({ weight: _, ...r }, i): ProrationPayee => ({
          ...r,
          householdAmount: parts?.[i] ?? yen(0),
        })),
        expenseAmount: yen(rows.reduce((t, r) => t + r.amount, 0)),
        householdAmount,
        removedAmount,
        settledAmount: yen(all.reduce((t, l) => (settled.has(l) ? t + l.amount : t), 0)),
      },
      parts: partsOf(
        yen(householdAmount - removedAmount),
        all.map((l) => ({ line: l, weight: householdWeight(shareOf(l)) })),
      ),
    }
  })
}

/** 移す額を、もとの経費の補助科目・部門・税区分ごとに分ける。部門別の損益と、税抜の額が合うようにするため。 */
function partsOf(
  amount: Yen,
  lines: readonly { line: ExpenseLine; weight: number }[],
): Share['parts'] {
  if (amount === 0) return []
  const groups = new Map<string, Share['parts'][number] & { weight: number }>()
  for (const {
    line: { subAccountId, departmentId, taxCategoryId },
    weight,
  } of lines) {
    const key = [subAccountId, departmentId, taxCategoryId].join('/')
    const group = groups.get(key) ?? {
      subAccountId,
      departmentId,
      taxCategoryId,
      amount: 0,
      weight: 0,
    }
    group.weight += weight
    groups.set(key, group)
  }
  const amounts = allot(
    amount,
    [...groups.values()].map((g) => g.weight),
  )
  return [...groups.values()].flatMap(({ weight: _, ...g }, i) =>
    amounts![i] === 0 ? [] : [{ ...g, amount: amounts![i] }],
  )
}

export const listProrationSettings = (db: DataDb, fiscalYearId: number): ProrationSettingView[] =>
  shares(db, fiscalYearId).map((s) => s.view)

/** 家事按分の画面に出すもの一式。 */
export function prorationSetup(db: DataDb, fiscalYearId: number): ProrationSetup {
  const current = shares(db, fiscalYearId)
  const settings = current.map((s) => s.view)
  const undecided = [...accountMetaById(db).values()].filter(
    (m) =>
      SHARED_EXPENSES.includes(m.accountName) && !settings.some((s) => s.accountId === m.accountId),
  )
  const lines = expenseLines(
    db,
    fiscalYearId,
    undecided.map((m) => m.accountId),
  )
  const { moved } = drawnLines(db, fiscalYearId, lines)
  const amounts = new Map<number, number>()
  for (const l of lines) amounts.set(l.accountId, (amounts.get(l.accountId) ?? 0) + spentOn(l))
  // 家事分をもう除いてある科目は、決め忘れではない。
  for (const l of moved) amounts.delete(l.accountId)
  const candidates = undecided
    .map((m) => ({
      accountId: m.accountId,
      accountName: m.accountName,
      amount: yen(amounts.get(m.accountId) ?? 0),
    }))
    .filter((c) => c.amount > 0)
    .sort((a, b) => SHARED_EXPENSES.indexOf(a.accountName) - SHARED_EXPENSES.indexOf(b.accountName))
  const prior = settings.length > 0 ? null : priorYear(db, fiscalYearId)
  return {
    settings,
    state: prorationState(db, fiscalYearId, current),
    candidates,
    prior:
      prior === null
        ? []
        : settingRows(db, prior).map(({ accountName, subAccountName, businessRatio }) => ({
            accountName,
            subAccountName,
            businessRatio,
          })),
  }
}

/** 1つ前の年度の id。 */
function priorYear(db: DataDb | DataTx, fiscalYearId: number): number | null {
  const { startDate } = requireFiscalYear(db, fiscalYearId)
  return (
    db
      .select({ id: fiscalYears.id })
      .from(fiscalYears)
      .where(lt(fiscalYears.startDate, startDate))
      .orderBy(desc(fiscalYears.startDate))
      .limit(1)
      .get()?.id ?? null
  )
}

const checkedRatio = (ratio: number): number => {
  if (!(ratio >= 0 && ratio <= 100)) throw new Error('事業で使う割合は 0〜100% で入力してください')
  return Math.round(ratio * 10) / 10
}

/** 同一（年度・科目・補助）があれば更新、なければ作成。 */
export function upsertProrationSetting(
  db: DataDb,
  input: UpsertProrationSetting & { fiscalYearId: number },
): number {
  const { fiscalYearId, accountId, note = null } = input
  const businessRatio = checkedRatio(input.businessRatio)
  const account = accountMetaById(db).get(accountId)
  if (account?.reportType !== 'PL') throw new Error('家事按分は、経費の科目に設定してください')
  if (account.accountName === '減価償却費')
    throw new Error('減価償却費の家事分は、固定資産の事業割合で計算します')
  const subAccountId = input.subAccountId ?? null
  const existing = db
    .select({ id: prorationSettings.id })
    .from(prorationSettings)
    .where(
      and(
        eq(prorationSettings.fiscalYearId, fiscalYearId),
        eq(prorationSettings.accountId, accountId),
        subAccountId === null
          ? isNull(prorationSettings.subAccountId)
          : eq(prorationSettings.subAccountId, subAccountId),
      ),
    )
    .all()[0]
  if (existing) {
    db.update(prorationSettings)
      .set({ businessRatio, note })
      .where(eq(prorationSettings.id, existing.id))
      .run()
    return existing.id
  }
  return db
    .insert(prorationSettings)
    .values({ fiscalYearId, accountId, subAccountId, businessRatio, method: 'year_end', note })
    .returning()
    .all()[0].id
}

/** 支払先だけの割合を決める。null なら、科目の割合に戻す。 */
export function setPayeeRatio(
  db: DataDb,
  fiscalYearId: number,
  settingId: number,
  { businessRatio, ...ref }: SetPayeeRatio,
): void {
  const setting = db
    .select({ id: prorationSettings.id })
    .from(prorationSettings)
    .where(
      and(eq(prorationSettings.id, settingId), eq(prorationSettings.fiscalYearId, fiscalYearId)),
    )
    .get()
  if (!setting) throw new NotFoundError('この科目の割合は、もうありません')
  if ((ref.counterpartyId === null) === (ref.description === null))
    throw new Error('支払先を選んでください')
  const ratio = businessRatio === null ? null : checkedRatio(businessRatio)
  db.transaction((tx) => {
    const old = ownRatios(tx, [settingId]).get(settingId)!.get(payeeKey(ref))
    if (old) tx.delete(prorationPayees).where(eq(prorationPayees.id, old.id)).run()
    if (ratio !== null)
      tx.insert(prorationPayees)
        .values({
          settingId,
          counterpartyId: ref.counterpartyId,
          description: ref.description,
          businessRatio: ratio,
        })
        .run()
  })
}

export function deleteProrationSetting(db: DataDb, fiscalYearId: number, id: number): void {
  db.delete(prorationSettings)
    .where(and(eq(prorationSettings.id, id), eq(prorationSettings.fiscalYearId, fiscalYearId)))
    .run()
}

/** 新しい年度に、前の年度の割合を引き継ぐ。 */
export function copyProrationSettings(
  tx: DataDb | DataTx,
  fromYearId: number,
  toYearId: number,
): void {
  for (const { id: from, ...setting } of tx
    .select()
    .from(prorationSettings)
    .where(eq(prorationSettings.fiscalYearId, fromYearId))
    .all()) {
    const { id: settingId } = tx
      .insert(prorationSettings)
      .values({ ...setting, fiscalYearId: toYearId })
      .returning({ id: prorationSettings.id })
      .all()[0]
    for (const { id: _, ...payee } of tx
      .select()
      .from(prorationPayees)
      .where(eq(prorationPayees.settingId, from))
      .all()) {
      tx.insert(prorationPayees)
        .values({ ...payee, settingId })
        .run()
    }
  }
}

/** まだ1つも決めていない年度に、1つ前の年度の割合を写す。 */
export function copyPriorProration(db: DataDb, fiscalYearId: number): void {
  if (settingRows(db, fiscalYearId).length > 0)
    throw new Error('この年度の割合は、もう決めてあります')
  const prior = priorYear(db, fiscalYearId)
  if (prior !== null) db.transaction((tx) => copyProrationSettings(tx, prior, fiscalYearId))
}

/** 家事分のある設定から、期末の仕訳を作る。 */
function planEntries(db: DataDb, date: string, current: readonly Share[]): ClosingEntry[] {
  const ownerDrawId = accountIdByName(db, '事業主貸')
  const taxOf = lineTaxResolver(db)
  return current
    .filter(({ view: s, parts }) => s.method === 'year_end' && parts.length > 0) // each（都度）は取込のときに分けてある
    .map(({ view: s, parts }) => ({
      ref: String(s.id),
      description: `家事按分 ${s.accountName}${s.subAccountName ? `（${s.subAccountName}）` : ''}`,
      lines: [
        { side: 'debit', accountId: ownerDrawId, amount: s.householdAmount - s.removedAmount },
        // 返金のほうが多かった部門や税区分は、逆の側に立てる。
        ...parts.map(({ amount: signed, ...of }): ClosingLine => {
          const amount = Math.abs(signed)
          const taxAmount =
            of.taxCategoryId === null
              ? null
              : taxOf({ accountId: s.accountId, ...of, amount, date }).taxAmount
          return {
            side: signed > 0 ? 'credit' : 'debit',
            accountId: s.accountId,
            ...of,
            taxAmount,
            amount,
          }
        }),
      ],
    }))
}

/** 家事按分の仕訳が、いまの経費と割合どおりに入っているか。額は、この仕訳で経費から除く分。 */
export function prorationState(
  db: DataDb,
  fiscalYearId: number,
  current = shares(db, fiscalYearId),
): ClosingEntriesState {
  const year = requireFiscalYear(db, fiscalYearId)
  const booked = bookedClosingEntries(db, fiscalYearId, 'proration')
  // 前の会計ソフトで申告した年度の家事分は、そのソフトの仕訳でもう除いてある。
  const planned =
    booked.length === 0 && isFiledElsewhere(year) ? [] : planEntries(db, year.endDate, current)
  return closingEntriesState(planned, booked, debitTo(accountIdByName(db, '事業主貸')))
}

/** 当年度の家事按分の仕訳を入れる（入っていれば入れ替える）。 */
export function postProration(db: DataDb, fiscalYearId: number): ProrationPostingResult {
  const fiscalYear = requireFiscalYear(db, fiscalYearId)
  const current = shares(db, fiscalYearId)
  const entries = planEntries(db, fiscalYear.endDate, current)
  db.transaction((tx) => replaceClosingEntries(tx, fiscalYear, 'proration', entries))
  return {
    posted: entries.length,
    lines: current
      .map((s) => s.view)
      .filter((s) => s.method === 'year_end')
      .map(({ accountName, subAccountName, expenseAmount, householdAmount }) => ({
        accountName,
        subAccountName,
        expenseAmount,
        householdAmount,
      })),
    totalHousehold: yen(entries.reduce((s, e) => s + e.lines[0].amount, 0)),
  }
}
