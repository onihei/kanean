import type {
  DepreciationRow,
  DepreciationBreakdown,
  InterestBreakdown,
  InterestRow,
  MonthlySalesPurchaseRow,
  MonthlySalesPurchase,
  PartnerBreakdown,
  PartnerRow,
  PersonBreakdown,
  ProfessionalFeeRow,
  ProfessionalFees,
  RentBreakdown,
  RentRow,
  ReserveAllowanceCalc,
} from '@kanean/shared'
export type {
  DepreciationRow,
  DepreciationBreakdown,
  InterestBreakdown,
  MonthlySalesPurchaseRow,
  MonthlySalesPurchase,
  PartnerBreakdown,
  PersonBreakdown,
  ProfessionalFees,
  RentBreakdown,
  ReserveAllowanceCalc,
}
import { and, eq, inArray, like } from 'drizzle-orm'
import { type Yen, yen, applyRate, isReducedRate } from '@kanean/shared'
import { allot, depreciationFormColumns, resolveRates } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { findAccountIdByName, taxYearOfFiscalYear } from '../db/lookups.js'
import { assetAccounts } from '../fixedAssets/accounts.js'
import { byManagementNo } from '../fixedAssets/rows.js'
import { partnerResolver } from '../journal/payees.js'
import { counterpartyAddress } from '../masters/counterparties.js'
import { drawnLines, householdWeights } from '../proration/proration.js'
import {
  accounts,
  counterparties,
  depreciationEntries,
  fixedAssets,
  journalEntries,
  journalLines,
  openingBalances,
  statementItems,
  subAccounts,
  taxCategories,
} from '../db/data/schema.js'
import { accountMetaById } from './base.js'
import { accountAggregates } from './reports.js'

/**
 * 青色申告決算書の内訳ページ（form-mapping §1.3〜§1.7）。各内訳の合計は損益計算書の
 * 対応する経費行／売上に一致する（連動恒等式・テストで担保）。すべて confirmed 仕訳と
 * depreciation_entries の read 集計（I/O は read のみ）。
 *
 * 連動:
 *   減価償却 必要経費算入額合計 == 損益 ⑱（AOIRO.PL.EXP_DEP）
 *   給料賃金内訳 合計 == 損益 ⑳（EXP_SALARY） / 地代家賃内訳 合計 == 損益 ㉓（EXP_RENT）
 *   利子割引料内訳 合計 == 損益 ㉒（EXP_INTEREST） / 専従者給与内訳 合計 == 損益 専従者（SENJU）
 *   月別 売上年計 == ①（SALES） / 仕入年計 == ③（PURCHASE）
 *
 * 注:
 *   - PL勘定は期首残高ゼロ前提（confirmed 仕訳のみ集計し opening_balances は含めない）。
 *   - 給料賃金内訳は退職給与も含む（同一決算書科目）。様式§1.4の退職給与別欄分離は後続。
 */

/** line_code に属する勘定科目 id 群（決算書科目 statement_items 経由）。 */
export function accountIdsByLineCode(db: DataDb, lineCode: string): number[] {
  return db
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
    .where(eq(statementItems.statementLineCode, lineCode))
    .all()
    .map((r) => r.id)
}

