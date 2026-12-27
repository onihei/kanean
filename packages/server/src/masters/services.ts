import {
  foldText,
  freeName,
  SERVICE_ACCOUNTS,
  type LinkedService,
  type ServiceKind,
} from '@kanean/shared'
export type { LinkedService }
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import {
  accounts,
  journalEntries,
  journalLines,
  rawTransactions,
  subAccounts,
} from '../db/data/schema.js'
import { openFiscalYears, requireAccountIdByName } from '../db/lookups.js'
import type { DataDb, DataTx } from '../db/router.js'
import { customFormatId, customSourceType } from '../import/types.js'
import { getCatalogEntry, serviceKind } from '../services/catalog.js'
import { createImportFormat, listImportFormats } from './importFormats.js'

/**
 * 明細を取り込む口座・カード（口座マスタ F-IMP-8）。
 * 実体は「import_source_type＝カタログ key か `format:{id}`、linked_account_ref＝自動採番の account_ref を持つ補助科目」。
 * 登録で補助科目を作り、取込→仕訳化（journalize）とサービス毎の確認（listDrafts subAccountId）に使う。
 * 前の会計ソフトから移した帳簿のように、その口座の補助科目がもうあれば、新しく作らずに続きにする（残高が2つに割れないように）。
 * 名前の変更と使用の停止は、補助科目の操作（masters/subAccounts.ts）で行う。
 */

export interface RegisterServiceInput {
  /** カタログの key。`format:{id}` なら、登録済みの読み方を使う2つ目以降の口座。 */
  serviceKey: string
  name?: string | null
  /** 続きにする補助科目。null なら新しく作る。省くと、同じ名前の補助科目があればその続きにする。 */
  subAccountId?: number | null
}

/** 口座を登録する。同じ銀行の口座をいくつでも登録できる。 */
export function registerService(
  db: DataDb,
  { serviceKey, name, subAccountId }: RegisterServiceInput,
): LinkedService {
  const entry = getCatalogEntry(serviceKey)
  if (entry)
    return serviceOf(
      db,
      addAccount(db, { serviceKey, kind: entry.kind, label: entry.label, name, subAccountId }),
    )
  const format = listImportFormats(db).find((f) => customSourceType(f.id) === serviceKey)
  const first = listServices(db, true).find((s) => s.serviceKey === serviceKey)
  if (!format || !first) throw new Error(`未対応の連携サービス: ${serviceKey}`)
  return serviceOf(
    db,
    addAccount(db, { serviceKey, kind: first.kind, label: format.name, name, subAccountId }),
  )
}

/**
 * アプリが読み方を持たない銀行・カードを、CSV の読み方と一緒に登録する。
 * institution は、名前の一覧から選んだ銀行・カード（shared/institutions.ts）。口座の呼び名を変えても、どこのカードかを忘れないように、読み方の名前にする。
 */
export function registerCsvService(
  db: DataDb,
  {
    name,
    kind,
    layout,
    institution,
    subAccountId,
  }: {
    name: string
    kind: Exclude<ServiceKind, 'ec'>
    layout: unknown
    institution?: string | null
    subAccountId?: number | null
  },
): LinkedService {
  const label = institution?.trim() || name.trim()
  const id = db.transaction((tx) =>
    addAccount(tx, {
      serviceKey: customSourceType(createImportFormat(tx, { name: label, layout })),
      kind,
      label,
      name,
      subAccountId,
    }),
  )
  return serviceOf(db, id)
}

const serviceOf = (db: DataDb, subAccountId: number): LinkedService =>
  listServices(db).find((s) => s.subAccountId === subAccountId)!

interface NewAccount extends RegisterServiceInput {
  kind: ServiceKind
  /** 名前を入れなかったときの呼び名。 */
  label: string
}

