import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import {
  foldSearch,
  MADE_ON,
  type EntryDetail,
  type EntryLineView,
  type EntryListPage,
  type EntryView,
  type ListEntriesFilter,
  type Side,
} from '@kanean/shared'

export type { EntryLineView, EntryListPage, EntryView, ListEntriesFilter }
import type { DataDb, DataTx } from '../db/router.js'
import { containsText, everyWord } from '../db/like.js'
import { requireAccountIdByName, requireOpenYearId, requireOpenYearOn } from '../db/lookups.js'
import { SUSPENSE_ACCOUNT } from '../import/precondition.js'
import { returnToRaws } from '../attachments/service.js'
import { snapshot, writeAudit } from './audit.js'
import {
  accounts,
  attachments,
  counterparties,
  departments,
  depreciationEntries,
  fixedAssets,
  documents,
  entryTags,
  importBatches,
  journalEntries,
  journalLines,
  mappingHistory,
  rawTransactions,
  subAccounts,
  taxCategories,
} from '../db/data/schema.js'
import { validateAndResolveLines, toLineValues, type ManualEntryLineInput } from './manualEntry.js'
import { recordMappingFromEntry } from './confirm.js'
import { resolveLineTax } from './lineTax.js'

/**
 * 確定済み仕訳の一覧・検索・編集・確定取消・削除（roadmap Phase1 F-JNL-5）。
 * すべての変更（編集 update / 確定取消 unconfirm / 削除 delete）は audit_logs に
 * before/after スナップショット付きで残す（電子帳簿保存法の訂正・削除履歴の土台）。
 *
 * 不変条件:
 * - 確定済みの仕訳も確定のまま直せるが、直す前後の内容を必ず監査ログに残す（痕跡なし改変の防止）。
 * - 編集・確定取消・削除は open 年度に限る（closed 年度は不可）。
 * - 削除は物理削除だが before スナップショットで原状を保持＝削除履歴を残す。
 */

type EntryRow = typeof journalEntries.$inferSelect

/** SQLite のバインド変数上限に触れないよう、IN 句に渡す id を分割する。 */
function chunked<T>(items: readonly T[], size = 500): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** 仕訳を明細（科目・補助科目・取引先・部門の名前つき）込みのビューへ整形する。明細はまとめて読む。 */
function toEntryViews(db: DataDb, entries: readonly EntryRow[]): EntryView[] {
  const linesOf = new Map<number, EntryLineView[]>()
  const attachmentsOf = new Map<number, number>()
  const payments = new Set<number>()
  for (const ids of chunked(entries.map((e) => e.id))) {
    const lines = db
      .select({
        entryId: journalLines.entryId,
        id: journalLines.id,
        lineNo: journalLines.lineNo,
        side: journalLines.side,
        accountId: journalLines.accountId,
        accountName: accounts.name,
        subAccountId: journalLines.subAccountId,
        subAccountName: subAccounts.name,
        counterpartyId: journalLines.counterpartyId,
        counterpartyName: counterparties.name,
        departmentId: journalLines.departmentId,
        departmentName: departments.name,
        taxCategoryId: journalLines.taxCategoryId,
        taxCategoryLabel: taxCategories.label,
        taxAmount: journalLines.taxAmount,
        amount: journalLines.amount,
        description: journalLines.description,
      })
      .from(journalLines)
      .innerJoin(accounts, eq(journalLines.accountId, accounts.id))
      .leftJoin(subAccounts, eq(journalLines.subAccountId, subAccounts.id))
      .leftJoin(counterparties, eq(journalLines.counterpartyId, counterparties.id))
      .leftJoin(departments, eq(journalLines.departmentId, departments.id))
      .leftJoin(taxCategories, eq(journalLines.taxCategoryId, taxCategories.id))
      .where(inArray(journalLines.entryId, ids))
      .orderBy(asc(journalLines.entryId), asc(journalLines.lineNo))
      .all()
    for (const { entryId, ...l } of lines) {
      const list = linesOf.get(entryId) ?? []
      list.push({ ...l, side: l.side as Side })
      linesOf.set(entryId, list)
    }
    const counts = db
      .select({ entryId: attachments.targetId, n: sql<number>`count(*)` })
      .from(attachments)
      .where(and(eq(attachments.targetType, 'journal_entry'), inArray(attachments.targetId, ids)))
      .groupBy(attachments.targetId)
      .all()
    for (const c of counts) attachmentsOf.set(c.entryId, c.n)
    for (const { id } of db
      .select({ id: documents.paymentEntryId })
      .from(documents)
      .where(inArray(documents.paymentEntryId, ids))
      .all())
      payments.add(id!)
  }

  return entries.map((e) => {
    const lines = linesOf.get(e.id) ?? []
    const total = (side: Side): number =>
      lines.reduce((sum, l) => (l.side === side ? sum + l.amount : sum), 0)
    return {
      id: e.id,
      fiscalYearId: e.fiscalYearId,
      entryDate: e.entryDate,
      description: e.description,
      memo: e.memo,
      slipNo: e.slipNo,
      source: e.source,
      status: e.status as 'draft' | 'confirmed',
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
      debitTotal: total('debit'),
      creditTotal: total('credit'),
      attachmentCount: attachmentsOf.get(e.id) ?? 0,
      payment: payments.has(e.id) && e.status === 'confirmed',
      lines,
    }
  })
}

