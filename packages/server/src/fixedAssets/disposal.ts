import { and, eq, inArray } from 'drizzle-orm'
import {
  applyRate,
  yen,
  type DisposalInput,
  type DisposalKind,
  type DisposalPreview,
  type Yen,
  isYen,
} from '@kanean/shared'
import type { DataDb, DataTx } from '../db/router.js'
import { removeEntries } from '../journal/audit.js'
import { bookEntry, type ClosingEntry, type ClosingLine } from '../closing/entries.js'
import {
  openFiscalYears,
  requireAccountIdByName,
  requireOpenYearOn,
  requireTaxCategoryId,
  type FiscalYearRow,
} from '../db/lookups.js'
import {
  accounts,
  depreciationEntries,
  fixedAssets,
  journalEntries,
  subAccounts,
  taxCategories,
} from '../db/data/schema.js'
import { resolveLineTax } from '../journal/lineTax.js'
import { taxProfileOn } from '../taxreturn/profile.js'
import {
  ACCUMULATED,
  assetAccounts,
  OWNER_DRAW,
  OWNER_PAID,
  recordMethodOf,
  writesOffDirectly,
} from './accounts.js'
import { depreciationLines, recordYear } from './posting.js'
import {
  assetYears,
  bookValueAtDisposal,
  isPrivateUse,
  keepsDepreciating,
  requireAssetRow,
  requireDate,
  yearOf,
  type AssetRow,
} from './rows.js'

/**
 * 固定資産の除却と売却（depreciation-spec §7）。
 *
 * 手放した月までの償却を先に入れ、残った帳簿価額を帳簿から外す。
 * - 除却: 事業分は固定資産除却損、家事分は事業主貸。
 * - 売却: もうけは事業の収入ではなく譲渡所得なので、帳簿価額は事業主貸、代金は事業主借に入れる。
 *   代金のうち事業分は消費税の課税売上（簡易課税では第4種）。
 * - 一括償却資産: 手放しても3年の償却を続け、損も帳簿価額も出さない。売った代金は事業の収入（雑収入）になる。
 */

const LOSS = '固定資産除却損'
const MISC_INCOME = '雑収入'
const SOURCES: Record<DisposalKind, string> = { retirement: 'retirement', sale: 'sale' }
const LABELS: Record<DisposalKind, string> = { retirement: '除却', sale: '売却' }

interface DisposalPlan {
  fiscalYear: FiscalYearRow
  current: DisposalPreview['current']
  bookValue: Yen
  gain: Yen | null
  /** 手放した月までの償却。 */
  depreciation: ClosingEntry | null
  /** 帳簿から外す仕訳と、代金の仕訳。 */
  entries: ClosingEntry[]
}

function planDisposal(db: DataDb, asset: AssetRow, input: DisposalInput): DisposalPlan {
  const { kind } = input
  /** 礼金・権利金などは物ではないので、借りるのをやめたときに残りを落とす。 */
  const prepaid =
    asset.accountId !== null && assetAccounts(db).get(asset.accountId)?.kind === 'prepaid'
  const label = prepaid ? '解約' : LABELS[kind]
  if (!(kind in LABELS)) throw new Error('除却か売却かを選んでください')
  if (asset.retiredDate)
    throw new Error(asset.status === 'sold' ? '既に売却した資産です' : '既に除却した資産です')
  const date = requireDate(input.date, `${label}した日`)
  const fiscalYear = requireOpenYearOn(db, date, `${label}した日`)
  if (asset.acquiredDate && date < asset.acquiredDate)
    throw new Error(`${label}した日が、取得日より前になっています`)
  if (kind === 'sale') {
    if (prepaid)
      throw new Error(
        '礼金・権利金などは、売却を記録できません。借りるのをやめたら、解約を記録してください',
      )
    if (!isYen(input.price) || input.price <= 0)
      throw new Error('売った代金を入れてください（代金が無ければ除却にします）')
    if (input.accountId == null) throw new Error('代金を受け取った先を選んでください')
  }

  const gone: AssetRow = {
    ...asset,
    retiredDate: date,
    status: kind === 'sale' ? 'sold' : 'retired',
    salePrice: kind === 'sale' ? (input.price ?? null) : null,
  }
  const schedule = assetYears(db, gone)
  if (!schedule)
    throw new Error('償却を計算できない資産です。先に耐用年数と償却のしかたを直してください')
  const current = schedule.years.find((y) => y.year === yearOf(date)) ?? null
  const bookValue = yen(bookValueAtDisposal(gone, schedule.years))
  const proceeds = kind === 'sale' ? [proceedsEntry(db, asset, input)] : []
  if (keepsDepreciating(asset))
    return { fiscalYear, current, bookValue, gain: null, depreciation: null, entries: proceeds }
  if (asset.accountId === null) throw new Error('先に、台帳で勘定科目を選んでください')

  const direct = writesOffDirectly(asset, assetAccounts(db), recordMethodOf(db))
  return {
    fiscalYear,
    current,
    bookValue,
    gain: kind === 'sale' ? yen((input.price ?? 0) - bookValue) : null,
    depreciation:
      current && current.depreciationAmount > 0
        ? {
            ref: String(asset.id),
            description: `減価償却（${Number(date.slice(5, 7))}月に${label}） ${asset.name}`,
            lines: depreciationLines(
              db,
              current,
              direct ? asset.accountId : requireAccountIdByName(db, ACCUMULATED),
            ),
          }
        : null,
    entries: [
      ...writeOffEntry(
        db,
        asset,
        kind,
        bookValue,
        direct,
        prepaid ? '解約による償却' : `固定資産の${label}`,
      ),
      ...proceeds,
    ],
  }
}