function addAccount(
  db: DataDb | DataTx,
  { serviceKey, kind, label, name: given, subAccountId }: NewAccount,
): number {
  const parents = SERVICE_ACCOUNTS[kind]
  const all = db
    .select({
      id: subAccounts.id,
      name: subAccounts.name,
      ref: subAccounts.linkedAccountRef,
      accountName: accounts.name,
      sortOrder: subAccounts.sortOrder,
    })
    .from(subAccounts)
    .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
    .all()
  const refs = new Set(all.map((s) => s.ref))
  let n = 1
  while (refs.has(`${serviceKey}-${n}`)) n++
  const now = new Date().toISOString()
  const link = {
    linkedAccountRef: `${serviceKey}-${n}`,
    importSourceType: serviceKey,
    isActive: true,
    updatedAt: now,
  }

  const siblings = all.filter((s) => s.accountName === parents[0])
  const named = (name: string) => siblings.find((s) => foldText(s.name) === foldText(name))
  const name = given?.trim() || label
  const existing =
    subAccountId === undefined
      ? named(name)
      : all.find((s) => s.id === subAccountId && parents.includes(s.accountName))
  if (subAccountId != null) {
    if (!existing) throw new Error(`選んだ補助科目が、${parents.join('・')}にありません`)
    if (existing.ref) throw new Error(`「${existing.name}」は、もう明細を取り込む口座です`)
  }
  if (existing && !existing.ref) {
    db.update(subAccounts).set(link).where(eq(subAccounts.id, existing.id)).run()
    return existing.id
  }
  if (given?.trim() && named(name))
    throw new Error(
      `「${name}」という口座は、${parents[0]}にもうあります。別の呼び名を付けてください`,
    )
  return db
    .insert(subAccounts)
    .values({
      ...link,
      accountId: requireAccountIdByName(db, parents[0]),
      name: freeName(
        name,
        siblings.map((s) => s.name),
      ),
      sortOrder: siblings.reduce((last, s) => Math.max(last, s.sortOrder), -1) + 1,
      createdAt: now,
    })
    .returning({ id: subAccounts.id })
    .get().id
}

/** 開いている年度の draft を取込元行(line_no=1)の補助科目で数えた map（サービス毎 draft 件数）。 */
function draftCountsBySubAccount(db: DataDb): Map<number, number> {
  const open = openFiscalYears(db).map((y) => y.id)
  const counts = new Map<number, number>()
  const lines = db
    .select({ subAccountId: journalLines.subAccountId })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        inArray(journalEntries.fiscalYearId, open),
        eq(journalEntries.status, 'draft'),
        eq(journalLines.lineNo, 1),
        isNotNull(journalLines.subAccountId),
      ),
    )
    .all()
  for (const l of lines) {
    if (l.subAccountId == null) continue
    counts.set(l.subAccountId, (counts.get(l.subAccountId) ?? 0) + 1)
  }
  return counts
}

/** 明細を取り込む口座の一覧と、口座ごとの確認待ちの件数。 */
export function listServices(db: DataDb, includeInactive = false): LinkedService[] {
  const rows = db
    .select({
      subAccountId: subAccounts.id,
      name: subAccounts.name,
      accountRef: subAccounts.linkedAccountRef,
      accountId: subAccounts.accountId,
      accountName: accounts.name,
      normalBalance: accounts.normalBalance,
      serviceKey: subAccounts.importSourceType,
      isActive: subAccounts.isActive,
    })
    .from(subAccounts)
    .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
    .where(
      and(
        isNotNull(subAccounts.linkedAccountRef),
        includeInactive ? undefined : eq(subAccounts.isActive, true),
      ),
    )
    .orderBy(asc(subAccounts.accountId), asc(subAccounts.sortOrder), asc(subAccounts.id))
    .all()

  const counts = draftCountsBySubAccount(db)
  const lastDates = new Map(
    db
      .select({
        ref: rawTransactions.accountRef,
        last: sql<string>`max(${rawTransactions.txnDate})`,
      })
      .from(rawTransactions)
      .groupBy(rawTransactions.accountRef)
      .all()
      .map((r) => [r.ref, r.last]),
  )
  const formats = new Map(listImportFormats(db).map((f) => [customSourceType(f.id), f.name]))
  return rows.map(({ normalBalance, ...r }) => {
    const entry = getCatalogEntry(r.serviceKey ?? '')
    return {
      ...r,
      serviceKey: r.serviceKey ?? '',
      accountRef: r.accountRef!,
      label: entry?.label ?? formats.get(r.serviceKey ?? '') ?? null,
      kind: serviceKind(r.serviceKey, normalBalance),
      csv: entry?.csv ?? customFormatId(r.serviceKey ?? '') !== null,
      draftCount: counts.get(r.subAccountId) ?? 0,
      lastTxnDate: lastDates.get(r.accountRef!) ?? null,
    }
  })
}