/** 検索語1つの条件。文字は摘要・メモ・科目・補助科目・取引先の部分一致、数字なら金額と、帳簿に出している番号（No.）も見る。 */
function wordCondition(db: DataDb, q: string, number: number | null): SQL {
  const no = q.replace(/^no\.?/i, '')
  const slip = foldSearch(no)
  // 名前は、明細ごとにではなくマスタの側で1度だけ比べる。
  const lineHit = db
    .select({ id: journalLines.entryId })
    .from(journalLines)
    .where(
      or(
        inArray(
          journalLines.accountId,
          db.select({ id: accounts.id }).from(accounts).where(containsText(accounts.name, q)),
        ),
        inArray(
          journalLines.subAccountId,
          db
            .select({ id: subAccounts.id })
            .from(subAccounts)
            .where(containsText(subAccounts.name, q)),
        ),
        inArray(
          journalLines.counterpartyId,
          db
            .select({ id: counterparties.id })
            .from(counterparties)
            .where(containsText(counterparties.name, q)),
        ),
        number === null ? undefined : eq(journalLines.amount, number),
      ),
    )
  return or(
    containsText(journalEntries.description, q),
    containsText(journalEntries.memo, q),
    sql`fold(${journalEntries.slipNo}) in (${slip}, ${`no.${slip}`}, ${`no${slip}`})`,
    // 伝票番号を付けていない仕訳は、通し番号を No. として見せている。
    /^\d+$/.test(no)
      ? and(eq(journalEntries.id, Number(no)), sql`coalesce(${journalEntries.slipNo}, '') = ''`)
      : undefined,
    inArray(journalEntries.id, lineHit),
  )!
}

/** 絞り込みを SQL の条件にする。 */
function entryConditions(
  db: DataDb,
  fiscalYearId: number,
  filter: ListEntriesFilter,
): SQL | undefined {
  const status = filter.status ?? 'confirmed'
  const conds: (SQL | undefined)[] = [
    eq(journalEntries.fiscalYearId, fiscalYearId),
    status === 'all' ? undefined : eq(journalEntries.status, status),
    filter.source ? eq(journalEntries.source, filter.source) : undefined,
    filter.from ? gte(journalEntries.entryDate, filter.from) : undefined,
    filter.to ? lte(journalEntries.entryDate, filter.to) : undefined,
    filter.q ? everyWord(filter.q, (word, amount) => wordCondition(db, word, amount)) : undefined,
    filter.counterpartyId === 'none'
      ? notInArray(
          journalEntries.id,
          db
            .select({ id: journalLines.entryId })
            .from(journalLines)
            .where(isNotNull(journalLines.counterpartyId)),
        )
      : undefined,
  ]
  // 明細への条件は、同じ1行がすべてを満たすものを探す（科目 A の行の金額、のように読めるため）。
  const line = [
    filter.accountId != null ? eq(journalLines.accountId, filter.accountId) : undefined,
    filter.subAccountId != null ? eq(journalLines.subAccountId, filter.subAccountId) : undefined,
    typeof filter.counterpartyId === 'number'
      ? eq(journalLines.counterpartyId, filter.counterpartyId)
      : undefined,
    filter.taxCategoryId != null ? eq(journalLines.taxCategoryId, filter.taxCategoryId) : undefined,
    filter.amountMin != null ? gte(journalLines.amount, filter.amountMin) : undefined,
    filter.amountMax != null ? lte(journalLines.amount, filter.amountMax) : undefined,
  ].filter((c) => c !== undefined)
  // 仕訳ごとに明細を探すと（exists）、科目の索引をたどるときに件数の2乗の時間がかかる。
  if (line.length > 0)
    conds.push(
      inArray(
        journalEntries.id,
        db
          .select({ id: journalLines.entryId })
          .from(journalLines)
          .where(and(...line)),
      ),
    )
  return and(...conds)
}

