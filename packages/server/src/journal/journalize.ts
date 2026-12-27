import type { JournalizeSummary } from '@kanean/shared'
export type { JournalizeSummary }
import { SUSPENSE_ACCOUNT } from '../import/precondition.js'
import { and, eq } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { openFiscalYears, requireOpenYearOn } from '../db/lookups.js'
import { importBatches, rawTransactions, subAccounts, accounts } from '../db/data/schema.js'
import { counterGuesser, proposalJson, type Guesser } from './counterAccount.js'
import { createTwoLineDraftEntry } from './draftEntry.js'
import { lineTaxResolver, type LineTaxResolver } from './lineTax.js'
import { isEcRaw, journalizeEcRow } from '../import/ecImport.js'
import { isBankSkillRaw, journalizeBankRow } from '../import/bankImport.js'
import { isReceiptRaw, journalizeReceiptRow } from '../import/receiptImport.js'
import { moveAttachments } from '../attachments/service.js'
import { isInFiscalPeriod } from './fiscalPeriod.js'

/**
 * 取込明細（raw_transactions）→ draft 仕訳（journal_entries）。data-model §2.8/§2.9。
 * - 取込元口座（account_ref → linked_account_ref の補助科目）を相手の片側に置く。
 * - もう片側は推測した相手科目（journal/counterAccount）。推測できなければ「未確定勘定」（確認画面で選ぶ）。
 * - direction: 入金=源泉口座を借方 / 出金=貸方（資産口座の増減）。未払金(カード)も out→貸方で整合。
 * 元帳・試算表・決算は confirmed のみ集計（D-10）。ここでは draft を作る。
 */

interface SourceAccount {
  accountId: number
  subAccountId: number | null
}

/** account_ref（取込元口座識別子）→ 補助科目とその親勘定科目。 */
export function resolveSourceAccount(db: DataDb, accountRef: string): SourceAccount {
  const sub = db
    .select()
    .from(subAccounts)
    .where(eq(subAccounts.linkedAccountRef, accountRef))
    .all()[0]
  if (!sub) {
    throw new Error(
      `account_ref "${accountRef}" に対応する補助科目が未設定（linked_account_ref を設定してください）`,
    )
  }
  return { accountId: sub.accountId, subAccountId: sub.id }
}

function suspenseAccountId(db: DataDb): number {
  const acc = db.select().from(accounts).where(eq(accounts.name, SUSPENSE_ACCOUNT)).all()[0]
  if (!acc) throw new Error('未確定勘定が見つかりません（シード未投入）')
  return acc.id
}

type RawRow = typeof rawTransactions.$inferSelect

/** 1バッチ分の仕訳化に共通な文脈（口座・推測器・税区分）。バッチ単位で1回だけ構築する。 */
interface JournalizeContext {
  source: SourceAccount
  suspense: number
  guess: Guesser
  tax: LineTaxResolver
}

function buildContext(db: DataDb, batch: typeof importBatches.$inferSelect): JournalizeContext {
  if (!batch.accountRef) throw new Error(`batch ${batch.id} に account_ref がありません`)
  return {
    source: resolveSourceAccount(db, batch.accountRef),
    suspense: suspenseAccountId(db),
    guess: counterGuesser(db, batch.sourceType, batch.accountRef),
    tax: lineTaxResolver(db),
  }
}

