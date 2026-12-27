import { and, asc, eq, inArray, isNotNull, like, notInArray, or, sql } from 'drizzle-orm'
import {
  DEPRECIATION_METHODS,
  monthsBetween,
  yen,
  type AssetDisposal,
  type AssetKind,
  type AssetPreviewInput,
  type AssetPreviewResult,
  type AssetPurchase,
  type AssetSchedule,
  type AssetYearView,
  type DepreciationMethod,
  type FixedAssetInput,
  type FixedAssetView,
  type Yen,
  YEN_MAX,
} from '@kanean/shared'
import {
  convertedBookValue,
  methodRefusal,
  privateUseYears,
  resolveRates,
  usedAssetUsefulLife,
  type AssetFacts,
} from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { removeEntries } from '../journal/audit.js'
import { GENERATED_SOURCES } from '../closing/entries.js'
import {
  accounts,
  depreciationEntries,
  fiscalYears,
  fixedAssets,
  journalEntries,
  journalLines,
} from '../db/data/schema.js'
import { openFiscalYears, requireAccountIdByName, requireTaxCategoryId } from '../db/lookups.js'
import { trimToNull } from '../db/crudHelpers.js'
import { deleteEntry, updateEntry } from '../journal/entries.js'
import { createManualEntry } from '../journal/manualEntry.js'
import { taxProfileOn } from '../taxreturn/profile.js'
import { assetAccounts, OWNER_PAID } from './accounts.js'
import {
  assetYears,
  bookValueAtDisposal,
  isGoneBy,
  isPrivateUse,
  keepsDepreciating,
  listAssetRows,
  minorSpecialCap,
  openingOf,
  requireAssetRow,
  requireDate,
  serviceStartOf,
  yearOf,
  type AssetRow,
} from './rows.js'

/**
 * 固定資産台帳（depreciation-spec）。登録・修正・削除と、年度ごとの見え方。
 * 償却の額は持たずに毎回計算する。締めた年度だけは、帳簿に入れた額が正になる（rows.ts）。
 */

// --- 一覧 --------------------------------------------------------------------

/** year の台帳。まだ取得していない資産は出さない。 */
export function listFixedAssets(db: DataDb, year: number): FixedAssetView[] {
  const kinds = accountsById(db)
  return listAssetRows(db)
    .filter((a) => yearOf(a.acquiredDate ?? serviceStartOf(a) ?? '0000') <= year)
    .map((a) => viewOf(db, a, year, kinds))
}

export function fixedAssetSchedule(db: DataDb, id: number, year: number): AssetSchedule {
  const asset = requireAssetRow(db, id)
  return {
    asset: viewOf(db, asset, year, accountsById(db)),
    years: assetYears(db, asset)?.years ?? [],
    entries: entriesOf(db, asset),
  }
}

/** 資産の科目。資産でない科目に入れてある古い行もあるので、名前はすべての科目から引く。 */
type AccountsById = ReadonlyMap<number, { name: string; kind: AssetKind }>
function accountsById(db: DataDb): AccountsById {
  const kinds = assetAccounts(db)
  return new Map(
    db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .all()
      .map((a) => [a.id, { name: a.name, kind: kinds.get(a.id)?.kind ?? 'equipment' }]),
  )
}