/** 資産を帳簿から外す仕訳。帳簿に何も残っていなければ要らない。 */
function writeOffEntry(
  db: DataDb,
  asset: AssetRow,
  kind: DisposalKind,
  bookValue: Yen,
  direct: boolean,
  title: string,
): ClosingEntry[] {
  const onBooks = direct ? bookValue : grossOf(asset)
  const household =
    kind === 'sale' ? bookValue : applyRate(bookValue, 100 - asset.businessUseRatio, 100, 'floor')
  const lines: ClosingLine[] = [
    {
      side: 'debit',
      accountId: requireAccountIdByName(db, ACCUMULATED),
      amount: onBooks - bookValue,
    },
    { side: 'debit', accountId: requireAccountIdByName(db, LOSS), amount: bookValue - household },
    { side: 'debit', accountId: requireAccountIdByName(db, OWNER_DRAW), amount: household },
    { side: 'credit', accountId: asset.accountId ?? 0, amount: onBooks },
  ]
  const used = lines.filter((l) => l.amount > 0)
  return used.length === 0
    ? []
    : [{ ref: String(asset.id), description: `${title} ${asset.name}`, lines: used }]
}

/** 間接法で、資産の科目に載せてある額。家で使っていた物は、受け入れたときの未償却残高。 */
export const grossOf = (asset: AssetRow): number =>
  isPrivateUse(asset) && asset.openingBookValue !== null
    ? asset.openingBookValue
    : asset.acquisitionCost

/** 売った代金。事業で使っていた割合だけが、消費税の課税売上になる（消費税法基本通達10-1-19）。 */
function proceedsEntry(
  db: DataDb,
  asset: AssetRow,
  { price, accountId, subAccountId, date }: DisposalInput,
): ClosingEntry {
  const total = yen(price ?? 0)
  const household = applyRate(total, 100 - asset.businessUseRatio, 100, 'floor')
  const simplified = taxProfileOn(db, date)?.taxMethod === 'simplified'
  const ownerPaid = requireAccountIdByName(db, OWNER_PAID)
  const income = keepsDepreciating(asset) ? requireAccountIdByName(db, MISC_INCOME) : ownerPaid
  const taxed = (code: string, line: ClosingLine): ClosingLine => ({
    ...line,
    ...resolveLineTax(db, { ...line, taxCategoryId: requireTaxCategoryId(db, code), date }),
  })
  const lines = [
    taxed('OUT', {
      side: 'debit',
      accountId: accountId ?? 0,
      subAccountId: subAccountId ?? null,
      amount: total,
    }),
    taxed(simplified ? 'SALE_10_C4' : 'SALE_10', {
      side: 'credit',
      accountId: income,
      amount: total - household,
    }),
    taxed('OUT', { side: 'credit', accountId: ownerPaid, amount: household }),
  ]
  return {
    ref: String(asset.id),
    description: `${asset.name} 売却代金`,
    lines: lines.filter((l) => l.amount > 0),
  }
}