/** 1件の pending 明細を draft 仕訳化する（バッチ・復帰の双方で共有）。 */
function journalizeRow(db: DataDb, raw: RawRow, ctx: JournalizeContext): void {
  // 会計期間ゲート。entry_date に raw.txn_date をそのまま置くため、範囲外なら自分の会計年度の
  // 外に立つ仕訳ができてしまう（試算表には載るが推移表からは落ちる）。呼出側ではなくここで弾く。
  const fiscalYear = requireOpenYearOn(db, raw.txnDate, '取込明細の日付')

  const direction = raw.direction as 'in' | 'out'
  const guess = ctx.guess({ ...raw, direction })
  const counterAccountId = guess?.accountId ?? ctx.suspense
  const counterSub = guess?.subAccountId ?? null

  // 相手行の税区分（推測に付いていればそれ・無ければ科目/補助の既定）と税額（税込内税逆算）。
  const counterResolved = ctx.tax({
    accountId: counterAccountId,
    subAccountId: counterSub,
    suggestedTaxCategoryId: guess?.taxCategoryId,
    amount: raw.amount,
    date: raw.txnDate,
  })

  // 取込元口座（資産/負債）の税区分も既定で解決（通常は対象外）。手入力経路と表現を揃える。
  const sourceResolved = ctx.tax({
    accountId: ctx.source.accountId,
    subAccountId: ctx.source.subAccountId,
    amount: raw.amount,
    date: raw.txnDate,
  })

  // 資産口座の増減: 入金→借方 / 出金→貸方。相手は反対側。
  const sourceSide = direction === 'in' ? 'debit' : 'credit'
  const counterSide = direction === 'in' ? 'credit' : 'debit'

  const entryId = createTwoLineDraftEntry(
    db,
    {
      fiscalYearId: fiscalYear.id,
      entryDate: raw.txnDate,
      description: raw.description,
      source: guess?.source ?? 'import',
      sourceRef: String(raw.id),
    },
    {
      side: sourceSide,
      accountId: ctx.source.accountId,
      subAccountId: ctx.source.subAccountId,
      tax: sourceResolved,
      amount: raw.amount,
    },
    {
      side: counterSide,
      accountId: counterAccountId,
      subAccountId: counterSub,
      tax: counterResolved,
      amount: raw.amount,
    },
  )

  db.update(rawTransactions)
    .set({
      status: 'journalized',
      journalEntryId: entryId,
      // 相手科目を推測できた場合に記録（未確定勘定のみ null）。
      suggestedAccountId: guess?.accountId ?? null,
      suggestedSubAccountId: counterSub,
      suggestedTaxCategoryId: counterResolved.taxCategoryId,
      proposalJson: guess && proposalJson(guess),
    })
    .where(eq(rawTransactions.id, raw.id))
    .run()
}

/** 取込バッチの pending 明細を draft 仕訳化する。 */
export function journalizeBatch(db: DataDb, batchId: number): JournalizeSummary {
  const batch = db.select().from(importBatches).where(eq(importBatches.id, batchId)).all()[0]
  if (!batch) throw new Error(`import batch ${batchId} が見つかりません`)
  if (!batch.accountRef) throw new Error(`batch ${batchId} に account_ref がありません`)

  const ctx = buildContext(db, batch)
  const pending = db
    .select()
    .from(rawTransactions)
    .where(and(eq(rawTransactions.batchId, batchId), eq(rawTransactions.status, 'pending')))
    .all()

  // 会計期間ゲートはループの前に当てる。1件の期間外で全体を落とさず、件数で可視化する。
  const open = openFiscalYears(db)
  const inPeriod = pending.filter((raw) => open.some((y) => isInFiscalPeriod(y, raw.txnDate)))
  // まとめて1回で書き込む（1件ずつだと、数千行の明細で待たせる）。
  db.transaction(() => inPeriod.forEach((raw) => journalizeRow(db, raw, ctx)))
  return { drafted: inPeriod.length, skippedOutOfPeriod: pending.length - inPeriod.length }
}

/**
 * 単一の pending 明細を draft 仕訳化する（除外からの復帰や、仕訳を消した明細から作り直す経路。import/rawStatus）。
 * 前の仕訳に付いていた証憑は、新しい仕訳へ引き継ぐ。
 */
export function journalizeRawById(db: DataDb, rawId: number): void {
  const raw = db.select().from(rawTransactions).where(eq(rawTransactions.id, rawId)).all()[0]
  if (!raw) throw new Error(`取込明細 ${rawId} が見つかりません`)
  if (raw.status !== 'pending') throw new Error('未仕訳(pending)の明細のみ仕訳化できます')
  db.transaction(() => {
    journalizeByTrack(db, raw)
    const { journalEntryId } = db
      .select({ journalEntryId: rawTransactions.journalEntryId })
      .from(rawTransactions)
      .where(eq(rawTransactions.id, rawId))
      .all()[0]
    if (journalEntryId !== null)
      moveAttachments(
        db,
        { type: 'raw_transaction', id: rawId },
        { type: 'journal_entry', id: journalEntryId },
      )
  })
}

/** スキルで取り込んだ明細とレシートは、取り込んだときと同じく raw_payload の仕訳候補から作る（§7.1）。 */
function journalizeByTrack(db: DataDb, raw: RawRow): void {
  if (isReceiptRaw(raw)) journalizeReceiptRow(db, raw)
  else if (isEcRaw(db, raw)) journalizeEcRow(db, raw)
  else if (isBankSkillRaw(raw)) journalizeBankRow(db, raw)
  else {
    const batch = db.select().from(importBatches).where(eq(importBatches.id, raw.batchId)).all()[0]
    if (!batch) throw new Error(`import batch ${raw.batchId} が見つかりません`)
    journalizeRow(db, raw, buildContext(db, batch))
  }
}