function viewOf(db: DataDb, asset: AssetRow, year: number, byId: AccountsById): FixedAssetView {
  const account = asset.accountId === null ? undefined : byId.get(asset.accountId)
  const schedule = assetYears(db, asset)
  const years = schedule?.years ?? []
  const current = years.find((y) => y.year === year) ?? null
  const gone = isGoneBy(asset, year)
  const removed = gone && !keepsDepreciating(asset)
  const openingBookValue =
    removed && !current && yearOf(asset.retiredDate ?? '') < year
      ? 0
      : openingOf(asset, years, year)
  const privateUse = isPrivateUse(asset)
  return {
    id: asset.id,
    managementNo: asset.managementNo,
    name: asset.name,
    accountId: asset.accountId,
    accountName: account?.name ?? null,
    kind: account?.kind ?? 'equipment',
    acquisitionCost: yen(asset.acquisitionCost),
    quantityOrArea: asset.quantityOrArea,
    acquiredDate: asset.acquiredDate,
    businessStartDate: asset.businessStartDate,
    firstUsedMonth: asset.firstUsedMonth,
    legalLife: asset.legalLife,
    depreciationMethod: asset.depreciationMethod,
    usefulLife: asset.usefulLife,
    depreciationRate: asset.depreciationRate,
    businessUseRatio: asset.businessUseRatio,
    privateUse,
    opening:
      privateUse || asset.openingYear === null || asset.openingBookValue === null
        ? null
        : { year: asset.openingYear, bookValue: yen(asset.openingBookValue) },
    note: asset.note,
    purchaseEntryId: asset.purchaseEntryId,
    intake: intakeEntryOf(db, asset) !== null,
    disposal: gone ? disposalOf(asset, years) : null,
    lock: lockOf(db, asset, schedule?.closed ?? false),
    closedPurchaseYear: closedPurchaseYear(db, asset),
    supported: schedule !== null,
    current,
    openingBookValue: yen(openingBookValue),
    bookValue: yen(removed ? 0 : (current?.closingBookValue ?? openingBookValue)),
  }
}

function disposalOf(asset: AssetRow, years: readonly AssetYearView[]): AssetDisposal | null {
  if (!asset.retiredDate) return null
  const price = asset.salePrice === null ? null : yen(asset.salePrice)
  return {
    kind: asset.status === 'sold' ? 'sale' : 'retirement',
    date: asset.retiredDate,
    price,
    gain:
      price === null || keepsDepreciating(asset)
        ? null
        : yen(price - bookValueAtDisposal(asset, years)),
  }
}

const isOpenYear = (db: DataDb, year: number): boolean =>
  openFiscalYears(db).some((y) => yearOf(y.startDate) === year)

function lockOf(db: DataDb, asset: AssetRow, closed: boolean): FixedAssetView['lock'] {
  if (asset.retiredDate) return isOpenYear(db, yearOf(asset.retiredDate)) ? 'disposed' : 'closed'
  return closed ? 'closed' : null
}

/** 結び付けていない資産の、買った仕訳。同じ年に、同じ科目・同じ額で入れたものが1件だけなら、それとみなす。 */
function purchaseOf(db: DataDb, asset: AssetRow): number | null {
  if (asset.purchaseEntryId !== null) return asset.purchaseEntryId
  if (asset.accountId === null || !asset.acquiredDate) return null
  const linked = db
    .select({ id: fixedAssets.purchaseEntryId })
    .from(fixedAssets)
    .where(isNotNull(fixedAssets.purchaseEntryId))
  const hits = db
    .select({ id: journalEntries.id })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(journalLines.side, 'debit'),
        eq(journalLines.accountId, asset.accountId),
        eq(journalLines.amount, asset.acquisitionCost),
        eq(journalEntries.status, 'confirmed'),
        like(journalEntries.entryDate, `${asset.acquiredDate.slice(0, 4)}-%`),
        notInArray(journalEntries.source, [...GENERATED_SOURCES]),
        notInArray(journalEntries.id, linked),
      ),
    )
    .all()
  return hits.length === 1 ? hits[0].id : null
}

/** 買った（受け入れた）仕訳が締めた年度にあれば、その年度。 */
function closedPurchaseYear(db: DataDb, asset: AssetRow): number | null {
  const purchase = purchaseOf(db, asset)
  if (purchase === null) return null
  const own = and(eq(journalEntries.id, purchase), eq(fiscalYears.status, 'closed'))
  const [year] = db
    .select({ start: fiscalYears.startDate })
    .from(journalEntries)
    .innerJoin(fiscalYears, eq(journalEntries.fiscalYearId, fiscalYears.id))
    .where(own)
    .all()
  return year ? yearOf(year.start) : null
}