/** 仕訳の一覧（1ページ分）と、絞り込み全体の件数・金額。 */
export function listEntriesPage(
  db: DataDb,
  fiscalYearId: number,
  filter: ListEntriesFilter = {},
): EntryListPage {
  const where = entryConditions(db, fiscalYearId, filter)
  const dir = filter.order === 'desc' ? desc : asc
  const order =
    filter.order === 'recent'
      ? [desc(journalEntries.id)]
      : [dir(journalEntries.entryDate), dir(journalEntries.id)]
  const rows = db
    .select()
    .from(journalEntries)
    .where(where)
    .orderBy(...order)
    .limit(filter.limit ?? -1)
    .offset(filter.offset ?? 0)
    .all()
  const { total } = db
    .select({ total: sql<number>`count(*)` })
    .from(journalEntries)
    .where(where)
    .all()[0]
  const { amountTotal } = db
    .select({ amountTotal: sql<number>`coalesce(sum(${journalLines.amount}), 0)` })
    .from(journalEntries)
    .innerJoin(
      journalLines,
      and(eq(journalLines.entryId, journalEntries.id), eq(journalLines.side, 'debit')),
    )
    .where(where)
    .all()[0]
  return { entries: toEntryViews(db, rows), total, amountTotal }
}

export function listEntries(
  db: DataDb,
  fiscalYearId: number,
  filter: ListEntriesFilter = {},
): EntryView[] {
  return listEntriesPage(db, fiscalYearId, filter).entries
}

/**
 * 入力の手本にする過去の仕訳。摘要に q を含む確定済みの仕訳を年度をまたいで新しい順に見て、
 * 摘要と科目の組が同じものは1件にまとめる（毎月の電気代が12件並ばないように）。
 */
export function recallEntries(db: DataDb, q: string, limit: number): EntryView[] {
  const recent = db
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.status, 'confirmed'), containsText(journalEntries.description, q)))
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.id))
    .limit(200)
    .all()
  const byShape = new Map<string, EntryView>()
  for (const e of toEntryViews(db, recent)) {
    const shape = JSON.stringify([
      e.description,
      e.lines.map((l) => [l.side, l.accountId, l.subAccountId]),
    ])
    if (!byShape.has(shape)) byShape.set(shape, e)
  }
  return [...byShape.values()].slice(0, limit)
}

/** 1仕訳の詳細。 */
export function getEntry(db: DataDb, entryId: number): EntryDetail {
  const e = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).all()[0]
  if (!e) throw new Error(`仕訳 ${entryId} が見つかりません`)
  const linked = db
    .select({ id: documents.id, docNo: documents.docNo, paymentEntryId: documents.paymentEntryId })
    .from(documents)
    .where(or(eq(documents.journalEntryId, entryId), eq(documents.paymentEntryId, entryId)))
    .orderBy(asc(documents.id))
    .all()
    .map(({ paymentEntryId, ...d }) => ({
      ...d,
      use: paymentEntryId === entryId ? ('payment' as const) : ('sale' as const),
    }))
  const ofAsset = ['depreciation', 'retirement', 'sale'].includes(e.source)
    ? eq(fixedAssets.id, Number(e.sourceRef))
    : eq(fixedAssets.purchaseEntryId, entryId)
  const assets = db
    .select({ id: fixedAssets.id, name: fixedAssets.name })
    .from(fixedAssets)
    .where(ofAsset)
    .orderBy(asc(fixedAssets.id))
    .all()
  return { ...toEntryViews(db, [e])[0], documents: linked, assets }
}

// --- 変更系（編集 / 確定取消 / 削除） --------------------------------------

/**
 * 仕訳帳から変えてよい仕訳か。ほかの画面の記録（資産の償却や売却・請求書の発行や入金など）から作った仕訳は、
 * その画面で直す。仕訳だけを変えると記録と食い違い、二重に入金したり、次の処理で元に戻ったりする。
 */
export function requireStandalone(db: DataDb, entryId: number): void {
  const entry = getEntry(db, entryId)
  const screen = MADE_ON[entry.source]?.label
  if (screen)
    throw new Error(
      `${screen}の画面で入れた仕訳です。直すときは、${screen}の画面で取り消すか、入れ直してください`,
    )
  const [doc] = entry.documents
  if (!doc || entry.status !== 'confirmed') return
  const [what, how] = doc.use === 'sale' ? ['売上', '下書きに戻して'] : ['入金', '入金を取り消して']
  throw new Error(
    `請求書${doc.docNo ? ` ${doc.docNo} ` : ''}の${what}の仕訳です。直すときは、請求書の画面で${how}ください`,
  )
}