/** 記録する前に、入る仕訳と帳簿価額を見せる。 */
export function previewDisposal(db: DataDb, id: number, input: DisposalInput): DisposalPreview {
  const asset = requireAssetRow(db, id)
  const { current, bookValue, gain, depreciation, entries } = planDisposal(db, asset, input)
  const accountName = new Map(
    db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .all()
      .map((a) => [a.id, a.name]),
  )
  const subName = new Map(
    db
      .select({ id: subAccounts.id, name: subAccounts.name })
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s.name]),
  )
  const taxes = new Map(
    db
      .select()
      .from(taxCategories)
      .all()
      .map((t) => [t.id, t]),
  )
  const taxLabel = (id: number | null | undefined) => {
    const tax = id == null ? undefined : taxes.get(id)
    return tax?.taxability === 'taxable' ? tax.label : null
  }
  const exempt = taxProfileOn(db, input.date)?.taxMethod === 'exempt'
  const sold = entries.flatMap((e) => e.lines).find((l) => taxLabel(l.taxCategoryId) !== null)
  return {
    current,
    bookValue,
    gain,
    taxable:
      exempt || !sold
        ? null
        : { amount: yen(sold.amount), label: taxLabel(sold.taxCategoryId) ?? '' },
    entries: [...(depreciation ? [depreciation] : []), ...entries].map((e) => ({
      description: e.description,
      lines: e.lines.map((l) => ({
        side: l.side,
        accountName: accountName.get(l.accountId) ?? '',
        subAccountName: l.subAccountId == null ? null : (subName.get(l.subAccountId) ?? null),
        amount: yen(l.amount),
        taxLabel: taxLabel(l.taxCategoryId),
      })),
    })),
  }
}

/** 除却・売却を記録する。先に入れてあったこの年度の償却は、手放した月までの分に入れ替える。 */
export function disposeFixedAsset(db: DataDb, id: number, input: DisposalInput): void {
  const asset = requireAssetRow(db, id)
  const { fiscalYear, current, depreciation, entries } = planDisposal(db, asset, input)
  db.transaction((tx) => {
    const at = { fiscalYearId: fiscalYear.id, date: input.date, source: SOURCES[input.kind] }
    if (!keepsDepreciating(asset)) {
      removeAssetEntries(tx, asset.id, ['depreciation'], fiscalYear.id)
      tx.delete(depreciationEntries)
        .where(
          and(
            eq(depreciationEntries.fixedAssetId, asset.id),
            eq(depreciationEntries.fiscalYearId, fiscalYear.id),
          ),
        )
        .run()
    }
    if (depreciation && current)
      recordYear(
        tx,
        {
          assetId: asset.id,
          fiscalYearId: fiscalYear.id,
          journalEntryId: bookEntry(tx, at, depreciation),
        },
        current,
      )
    for (const entry of entries) bookEntry(tx, at, entry)
    tx.update(fixedAssets)
      .set({
        status: input.kind === 'sale' ? 'sold' : 'retired',
        retiredDate: input.date,
        salePrice: input.kind === 'sale' ? input.price : null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(fixedAssets.id, asset.id))
      .run()
  })
}

/** 除却・売却を取り消し、入れた仕訳も消す。 */
export function undoDisposal(db: DataDb, id: number): void {
  const asset = requireAssetRow(db, id)
  const { retiredDate } = asset
  if (!retiredDate) throw new Error('除却も売却もしていない資産です')
  const fiscalYear = openFiscalYears(db).find(
    (y) => y.startDate <= retiredDate && retiredDate <= y.endDate,
  )
  if (!fiscalYear) throw new Error(`${yearOf(retiredDate)}年度は締めているので取り消せません`)
  db.transaction((tx) => {
    if (!keepsDepreciating(asset)) {
      tx.delete(depreciationEntries)
        .where(
          and(
            eq(depreciationEntries.fixedAssetId, id),
            eq(depreciationEntries.fiscalYearId, fiscalYear.id),
          ),
        )
        .run()
    }
    removeAssetEntries(tx, id, Object.values(SOURCES), fiscalYear.id)
    tx.update(fixedAssets)
      .set({
        status: 'active',
        retiredDate: null,
        salePrice: null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(fixedAssets.id, id))
      .run()
  })
}

function removeAssetEntries(
  tx: DataTx,
  assetId: number,
  sources: string[],
  fiscalYearId: number,
): void {
  const ids = tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        inArray(journalEntries.source, sources),
        eq(journalEntries.sourceRef, String(assetId)),
        eq(journalEntries.fiscalYearId, fiscalYearId),
      ),
    )
    .all()
    .map((e) => e.id)
  tx.update(depreciationEntries)
    .set({ journalEntryId: null })
    .where(inArray(depreciationEntries.journalEntryId, ids))
    .run()
  removeEntries(tx, ids, '固定資産の記録を入れ直したため')
}