/** 購入・償却・処分の仕訳。 */
function entriesOf(db: DataDb, asset: AssetRow): AssetSchedule['entries'] {
  const purchase = purchaseOf(db, asset)
  const own = and(
    inArray(journalEntries.source, ['depreciation', 'retirement', 'sale']),
    eq(journalEntries.sourceRef, String(asset.id)),
  )
  return db
    .select({
      id: journalEntries.id,
      date: journalEntries.entryDate,
      description: journalEntries.description,
      source: journalEntries.source,
      amount: sql<Yen>`sum(case when ${journalLines.side} = 'debit' then ${journalLines.amount} else 0 end)`,
    })
    .from(journalEntries)
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(purchase === null ? own : or(own, eq(journalEntries.id, purchase)))
    .groupBy(journalEntries.id)
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id))
    .all()
}

// --- 入力の確かめ ------------------------------------------------------------

type Columns = Pick<
  AssetRow,
  | 'name'
  | 'managementNo'
  | 'accountId'
  | 'acquisitionCost'
  | 'quantityOrArea'
  | 'acquiredDate'
  | 'businessStartDate'
  | 'depreciationMethod'
  | 'usefulLife'
  | 'depreciationRate'
  | 'businessUseRatio'
  | 'openingYear'
  | 'openingBookValue'
  | 'firstUsedMonth'
  | 'legalLife'
  | 'note'
>

const requireInteger = (value: unknown, message: string, min: number, max = YEN_MAX): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new Error(message)
  return value
}

/** 登録の入力を、台帳の列にする。中古の耐用年数と、家で使っていた物の未償却残高はここで決まる。 */
function columnsOf(input: FixedAssetInput): Columns {
  const acquisitionCost = requireInteger(
    input.acquisitionCost,
    '取得価額を1円以上で入れてください',
    1,
  )
  const acquiredDate = requireDate(input.acquiredDate, '取得日')
  const startDate = input.businessStartDate
    ? requireDate(input.businessStartDate, '使い始めた日')
    : acquiredDate
  if (startDate < acquiredDate) throw new Error('使い始めた日は、取得日より後にしてください')
  if (
    input.quantityOrArea != null &&
    !(Number.isFinite(input.quantityOrArea) && input.quantityOrArea > 0)
  )
    throw new Error('数量は0より大きい数で入れてください')
  if (
    input.depreciationRate != null &&
    !(input.depreciationRate > 0 && input.depreciationRate <= 1)
  )
    throw new Error('償却率は0より大きく1以下で入れてください')

  const depreciationMethod = input.depreciationMethod ?? 'straight_line'
  if (!DEPRECIATION_METHODS.includes(depreciationMethod))
    throw new Error('償却のしかたを選んでください')

  const firstUsedMonth = input.firstUsedMonth || null
  const legalLife = firstUsedMonth
    ? requireInteger(input.legalLife, '新品としての耐用年数を入れてください', 1)
    : null
  if (
    firstUsedMonth &&
    (!/^\d{4}-(0[1-9]|1[0-2])$/.test(firstUsedMonth) || firstUsedMonth > acquiredDate.slice(0, 7))
  ) {
    throw new Error('最初に使われた年月は、取得した月までで入れてください')
  }
  const usefulLife =
    firstUsedMonth && legalLife
      ? usedAssetUsefulLife(legalLife, monthsBetween(`${firstUsedMonth}-01`, acquiredDate))
      : (input.usefulLife ?? null)

  return {
    name: input.name?.trim() ?? '',
    managementNo: trimToNull(input.managementNo),
    accountId: input.accountId ?? null,
    acquisitionCost,
    quantityOrArea: input.quantityOrArea ?? 1,
    acquiredDate,
    businessStartDate: startDate === acquiredDate ? null : startDate,
    depreciationMethod,
    usefulLife,
    depreciationRate: input.depreciationRate ?? null,
    businessUseRatio: requireInteger(
      input.businessUseRatio ?? 100,
      '事業割合は0〜100の整数で入れてください',
      0,
      100,
    ),
    ...openingColumns(input, {
      acquisitionCost,
      acquiredDate,
      startDate,
      life: legalLife ?? usefulLife,
    }),
    firstUsedMonth,
    legalLife,
    note: trimToNull(input.note),
  }
}