/**
 * 確定時に学習した mapping_history を取り消す（hit_count 連動取消）。
 * 取込由来（raw_transactions 紐付き）の仕訳のみ対象。hit_count を1減算、0なら行削除。
 */
function reverseMappingLearning(db: DataDb | DataTx, entryId: number): void {
  const raw = db
    .select()
    .from(rawTransactions)
    .where(eq(rawTransactions.journalEntryId, entryId))
    .all()[0]
  if (!raw || !raw.description) return
  const batch = db.select().from(importBatches).where(eq(importBatches.id, raw.batchId)).all()[0]
  if (!batch) return
  const existing = db
    .select()
    .from(mappingHistory)
    .where(
      and(
        eq(mappingHistory.sourceType, batch.sourceType),
        eq(mappingHistory.pattern, raw.description),
      ),
    )
    .all()[0]
  if (!existing) return
  if (existing.hitCount <= 1) {
    db.delete(mappingHistory).where(eq(mappingHistory.id, existing.id)).run()
  } else {
    db.update(mappingHistory)
      .set({ hitCount: existing.hitCount - 1 })
      .where(eq(mappingHistory.id, existing.id))
      .run()
  }
}

export interface UpdateEntryInput {
  entryDate: string
  description?: string | null
  memo?: string | null
  slipNo?: string | null
  lines: ManualEntryLineInput[]
  /** 訂正理由（監査ログに残す）。 */
  note?: string | null
}

/**
 * 仕訳を編集（ヘッダ＋明細を差し替え）。明細は validateAndResolveLines で再検証
 * （貸借一致・期間ゲート・税区分再解決）。
 * 確定済みの仕訳は確定のまま直す。直す前後の内容は監査ログに残り、取込由来なら
 * 科目の学習も直したあとの科目で覚え直す。返すのは、変更の記録の id。
 */
export function updateEntry(db: DataDb, entryId: number, input: UpdateEntryInput): number {
  const entry = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).all()[0]
  if (!entry) throw new Error(`仕訳 ${entryId} が見つかりません`)
  requireOpenYearId(db, entry.fiscalYearId)
  // 取引日を直すと年度が変わることがある（年をまたぐ取込の日付違いなど）ので、年度も選び直す。
  const fy = requireOpenYearOn(db, input.entryDate ?? '', '取引日')
  const resolved = validateAndResolveLines(db, fy, input.entryDate, input.lines)

  const confirmed = entry.status === 'confirmed'
  const before = snapshot(db, entryId)
  const now = new Date().toISOString()
  db.transaction((tx) => {
    if (confirmed) reverseMappingLearning(tx, entryId)
    tx.update(journalEntries)
      .set({
        fiscalYearId: fy.id,
        entryDate: input.entryDate,
        description: input.description ?? null,
        memo: input.memo ?? null,
        slipNo: input.slipNo ?? null,
        updatedAt: now,
      })
      .where(eq(journalEntries.id, entryId))
      .run()
    tx.delete(journalLines).where(eq(journalLines.entryId, entryId)).run()
    tx.insert(journalLines)
      .values(toLineValues(entryId, input.lines, resolved))
      .run()
    if (confirmed) recordMappingFromEntry(tx, entryId)
  })
  const after = snapshot(db, entryId)
  return writeAudit(db, { targetId: entryId, action: 'update', before, after, note: input.note })
}

/**
 * 確定取消（confirmed → draft）。学習を取り消し、監査ログを残す。
 * asImported なら、確定のときに分けた科目もやめ、取り込んだときの2行に戻す（確認の一覧の「元に戻す」）。
 */
export function unconfirmEntry(
  db: DataDb,
  entryId: number,
  note?: string | null,
  { asImported = false } = {},
): void {
  const entry = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).all()[0]
  if (!entry) throw new Error(`仕訳 ${entryId} が見つかりません`)
  if (entry.status !== 'confirmed') throw new Error('確定済みの仕訳のみ確定取消できます')
  requireOpenYearId(db, entry.fiscalYearId)

  const before = snapshot(db, entryId)
  const now = new Date().toISOString()
  db.transaction((tx) => {
    tx.update(journalEntries)
      .set({ status: 'draft', updatedAt: now })
      .where(eq(journalEntries.id, entryId))
      .run()
    reverseMappingLearning(tx, entryId)
    if (reopenInvoices(tx, entryId) > 0 || asImported)
      restoreImportedLines(tx, entryId, entry.entryDate)
  })
  const after = snapshot(db, entryId)
  writeAudit(db, { targetId: entryId, action: 'unconfirm', before, after, note })
}