/** 当該年度 confirmed 仕訳の明細（指定勘定群）。 */
function confirmedLines(db: DataDb, fiscalYearId: number, accountIds: number[]) {
  if (accountIds.length === 0) return []
  return db
    .select({
      entryId: journalLines.entryId,
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      counterpartyId: journalLines.counterpartyId,
      side: journalLines.side,
      amount: journalLines.amount,
      taxRate: taxCategories.rate,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      source: journalEntries.source,
      sourceRef: journalEntries.sourceRef,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .leftJoin(taxCategories, eq(journalLines.taxCategoryId, taxCategories.id))
    .where(
      and(
        eq(journalEntries.fiscalYearId, fiscalYearId),
        eq(journalEntries.status, 'confirmed'),
        inArray(journalLines.accountId, accountIds),
      ),
    )
    .all()
}

// --- 減価償却費の計算（§1.3・青色決算書3ページ目様式） ----------------------

/**
 * 減価償却費の計算（§1.3）。当該年度に計上された depreciation_entries を固定資産と結合する。
 * postDepreciation は include_in_blue_return を問わず active 資産を計上するため、内訳は
 * depreciation_entries（=実際に⑱へ算入された記録）基準とし、businessAmountTotal == ⑱ を保証する。
 */
export function depreciationBreakdown(db: DataDb, fiscalYearId: number): DepreciationBreakdown {
  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const kinds = assetAccounts(db)
  const rows = db
    .select({
      fixedAssetId: fixedAssets.id,
      managementNo: fixedAssets.managementNo,
      name: fixedAssets.name,
      accountId: fixedAssets.accountId,
      acquiredDate: fixedAssets.acquiredDate,
      businessStartDate: fixedAssets.businessStartDate,
      retiredDate: fixedAssets.retiredDate,
      status: fixedAssets.status,
      acquisitionCost: fixedAssets.acquisitionCost,
      quantityOrArea: fixedAssets.quantityOrArea,
      depreciationMethod: fixedAssets.depreciationMethod,
      usefulLife: fixedAssets.usefulLife,
      depreciationRate: fixedAssets.depreciationRate,
      firstUsedMonth: fixedAssets.firstUsedMonth,
      businessUseRatio: depreciationEntries.businessUseRatio,
      specialDepreciation: fixedAssets.specialDepreciationAmount,
      openingBookValue: depreciationEntries.openingBookValue,
      depreciationAmount: depreciationEntries.depreciationAmount,
      businessAmount: depreciationEntries.businessAmount,
      closingBookValue: depreciationEntries.closingBookValue,
    })
    .from(depreciationEntries)
    .innerJoin(fixedAssets, eq(depreciationEntries.fixedAssetId, fixedAssets.id))
    .where(eq(depreciationEntries.fiscalYearId, fiscalYearId))
    .all()
    .sort((a, b) => byManagementNo({ ...a, id: a.fixedAssetId }, { ...b, id: b.fixedAssetId }))
    .map((r): DepreciationRow => {
      const account = r.accountId === null ? undefined : kinds.get(r.accountId)
      const serviceStart = r.businessStartDate ?? r.acquiredDate
      const columns = depreciationFormColumns({
        method: r.depreciationMethod,
        acquisitionCost: yen(r.acquisitionCost),
        openingBookValue: yen(r.openingBookValue),
        rates: resolveRates({
          method: r.depreciationMethod,
          usefulLife: r.usefulLife,
          rate: r.depreciationRate,
        }),
        serviceStart,
        disposedDate: r.depreciationMethod === 'lump_sum' ? null : r.retiredDate,
        year,
      })
      return {
        fixedAssetId: r.fixedAssetId,
        managementNo: r.managementNo,
        name: r.name,
        kind: account?.kind ?? null,
        statementItem: account?.item ?? null,
        quantityOrArea: r.quantityOrArea,
        acquiredDate: r.acquiredDate,
        serviceStart,
        acquisitionCost: yen(r.acquisitionCost),
        openingBookValue: yen(r.openingBookValue),
        depreciationMethod: r.depreciationMethod,
        usefulLife: r.usefulLife,
        basis: columns.basis,
        rateText: columns.rateText,
        months: columns.months,
        guaranteeAmount: columns.guaranteeAmount,
        stage: columns.stage,
        used: r.firstUsedMonth !== null,
        disposal: r.retiredDate?.startsWith(`${year}-`)
          ? { date: r.retiredDate, kind: r.status === 'sold' ? 'sale' : 'retirement' }
          : null,
        note: depreciationNote(r, columns.stage, year),
        depreciationAmount: yen(r.depreciationAmount),
        businessUseRatio: r.businessUseRatio,
        businessAmount: yen(r.businessAmount),
        closingBookValue: yen(r.closingBookValue),
        specialDepreciation: r.specialDepreciation == null ? null : yen(r.specialDepreciation),
      }
    })
  return { rows, businessAmountTotal: yen(rows.reduce((s, r) => s + r.businessAmount, 0)) }
}

/** 減価償却費の計算の「摘要」（国税庁「決算の手引き」の例に従う）。 */
function depreciationNote(
  asset: {
    depreciationMethod: string
    firstUsedMonth: string | null
    retiredDate: string | null
    status: string
  },
  stage: string | null,
  year: number,
): string {
  const notes: string[] = []
  if (asset.depreciationMethod === 'minor_special') notes.push('措法28の2')
  if (asset.depreciationMethod === 'voluntary') notes.push('任意償却')
  if (asset.firstUsedMonth) notes.push('中古')
  if (stage) notes.push(stage)
  if (asset.retiredDate?.startsWith(`${year}-`)) {
    const [, m, d] = asset.retiredDate.split('-').map(Number)
    notes.push(`${m}/${d} ${asset.status === 'sold' ? '売却' : '除却'}`)
  }
  return notes.join('・')
}

// --- 経費の内訳（様式2・3ページ目） ---------------------------------------------

type Line = ReturnType<typeof confirmedLines>[number]
const debitOf = (l: Pick<Line, 'side' | 'amount'>): number =>
  l.side === 'debit' ? l.amount : -l.amount

const counterpartiesById = (db: DataDb) =>
  new Map(
    db
      .select()
      .from(counterparties)
      .all()
      .map((c) => [c.id, c]),
  )

/** 支払先ごとの額。paid は家事按分の前、business は後（必要経費算入額）。 */
interface Paid {
  paid: number
  business: number
}

/**
 * 経費の明細を、支払先（keyOf）ごとに合計する。business の合計は、損益の額と一致する。
 *
 * 家事按分の仕訳は科目（または補助科目）ごとの1本で、支払先を持たない。そのまま集計すると
 * 支払先の無いマイナス行になるので、家事分を、支払いごとの割合に合わせて支払先へ割り戻す。
 * 手で入れた按分や、前の会計ソフトから移した按分も同じ。
 */
function paidBy<K>(
  db: DataDb,
  fiscalYearId: number,
  lines: readonly Line[],
  keyOf: (l: Line) => K,
): Map<K, Paid> {
  const { moved } = drawnLines(
    db,
    fiscalYearId,
    lines.filter((l) => l.source !== 'proration'),
  )
  const payments = lines.filter((l) => l.source !== 'proration' && !moved.has(l))
  const totals = new Map<K, Paid>()
  const rowOf = (key: K): Paid => {
    const row = totals.get(key) ?? { paid: 0, business: 0 }
    totals.set(key, row)
    return row
  }
  for (const l of payments) {
    const row = rowOf(keyOf(l))
    row.paid += debitOf(l)
    row.business += debitOf(l)
  }

  // 按分の仕訳は、部門や税区分ごとの行に分かれているので、設定と科目ごとにまとめてから割り戻す。
  const prorated = new Map<
    string,
    { settingId: number | null; accountId: number; subAccountId: number | null; amount: number }
  >()
  for (const l of lines) {
    if (l.source !== 'proration' && !moved.has(l)) continue
    const settingId = l.source === 'proration' ? Number(l.sourceRef) : null
    const key = `${settingId}/${l.accountId}/${settingId === null ? l.subAccountId : ''}`
    const group = prorated.get(key) ?? {
      settingId,
      accountId: l.accountId,
      subAccountId: settingId === null ? l.subAccountId : null,
      amount: 0,
    }
    group.amount -= debitOf(l)
    prorated.set(key, group)
  }
  if (prorated.size === 0) return totals

  const weightsOf = householdWeights(db, fiscalYearId)
  const allotTo = (amount: number, accountId: number, weightOf: (l: Line) => number): boolean => {
    const weights = new Map<K, number>()
    for (const l of payments)
      if (l.accountId === accountId)
        weights.set(keyOf(l), (weights.get(keyOf(l)) ?? 0) + weightOf(l))
    const parts = allot(yen(amount), [...weights.values()])
    parts?.forEach((part, i) => (rowOf([...weights.keys()][i]).business -= part))
    return parts !== null
  }
  for (const { settingId, accountId, subAccountId, amount } of prorated.values()) {
    if (settingId !== null && allotTo(amount, accountId, weightsOf(settingId))) continue
    // ここで決めた割合から作った仕訳でないか、仕訳を入れたあとで割合を消していれば、支払額の割合で分ける。
    if (
      !allotTo(amount, accountId, (l) =>
        subAccountId === null || subAccountId === l.subAccountId ? debitOf(l) : 0,
      )
    )
      allotTo(amount, accountId, debitOf)
  }
  return totals
}

/** 人の名前ではない補助科目（残業手当・賞与など）。 */
const PAY_KIND = /手当|賞与|残業|給与|給料/

/** 給料の明細を人ごとに合計する。人の名前は、明細の取引先、補助科目、同じ仕訳の取引先の順に探す。 */
function wagesByPerson(db: DataDb, fiscalYearId: number, lineCode: string): PersonBreakdown {
  const subNames = new Map(
    db
      .select({ id: subAccounts.id, name: subAccounts.name })
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s.name]),
  )
  const masters = counterpartiesById(db)
  const partnerOf = partnerResolver(db, fiscalYearId)
  const partnerName = (id: number | null) => (id === null ? undefined : masters.get(id)?.name)
  const nameOf = (l: Line): string | null => {
    const sub = l.subAccountId === null ? undefined : subNames.get(l.subAccountId)
    return (
      partnerName(l.counterpartyId) ??
      (sub && !PAY_KIND.test(sub) ? sub : undefined) ??
      partnerName(partnerOf(l)) ??
      null
    )
  }
  const rows = [
    ...paidBy(
      db,
      fiscalYearId,
      confirmedLines(db, fiscalYearId, accountIdsByLineCode(db, lineCode)),
      nameOf,
    ),
  ]
    .map(([name, { business }]) => ({ name, amount: yen(business) }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => Number(a.name === null) - Number(b.name === null) || b.amount - a.amount)
  return { rows, total: yen(rows.reduce((s, r) => s + r.amount, 0)) }
}

/** 給料賃金の内訳（§1.4）。合計 == 損益 ⑳。 */
export const salaryBreakdown = (db: DataDb, fiscalYearId: number): PersonBreakdown =>
  wagesByPerson(db, fiscalYearId, 'AOIRO.PL.EXP_SALARY')

/** 専従者給与の内訳（§1.6）。合計 == 損益 専従者。 */
export const senjuBreakdown = (db: DataDb, fiscalYearId: number): PersonBreakdown =>
  wagesByPerson(db, fiscalYearId, 'AOIRO.PL.SENJU')

/** 地代家賃の内訳（§1.5・支払先＝取引先別）。必要経費算入額の合計 == 損益 ㉓。 */
export function rentBreakdown(db: DataDb, fiscalYearId: number): RentBreakdown {
  const masters = counterpartiesById(db)
  const partnerOf = partnerResolver(db, fiscalYearId)
  const rows = [
    ...paidBy(
      db,
      fiscalYearId,
      confirmedLines(db, fiscalYearId, accountIdsByLineCode(db, 'AOIRO.PL.EXP_RENT')),
      partnerOf,
    ),
  ]
    .map(([id, { paid, business }]): RentRow => {
      const c = id === null ? undefined : masters.get(id)
      return {
        counterpartyId: id,
        name: c?.name ?? null,
        address: counterpartyAddress(c),
        paid: yen(paid),
        amount: yen(business),
      }
    })
    .filter((r) => r.paid !== 0 || r.amount !== 0)
    .sort((x, y) => y.paid - x.paid)
  return { rows, total: yen(rows.reduce((t, r) => t + r.amount, 0)) }
}

/** 利子の内訳に書かない借入先（様式の「金融機関を除く」）。 */
const BANK =
  /銀行|信用金庫|信金|信用組合|信組|農業協同組合|農協|漁業協同組合|労働金庫|労金|公庫|商工中金|商工組合中央金庫|信託/

/** 利子割引料の内訳（金融機関を除く。支払先＝取引先別）。rows と rest の合計 == 損益 ㉒。 */
export function interestBreakdown(db: DataDb, fiscalYearId: number): InterestBreakdown {
  const lines = confirmedLines(db, fiscalYearId, accountIdsByLineCode(db, 'AOIRO.PL.EXP_INTEREST'))
  const masters = counterpartiesById(db)
  const partnerOf = partnerResolver(db, fiscalYearId)
  const lenderOf = (l: Line): number | null => {
    const id = partnerOf(l)
    return id !== null && !BANK.test(masters.get(id)?.name ?? '') ? id : null
  }
  const byLender = paidBy(db, fiscalYearId, lines, lenderOf)
  const loans = outstandingLoans(
    db,
    fiscalYearId,
    new Map(lines.map((l) => [l.entryId, partnerOf(l)])),
    partnerOf,
  )
  const rows = [...byLender]
    .flatMap(([id, { paid, business }]): InterestRow[] => {
      const c = id === null ? undefined : masters.get(id)
      return c && paid !== 0
        ? [
            {
              name: c.name,
              address: counterpartyAddress(c),
              outstanding: loans.get(c.id) ?? null,
              paid: yen(paid),
              amount: yen(business),
            },
          ]
        : []
    })
    .sort((x, y) => y.paid - x.paid)
  const rest = yen(byLender.get(null)?.business ?? 0)
  return { rows, rest, total: yen(rows.reduce<number>((t, r) => t + r.amount, rest)) }
}

/**
 * 借入先（取引先 id）ごとの、期末の借入残高。どの借入金がその借入先のものかは、借入金の行の取引先か、
 * 同じ仕訳で払った利子の相手（interestTo: 仕訳 id → 取引先 id）で決める。ほかの借入先と同じ科目・補助科目に
 * 入っていて分けられないときは、入れない。
 */
function outstandingLoans(
  db: DataDb,
  fiscalYearId: number,
  interestTo: ReadonlyMap<number, number | null>,
  partnerOf: (l: Line) => number | null,
): Map<number, Yen> {
  const ids = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(like(accounts.name, '%借入金'))
    .all()
    .map((a) => a.id)
  const lines = confirmedLines(db, fiscalYearId, ids)
  const opening =
    ids.length === 0
      ? []
      : db
          .select()
          .from(openingBalances)
          .where(
            and(
              eq(openingBalances.fiscalYearId, fiscalYearId),
              inArray(openingBalances.accountId, ids),
            ),
          )
          .all()
  const loanOf = (l: { accountId: number; subAccountId: number | null }): string =>
    `${l.accountId}/${l.subAccountId ?? ''}`
  const balances = new Map<string, number>()
  for (const l of [...opening, ...lines])
    balances.set(
      loanOf(l),
      (balances.get(loanOf(l)) ?? 0) + (l.side === 'credit' ? l.amount : -l.amount),
    )

  const lendersOf = new Map<string, Set<number>>()
  for (const l of lines) {
    const lender = partnerOf(l) ?? interestTo.get(l.entryId) ?? null
    if (lender !== null)
      lendersOf.set(loanOf(l), (lendersOf.get(loanOf(l)) ?? new Set<number>()).add(lender))
  }
  const outstanding = new Map<number, Yen>()
  const shared = new Set<number>()
  for (const [loan, lenders] of lendersOf) {
    for (const lender of lenders) {
      if (lenders.size > 1) shared.add(lender)
      outstanding.set(lender, yen((outstanding.get(lender) ?? 0) + (balances.get(loan) ?? 0)))
    }
  }
  for (const lender of shared) outstanding.delete(lender)
  return outstanding
}

/** 報酬・料金の内訳に書く士業（会費は除く）。 */
const PROFESSIONAL =
  /(税理士|弁護士|会計士|司法書士|行政書士|社会保険労務士|社労士|弁理士|土地家屋調査士)(?!会)|(会計|税務|税理|法律|特許)事務所/
/** 士業への報酬を入れる経費。会議費や旅費の「税理士と打合せ」は拾わない。 */
const FEE_ACCOUNT = /手数料|報酬|顧問|外注|委託|雑費/
const WITHHELD_ACCOUNT = '%預り金%'

/** 税理士・弁護士等の報酬・料金の内訳（支払先＝取引先別）。取引先の名前・摘要・科目の名前にある言葉で見分ける。 */
export function professionalFees(db: DataDb, fiscalYearId: number): ProfessionalFees {
  const metas = accountMetaById(db)
  const feeAccounts = [...metas.values()].filter(
    (m) => m.section === '経費' && FEE_ACCOUNT.test(m.accountName),
  )
  const lines = confirmedLines(
    db,
    fiscalYearId,
    feeAccounts.map((m) => m.accountId),
  )
  const masters = counterpartiesById(db)
  const partnerOf = partnerResolver(db, fiscalYearId)
  const UNKNOWN = 'unknown'
  /** 士業でなければ null。 */
  const payeeOf = (l: Line): number | typeof UNKNOWN | null => {
    const id = partnerOf(l)
    const words = [
      id === null ? null : masters.get(id)?.name,
      l.description,
      metas.get(l.accountId)?.accountName,
    ]
    return words.some((w) => w && PROFESSIONAL.test(w)) ? (id ?? UNKNOWN) : null
  }

  // 源泉徴収した所得税は、報酬の仕訳で預り金に入れている。
  const payeeByEntry = new Map(
    lines.flatMap((l) => (payeeOf(l) === null ? [] : [[l.entryId, payeeOf(l)] as const])),
  )
  const withheldIds = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(like(accounts.name, WITHHELD_ACCOUNT))
    .all()
    .map((a) => a.id)
  const withheld = new Map<ReturnType<typeof payeeOf>, number>()
  for (const l of confirmedLines(db, fiscalYearId, withheldIds)) {
    const payee = payeeByEntry.get(l.entryId)
    if (payee !== undefined) withheld.set(payee, (withheld.get(payee) ?? 0) - debitOf(l))
  }

  const rows = [...paidBy(db, fiscalYearId, lines, payeeOf)]
    .flatMap(([payee, { paid, business }]): ProfessionalFeeRow[] => {
      if (payee === null || paid === 0) return []
      const c = payee === UNKNOWN ? undefined : masters.get(payee)
      return [
        {
          name: c?.name ?? null,
          address: counterpartyAddress(c),
          paid: yen(paid),
          amount: yen(business),
          withholding: yen(Math.max(0, withheld.get(payee) ?? 0)),
        },
      ]
    })
    .sort((x, y) => y.paid - x.paid)
  const byItem = paidBy(db, fiscalYearId, lines, (l) =>
    payeeOf(l) === null ? null : metas.get(l.accountId)!.itemName,
  )
  return {
    rows,
    lines: [...byItem].flatMap(([label, { business }]) =>
      label === null || business === 0 ? [] : [{ label, amount: yen(business) }],
    ),
  }
}

// --- 月別の売上(収入)金額及び仕入金額（§1.7） --------------------------------

/** 様式で月別の行に入れず、年額を専用の行に書く売上科目。 */
const HOME_CONSUMPTION_ACCOUNT = '家事消費等'
const MISC_INCOME_ACCOUNT = '雑収入'

/**
 * 月別 売上/仕入（§1.7）。個人は暦年なので月は 1〜12 固定。
 * 売上は収益（貸方−借方）、仕入は費用（借方−貸方）の純額で集計（値引・返品も符号反映）。
 * 家事消費等・雑収入は月別の行から外し、年額を別に返す（様式の行と同じ）。
 * 年計は 売上==① / 仕入==③ に一致する。
 * salesOnly は、軽減税率の売上に家事消費等と雑収入を数えない（{@link partnerBreakdown} と同じ）。
 */
export function monthlySalesPurchase(
  db: DataDb,
  fiscalYearId: number,
  { salesOnly = false }: { salesOnly?: boolean } = {},
): MonthlySalesPurchase {
  const homeId = findAccountIdByName(db, HOME_CONSUMPTION_ACCOUNT)
  const miscId = findAccountIdByName(db, MISC_INCOME_ACCOUNT)
  const sales = new Array<number>(12).fill(0)
  const purchases = new Array<number>(12).fill(0)
  let homeConsumption = 0
  let miscIncome = 0
  let reducedSales = 0
  let reducedPurchases = 0

  for (const l of confirmedLines(db, fiscalYearId, accountIdsByLineCode(db, 'AOIRO.PL.SALES'))) {
    const v = l.side === 'credit' ? l.amount : -l.amount // 収益＝貸方−借方
    if (l.accountId === homeId) homeConsumption += v
    else if (l.accountId === miscId) miscIncome += v
    else sales[Number(l.entryDate.slice(5, 7)) - 1] += v
    if (
      isReducedRate(l.taxRate) &&
      !(salesOnly && (l.accountId === homeId || l.accountId === miscId))
    )
      reducedSales += v
  }
  for (const l of confirmedLines(db, fiscalYearId, accountIdsByLineCode(db, 'AOIRO.PL.PURCHASE'))) {
    const v = l.side === 'debit' ? l.amount : -l.amount // 費用＝借方−貸方
    purchases[Number(l.entryDate.slice(5, 7)) - 1] += v
    if (isReducedRate(l.taxRate)) reducedPurchases += v
  }

  const rows: MonthlySalesPurchaseRow[] = Array.from({ length: 12 }, (_v, i) => ({
    month: i + 1,
    sales: yen(sales[i]),
    purchases: yen(purchases[i]),
  }))
  const sum = (xs: number[]): number => xs.reduce((t, v) => t + v, 0)
  return {
    rows,
    homeConsumption: yen(homeConsumption),
    miscIncome: yen(miscIncome),
    salesTotal: yen(sum(sales) + homeConsumption + miscIncome),
    purchasesTotal: yen(sum(purchases)),
    reducedSales: yen(reducedSales),
    reducedPurchases: yen(reducedPurchases),
  }
}

// --- 売上先・仕入先の明細（様式3ページ目） ------------------------------------

/**
 * 売上（仕入）を取引先ごとに集計する。明細行に取引先が無くても、同じ仕訳の相手行（売掛金など）に
 * 取引先が1つだけ付いていればそれを使う。2つ以上あるときは決めずに「取引先の分からない分」へ入れる。
 * salesOnly は、家事消費等と雑収入を除く（どちらも決算書の「売上（収入）金額」に入る科目）。
 */
export function partnerBreakdown(
  db: DataDb,
  fiscalYearId: number,
  kind: 'sales' | 'purchase',
  { salesOnly = false }: { salesOnly?: boolean } = {},
): PartnerBreakdown {
  const apart = salesOnly
    ? [HOME_CONSUMPTION_ACCOUNT, MISC_INCOME_ACCOUNT].map((name) => findAccountIdByName(db, name))
    : []
  const accountIds = accountIdsByLineCode(
    db,
    kind === 'sales' ? 'AOIRO.PL.SALES' : 'AOIRO.PL.PURCHASE',
  ).filter((id) => !apart.includes(id))
  const lines = confirmedLines(db, fiscalYearId, accountIds)

  const partnerOf = partnerResolver(db, fiscalYearId)
  const byPartner = new Map<number, number>()
  let unassigned = 0
  for (const l of lines) {
    const v = (l.side === 'credit') === (kind === 'sales') ? l.amount : -l.amount
    const partner = partnerOf(l)
    if (partner == null) unassigned += v
    else byPartner.set(partner, (byPartner.get(partner) ?? 0) + v)
  }

  const masters = counterpartiesById(db)
  const rows = [...byPartner.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([counterpartyId, amount]): PartnerRow => {
      const c = masters.get(counterpartyId)
      return {
        counterpartyId,
        name: c?.name ?? `取引先${counterpartyId}`,
        address: counterpartyAddress(c),
        invoiceRegNo: c?.invoiceRegNo ?? null,
        amount: yen(amount),
      }
    })
    .sort((a, b) => b.amount - a.amount || a.counterpartyId - b.counterpartyId)
  return {
    rows,
    unassigned: yen(unassigned),
    total: yen(rows.reduce((t, r) => t + r.amount, unassigned)),
  }
}

// --- 貸倒引当金繰入額の計算（§1.8・一括評価のみ） ----------------------------

/** 一括評価の対象とする標準債権（期末残高で②に算入）。個別評価・貸付金等は対象外。 */
const LUMP_RECEIVABLE_ACCOUNTS = ['売掛金', '受取手形']
/** 一括評価の繰入率（一般 5.5%。金融業 3.3% は未対応）。計算は整数 num/den（55/1000）で行い、本値は表示用。 */
const LUMP_RESERVE_RATE = 0.055

/**
 * 貸倒引当金繰入額の計算（§1.8）。⑤は帳簿の貸倒引当金繰入（RESERVE_IN）実績を正とし、
 * ②は期末の一括評価対象債権（売掛金＋受取手形）、③＝②×5.5%（限度額）を導出する。
 * ①個別評価は未モデル化（0）。⑤＝0 の場合は様式側で表全体を空欄にする。
 */
export function reserveAllowanceCalc(db: DataDb, fiscalYearId: number): ReserveAllowanceCalc {
  const rows = accountAggregates(db, fiscalYearId)
  const grossReceivables = rows
    .filter((r) => r.reportType === 'BS' && LUMP_RECEIVABLE_ACCOUNTS.includes(r.accountName))
    .reduce((s, r) => s + r.balance, 0)
  const total = rows
    .filter((r) => r.lineCode === 'AOIRO.PL.RESERVE_IN')
    .reduce((s, r) => s + r.balance, 0)
  const individual = 0
  return {
    individual: yen(individual),
    grossReceivables: yen(grossReceivables),
    limit: applyRate(yen(grossReceivables), 55, 1000, 'floor'),
    lumpReserve: yen(total - individual),
    total: yen(total),
    rate: LUMP_RESERVE_RATE,
  }
}