/** 計算の出発点。家で使っていた物は使い始めた日の残高、前から使っている物は引き継いだ残高。 */
function openingColumns(
  { privateUse, opening }: FixedAssetInput,
  {
    acquisitionCost,
    acquiredDate,
    startDate,
    life,
  }: { acquisitionCost: number; acquiredDate: string; startDate: string; life: number | null },
): Pick<Columns, 'openingYear' | 'openingBookValue'> {
  if (privateUse) {
    if (life === null) throw new Error('耐用年数を入れてください')
    return {
      openingYear: yearOf(startDate),
      openingBookValue: convertedBookValue({
        acquisitionCost: yen(acquisitionCost),
        usefulLife: life,
        acquiredDate,
        serviceStart: startDate,
      }),
    }
  }
  if (!opening) return { openingYear: null, openingBookValue: null }
  requireInteger(
    opening.bookValue,
    '未償却残高は、0円から取得価額までで入れてください',
    0,
    acquisitionCost,
  )
  if (opening.year <= yearOf(startDate))
    throw new Error('未償却残高は、使い始めた年の翌年より後のものを入れてください')
  return { openingYear: opening.year, openingBookValue: opening.bookValue }
}

/** 少額特例の、その年の枠（開業した年は月割り）と、もう使った額。青色申告でなければ特例を使えないので null。 */
export function minorSpecialOf(
  db: DataDb,
  year: number,
  exceptId?: number,
): { used: Yen; cap: Yen } | null {
  if (taxProfileOn(db, `${year}-12-31`)?.filingType === 'white') return null
  const used = listAssetRows(db)
    .filter(
      (a) =>
        a.id !== exceptId &&
        a.depreciationMethod === 'minor_special' &&
        yearOf(serviceStartOf(a) ?? '0000') === year,
    )
    .reduce((sum, a) => sum + a.acquisitionCost, 0)
  return { used: yen(used), cap: minorSpecialCap(db, year) }
}

function factsOf(db: DataDb, columns: Columns, privateUse: boolean, id?: number): AssetFacts {
  const kind =
    (columns.accountId !== null && assetAccounts(db).get(columns.accountId)?.kind) || 'equipment'
  const acquiredDate = columns.acquiredDate ?? ''
  return {
    kind,
    acquisitionCost: yen(columns.acquisitionCost),
    quantity: columns.quantityOrArea,
    acquiredDate,
    privateUse,
    minorSpecial: minorSpecialOf(db, yearOf(columns.businessStartDate ?? acquiredDate), id),
  }
}

/** 台帳に入れてよいか。計算の条件が前と同じなら、前に通した条件をもう一度は問わない。 */
function checkColumns(
  db: DataDb,
  columns: Columns,
  input: FixedAssetInput,
  before?: AssetRow,
): void {
  if (!columns.name) throw new Error('名称を入れてください')
  if (columns.accountId === null) throw new Error('勘定科目を選んでください')
  if (!assetAccounts(db).has(columns.accountId)) throw new Error('固定資産の科目を選んでください')
  if (before && !changedTerms(before, columns).length && before.accountId === columns.accountId)
    return
  const refused = methodRefusal(
    columns.depreciationMethod as DepreciationMethod,
    factsOf(db, columns, input.privateUse ?? false, before?.id),
  )
  if (refused !== null) throw new Error(refused)
  if (
    needsLife(columns.depreciationMethod) &&
    !resolveRates({
      method: columns.depreciationMethod,
      usefulLife: columns.usefulLife,
      rate: columns.depreciationRate,
    })
  ) {
    throw new Error(
      columns.usefulLife === null
        ? '耐用年数を入れてください'
        : '耐用年数か償却率が、国税庁の表にありません',
    )
  }
  if (columns.depreciationMethod === 'equal')
    requireInteger(columns.usefulLife, '償却する年数を1年以上で入れてください', 1, 50)
}

const needsLife = (method: string): boolean =>
  method === 'straight_line' || method === 'declining_balance' || method === 'old_straight_line'