/** 入金の仕訳が無くなった（下書きに戻った）請求書を、入金待ちに戻す。戻した枚数を返す。 */
export function reopenInvoices(db: DataDb | DataTx, paymentEntryId: number): number {
  return db
    .update(documents)
    .set({ paymentEntryId: null, status: 'issued', updatedAt: new Date().toISOString() })
    .where(eq(documents.paymentEntryId, paymentEntryId))
    .run().changes
}

/** 確定のときに入れ替えた相手の行（請求書ごとの売掛金・分けた科目）と摘要をやめ、取り込んだときの2行と摘要に戻す。 */
function restoreImportedLines(tx: DataTx, entryId: number, date: string): void {
  const raw = tx
    .select()
    .from(rawTransactions)
    .where(eq(rawTransactions.journalEntryId, entryId))
    .all()[0]
  const [own, ...rest] = tx
    .select()
    .from(journalLines)
    .where(eq(journalLines.entryId, entryId))
    .orderBy(asc(journalLines.lineNo))
    .all()
  if (!raw || rest.length === 0) return
  const counter = {
    accountId: raw.suggestedAccountId ?? requireAccountIdByName(tx, SUSPENSE_ACCOUNT),
    subAccountId: raw.suggestedSubAccountId,
  }
  tx.update(journalEntries)
    .set({ description: raw.description })
    .where(eq(journalEntries.id, entryId))
    .run()
  tx.delete(journalLines)
    .where(and(eq(journalLines.entryId, entryId), ne(journalLines.id, own.id)))
    .run()
  tx.insert(journalLines)
    .values({
      entryId,
      lineNo: 2,
      side: own.side === 'debit' ? 'credit' : 'debit',
      ...counter,
      ...resolveLineTax(tx, { ...counter, amount: own.amount, date }),
      amount: own.amount,
      prorationApplied: false,
    })
    .run()
}

/**
 * 仕訳を削除（物理削除）。before スナップショットで原状を監査ログに残す。
 * - 取込由来の明細（raw_transactions）は pending に戻し再仕訳可能にする（FK 解除も兼ねる）。証憑は明細に預ける。
 * - 償却・帳票からの参照（journal_entry_id）も解除してから削除。
 * - 確定済みなら学習を取り消す。
 */
export function deleteEntry(db: DataDb, entryId: number, note?: string | null): void {
  const entry = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).all()[0]
  if (!entry) throw new Error(`仕訳 ${entryId} が見つかりません`)
  requireOpenYearId(db, entry.fiscalYearId)

  const before = snapshot(db, entryId)
  db.transaction((tx) => {
    if (entry.status === 'confirmed') reverseMappingLearning(db, entryId)
    const raws = tx
      .select({ id: rawTransactions.id })
      .from(rawTransactions)
      .where(eq(rawTransactions.journalEntryId, entryId))
      .orderBy(asc(rawTransactions.id))
      .all()
    returnToRaws(
      tx,
      entryId,
      raws.map((r) => r.id),
    )
    // 取込明細を pending に戻す（FK 解除＋再仕訳可能化）。決済リンク（口座間振替）も解除し、
    // 振替 entry を削除した時に settlement_raw_id が相互に宙吊りで残らないようにする（名寄せ整合の維持）。
    tx.update(rawTransactions)
      .set({ status: 'pending', journalEntryId: null, settlementRawId: null })
      .where(eq(rawTransactions.journalEntryId, entryId))
      .run()
    // 他テーブルからの参照を解除（FK 制約回避）。
    tx.update(depreciationEntries)
      .set({ journalEntryId: null })
      .where(eq(depreciationEntries.journalEntryId, entryId))
      .run()
    tx.update(fixedAssets)
      .set({ purchaseEntryId: null })
      .where(eq(fixedAssets.purchaseEntryId, entryId))
      .run()
    // 請求書等は起票仕訳の削除で未起票(draft)へ戻す（status と journalEntryId の整合を保つ。slice9）。
    tx.update(documents)
      .set({ journalEntryId: null, status: 'draft', updatedAt: new Date().toISOString() })
      .where(eq(documents.journalEntryId, entryId))
      .run()
    reopenInvoices(tx, entryId)
    // 付与済みタグ（entry_tags）は FK で entry を縛るため先に外す。
    tx.delete(entryTags).where(eq(entryTags.entryId, entryId)).run()
    tx.delete(journalLines).where(eq(journalLines.entryId, entryId)).run()
    tx.delete(journalEntries).where(eq(journalEntries.id, entryId)).run()
    writeAudit(tx, { targetId: entryId, action: 'delete', before, after: null, note })
  })
}