/** 償却の額を決める項目。締めた年度で償却した資産では変えられない。 */
const TERMS = {
  acquisitionCost: '取得価額',
  acquiredDate: '取得日',
  businessStartDate: '使い始めた日',
  depreciationMethod: '償却のしかた',
  usefulLife: '耐用年数',
  depreciationRate: '償却率',
  openingYear: '未償却残高',
  openingBookValue: '未償却残高',
} as const satisfies Partial<Record<keyof Columns, string>>

const changedTerms = (before: AssetRow, after: Columns): string[] => [
  ...new Set(
    (Object.keys(TERMS) as (keyof typeof TERMS)[])
      .filter((key) => before[key] !== after[key])
      .map((key) => TERMS[key]),
  ),
]

// --- 試算 --------------------------------------------------------------------

/** 選べる償却のしかたと、選んだ年度の経費。 */
export function previewAsset(
  db: DataDb,
  input: AssetPreviewInput,
  year: number,
  id?: number,
): AssetPreviewResult {
  let columns: Columns
  try {
    columns = columnsOf({
      ...input,
      depreciationMethod: input.depreciationMethod ?? 'straight_line',
    })
  } catch (e) {
    return { problem: e instanceof Error ? e.message : String(e) }
  }
  const facts = factsOf(db, columns, input.privateUse ?? false, id)
  const row = (method: string) => ({
    ...columns,
    id,
    depreciationMethod: method,
    retiredDate: null,
    chosenAmounts: id === undefined ? {} : requireAssetRow(db, id).chosenAmounts,
  })
  const offered = methodsFor(facts)
  const allowed = offered.filter((m) => methodRefusal(m, facts) === null)
  // 選んだあとで金額などを変えて使えなくなったら、選び直す。台帳にある資産は、いまのしかたのまま見せる。
  const kept =
    input.depreciationMethod && (id !== undefined || allowed.includes(input.depreciationMethod))
      ? input.depreciationMethod
      : null
  const chosen = kept ?? firstMethod(db, allowed, columns) ?? offered[0]
  return {
    method: chosen,
    usefulLife: columns.usefulLife,
    converted: input.privateUse
      ? {
          years: privateUseYears(
            facts.acquiredDate,
            columns.businessStartDate ?? facts.acquiredDate,
          ),
          bookValue: yen(columns.openingBookValue ?? 0),
        }
      : null,
    methods: offered.map((method) => {
      const refused = methodRefusal(method, facts)
      const years = refused === null ? assetYears(db, row(method))?.years : undefined
      return {
        method,
        refused,
        expense: years ? (years.find((y) => y.year === year)?.businessAmount ?? yen(0)) : null,
        lastYear: years?.at(-1)?.year ?? null,
      }
    }),
    years: assetYears(db, row(chosen))?.years ?? [],
  }
}

/** 資産の種類ごとに、選ぶ画面に出す償却のしかた。 */
function methodsFor(facts: AssetFacts): DepreciationMethod[] {
  if (facts.kind === 'deferred') return ['voluntary']
  if (facts.kind === 'prepaid') return ['equal']
  return [
    'minor_special',
    'lump_sum',
    methodRefusal('old_straight_line', facts) === null ? 'old_straight_line' : 'straight_line',
    'declining_balance',
  ]
}

/** まだ選んでいないときの償却のしかた。早く経費になるものから選ぶが、この帳簿より前から償却している物は、ふつうの定額法とみる。 */
function firstMethod(
  db: DataDb,
  allowed: readonly DepreciationMethod[],
  columns: Columns,
): DepreciationMethod | undefined {
  const first = db
    .select({ start: fiscalYears.startDate })
    .from(fiscalYears)
    .orderBy(asc(fiscalYears.startDate))
    .all()[0]
  const carried = first !== undefined && (serviceStartOf(columns) ?? '') < first.start
  return carried ? allowed.find((m) => !['minor_special', 'lump_sum'].includes(m)) : allowed[0]
}

// --- 書き込み ----------------------------------------------------------------

export interface CreateOptions {
  /** 台帳に入れるきっかけになった購入の仕訳。科目が違っていれば、固定資産の科目に直す。 */
  purchase?: AssetPurchase | null
  /** 個人の物・個人のお金で買った物として、事業主借から受け入れる仕訳を入れる。 */
  bookIntake?: boolean
}

export function createFixedAsset(
  db: DataDb,
  input: FixedAssetInput,
  { purchase, bookIntake }: CreateOptions = {},
): number {
  const columns = columnsOf(input)
  checkColumns(db, columns, input)
  const now = new Date().toISOString()
  return db.transaction(() => {
    const { id } = db
      .insert(fixedAssets)
      .values({ ...columns, status: 'active', createdAt: now, updatedAt: now })
      .returning({ id: fixedAssets.id })
      .all()[0]
    if (purchase) linkPurchase(db, id, purchase)
    else if (bookIntake) bookIntakeEntry(db, id, input.privateUse ?? false)
    return id
  })
}

/** 買った仕訳の額と日付を決める項目。 */
const PURCHASE_TERMS = ['取得価額', '取得日', '未償却残高', '勘定科目']

/**
 * 台帳を直す。締めた年度で償却した資産と、手放した資産は、償却の計算に関わる項目を変えられない。
 * 償却していなくても、締めた年度に買った仕訳があれば、その額・日付・科目は変えられない。
 */
export function updateFixedAsset(db: DataDb, id: number, input: FixedAssetInput): void {
  const before = requireAssetRow(db, id)
  const columns = columnsOf(input)
  const lock = lockOf(db, before, assetYears(db, before)?.closed ?? false)
  const changed = changedTerms(before, columns)
  if (before.accountId !== null && before.accountId !== columns.accountId) changed.push('勘定科目')
  if (before.retiredDate && before.businessUseRatio !== columns.businessUseRatio)
    changed.push('事業割合')
  if (lock === 'disposed' && changed.length > 0)
    throw new Error(
      `手放した資産の${changed.join('・')}は変えられません。先に除却・売却を取り消してください`,
    )
  if (lock === 'closed' && changed.length > 0)
    throw new Error(`締めた年度で償却しているので、${changed.join('・')}は変えられません`)
  const bought = changed.filter((term) => PURCHASE_TERMS.includes(term))
  const boughtIn = bought.length > 0 ? closedPurchaseYear(db, before) : null
  if (boughtIn !== null)
    throw new Error(
      `買った仕訳が締めた${boughtIn}年度にあるので、${bought.join('・')}は変えられません`,
    )
  checkColumns(db, columns, input, before)
  db.update(fixedAssets)
    .set({ ...columns, updatedAt: new Date().toISOString() })
    .where(eq(fixedAssets.id, id))
    .run()
}

/** 台帳から消す。締めていない年度に入れた償却の仕訳と、台帳に入れたときに作った受け入れの仕訳も一緒に消える。 */
export function deleteFixedAsset(db: DataDb, id: number): void {
  const asset = requireAssetRow(db, id)
  const lock = lockOf(db, asset, assetYears(db, asset)?.closed ?? false)
  if (lock === 'closed')
    throw new Error(
      '締めた年度で償却しているので消せません。もう使っていないなら、除却か売却を記録してください',
    )
  if (lock === 'disposed') throw new Error('先に除却・売却を取り消してください')
  const intake = intakeEntryOf(db, asset)
  db.transaction((tx) => {
    if (intake !== null) deleteEntry(db, intake, '固定資産台帳から消したため')
    const entries = tx
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(
        and(eq(journalEntries.source, 'depreciation'), eq(journalEntries.sourceRef, String(id))),
      )
      .all()
      .map((e) => e.id)
    tx.delete(depreciationEntries).where(eq(depreciationEntries.fixedAssetId, id)).run()
    removeEntries(tx, entries, '固定資産台帳から消したため')
    tx.delete(fixedAssets).where(eq(fixedAssets.id, id)).run()
  })
}

/** 任意償却の資産で、その年に償却する額を決める。 */
export function setChosenAmount(db: DataDb, id: number, year: number, amount: number): void {
  const asset = requireAssetRow(db, id)
  if (asset.depreciationMethod !== 'voluntary')
    throw new Error('償却する額を決められるのは、任意償却の資産だけです')
  if (asset.retiredDate)
    throw new Error('手放した資産の償却する額は変えられません。先に除却・売却を取り消してください')
  const rest = openingOf(asset, assetYears(db, asset)?.years ?? [], year)
  requireInteger(
    amount,
    `償却する額は、0円から残りの${rest.toLocaleString('ja-JP')}円までで入れてください`,
    0,
    rest,
  )
  const { [year]: _, ...others } = asset.chosenAmounts
  db.update(fixedAssets)
    .set({
      chosenAmounts: amount === 0 ? others : { ...others, [year]: amount },
      updatedAt: new Date().toISOString(),
    })
    .where(eq(fixedAssets.id, id))
    .run()
}

/** 購入の仕訳を台帳の資産に結び付ける。経費などの科目に入れてあれば、資産の科目に直す。 */
export function linkPurchase(db: DataDb, id: number, { entryId, lineNo }: AssetPurchase): void {
  const asset = requireAssetRow(db, id)
  const entry = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).all()[0]
  const lines = db
    .select()
    .from(journalLines)
    .where(eq(journalLines.entryId, entryId))
    .orderBy(asc(journalLines.lineNo))
    .all()
  const line = lines.find((l) => l.lineNo === lineNo)
  if (!entry || line?.side !== 'debit') throw new Error('購入の仕訳が見つかりません')
  if (asset.accountId === null) throw new Error('先に勘定科目を選んでください')
  const { accountId } = asset
  db.transaction(() => {
    if (line.accountId !== accountId) {
      updateEntry(db, entryId, {
        entryDate: entry.entryDate,
        description: entry.description,
        memo: entry.memo,
        slipNo: entry.slipNo,
        note: `固定資産台帳「${asset.name}」の取得価額にした`,
        lines: lines.map((l) => ({
          side: l.side as 'debit' | 'credit',
          accountId: l === line ? accountId : l.accountId,
          subAccountId: l === line ? null : l.subAccountId,
          counterpartyId: l.counterpartyId,
          departmentId: l.departmentId,
          taxCategoryId: l.taxCategoryId,
          taxAmount: l.taxAmount,
          amount: l.amount,
          description: l.description,
        })),
      })
    }
    db.update(fixedAssets).set({ purchaseEntryId: entryId }).where(eq(fixedAssets.id, id)).run()
  })
}

/**
 * 個人から事業に受け入れる仕訳（事業主借）。個人のお金で買った物は買った日に買った額で、
 * 家で使っていた物は使い始めた日に未償却残高で入れる（こちらは仕入れではないので消費税の対象外）。
 */
function bookIntakeEntry(db: DataDb, id: number, privateUse: boolean): void {
  const asset = requireAssetRow(db, id)
  const amount = privateUse ? (asset.openingBookValue ?? 0) : asset.acquisitionCost
  const taxCategoryId = privateUse ? requireTaxCategoryId(db, 'OUT') : undefined
  const entryId = createManualEntry(db, {
    entryDate: (privateUse ? serviceStartOf(asset) : asset.acquiredDate) ?? '',
    description: privateUse
      ? `家で使っていた物を事業用に ${asset.name}`
      : `${asset.name}（個人のお金で払った分）`,
    lines: [
      { side: 'debit', accountId: asset.accountId ?? 0, amount, taxCategoryId },
      { side: 'credit', accountId: requireAccountIdByName(db, OWNER_PAID), amount, taxCategoryId },
    ],
  })
  db.update(journalEntries)
    .set({ sourceRef: intakeRef(id) })
    .where(eq(journalEntries.id, entryId))
    .run()
  db.update(fixedAssets).set({ purchaseEntryId: entryId }).where(eq(fixedAssets.id, id)).run()
}

const intakeRef = (assetId: number): string => `asset:${assetId}`

/** 台帳に入れたときに一緒に作った、受け入れの仕訳。 */
function intakeEntryOf(db: DataDb, { id, purchaseEntryId }: AssetRow): number | null {
  if (purchaseEntryId === null) return null
  const own = and(
    eq(journalEntries.id, purchaseEntryId),
    eq(journalEntries.sourceRef, intakeRef(id)),
  )
  return db.select({ id: journalEntries.id }).from(journalEntries).where(own).all()[0]?.id ?? null
}
