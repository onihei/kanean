import { isYen } from '@kanean/shared'
import { asc, desc, eq, isNotNull, max, min } from 'drizzle-orm'
import type {
  DraftView,
  Rule,
  RuleCondition,
  RuleInput,
  RulePreview,
  RulePreviewInput,
} from '@kanean/shared'
import { getByIdOrThrow, setActiveById, trimToNull } from '../db/crudHelpers.js'
import {
  accounts,
  autoJournalRules,
  rawTransactions,
  subAccounts,
  taxCategories,
} from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { resolveCounters } from '../reports/ledgers.js'
import { foldBankText } from './bankText.js'
import { ruleReason } from './counterAccount.js'
import { setGuess, untouchedDrafts } from './reguess.js'
import { firstRule, ruleMatcher, type RawLike } from './suggest.js'

/**
 * 自動仕訳ルール（data-model §2.9.1）。取込明細の相手科目を、利用者が決めた条件で決める。
 * 上から順に当てはめ、最初に合ったものを使う。当てはめる処理は suggest.ts。
 * 設定データで他の表から参照されないので、削除は物理削除。一時的に止めるときは is_active。
 */

const TEXT_MATCHES = ['contains', 'equals', 'regex'] as const
const DIRECTIONS = ['in', 'out', 'any'] as const
const EXAMPLES = 8

/** 条件を検証して、列の値へ整える。 */
function checkCondition(db: DataDb, input: RuleCondition): RuleCondition {
  const { matchOp, direction } = input
  if (!TEXT_MATCHES.includes(matchOp) || !DIRECTIONS.includes(direction))
    throw new Error('条件の指定が正しくありません')
  const matchValue = (input.matchValue ?? '').trim()
  if (matchOp === 'regex') {
    try {
      new RegExp(matchValue)
    } catch {
      throw new Error('正規表現の書き方が正しくありません')
    }
  } else if (matchValue !== '' && foldBankText(matchValue) === '')
    throw new Error('摘要の条件には、記号や空白のほかの文字も入れてください')

  const amountMin = input.amountMin ?? null
  const amountMax = input.amountMax ?? null
  if ([amountMin, amountMax].some((n) => n !== null && (!isYen(n) || n < 0)))
    throw new Error('金額は0以上の整数（円）で入れてください')
  if (amountMin !== null && amountMax !== null && amountMin > amountMax)
    throw new Error('金額の下限が、上限より大きくなっています')

  const accountRef = trimToNull(input.accountRef)
  if (
    accountRef !== null &&
    !db
      .select({ id: subAccounts.id })
      .from(subAccounts)
      .where(eq(subAccounts.linkedAccountRef, accountRef))
      .get()
  )
    throw new Error('取込口座が見つかりません')
  if (matchValue === '' && amountMin === null && amountMax === null && accountRef === null)
    throw new Error('摘要・金額・口座のどれかで、当てはめる明細を絞ってください')
  return { matchOp, matchValue, direction, amountMin, amountMax, accountRef }
}

/** 入力を検証し、列の値（id / is_active / priority / timestamps を除く）へ整える。 */
function buildFields(db: DataDb, input: RuleInput): RuleInput {
  const condition = checkCondition(db, input)
  const { resultAccountId } = input
  getByIdOrThrow(db, accounts, resultAccountId, '勘定科目')
  const resultSubAccountId = input.resultSubAccountId ?? null
  if (
    resultSubAccountId !== null &&
    getByIdOrThrow(db, subAccounts, resultSubAccountId, '補助科目').accountId !== resultAccountId
  )
    throw new Error('補助科目が、選んだ勘定科目のものではありません')
  const resultTaxCategoryId = input.resultTaxCategoryId ?? null
  if (resultTaxCategoryId !== null) getByIdOrThrow(db, taxCategories, resultTaxCategoryId, '税区分')
  return {
    ...condition,
    resultAccountId,
    resultSubAccountId,
    resultTaxCategoryId,
    memo: trimToNull(input.memo),
  }
}

/** ルールを当てはめる順に返す。取込のときに使うのは有効なものだけ。 */
export const orderedRules = (db: DataDb) =>
  db
    .select()
    .from(autoJournalRules)
    .orderBy(asc(autoJournalRules.priority), asc(autoJournalRules.id))
    .all()

/** 口座だけを条件にしたルール。どの明細にも当たるので、ほかのルールより後に置く。 */
const catchesAll = (c: RuleCondition): boolean =>
  c.matchValue === '' && c.amountMin === null && c.amountMax === null

/** これまでの取込明細（新しい順）。 */
const importedRows = (db: DataDb) =>
  db
    .select({
      id: rawTransactions.id,
      txnDate: rawTransactions.txnDate,
      description: rawTransactions.description,
      amount: rawTransactions.amount,
      direction: rawTransactions.direction,
      accountRef: rawTransactions.accountRef,
      journalEntryId: rawTransactions.journalEntryId,
    })
    .from(rawTransactions)
    .orderBy(desc(rawTransactions.txnDate), desc(rawTransactions.id))
    .all()
    .map((r) => ({
      ...r,
      description: r.description ?? '',
      direction: r.direction as RawLike['direction'],
    }))

/** ルールの一覧（当てはめる順）。使わないルールも含めて、これまでに何件の科目を決めるかを添える。 */
export function listRules(db: DataDb): Rule[] {
  const rules = orderedRules(db)
  if (rules.length === 0) return []
  const ruleFor = firstRule(rules.filter((r) => r.isActive))
  const hits = new Map<number, number>()
  for (const raw of importedRows(db)) {
    const id = ruleFor(raw)?.id
    if (id !== undefined) hits.set(id, (hits.get(id) ?? 0) + 1)
  }
  return rules.map(({ priority: _, createdAt: __, updatedAt: ___, ...r }) => ({
    ...r,
    hits: hits.get(r.id) ?? 0,
  }))
}

/** 新しいルールは先頭に置く（いま決めたことが、前からあるルールに負けないように）。口座だけのルールは最後に置く。 */
export function createRule(db: DataDb, input: RuleInput): number {
  const fields = buildFields(db, input)
  const now = new Date().toISOString()
  const { first, last } = db
    .select({ first: min(autoJournalRules.priority), last: max(autoJournalRules.priority) })
    .from(autoJournalRules)
    .get()!
  return db
    .insert(autoJournalRules)
    .values({
      ...fields,
      priority: catchesAll(fields) ? (last ?? 0) + 1 : (first ?? 0) - 1,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get().id
}

export function updateRule(db: DataDb, id: number, input: RuleInput): void {
  getByIdOrThrow(db, autoJournalRules, id, '自動仕訳ルール')
  db.update(autoJournalRules)
    .set({ ...buildFields(db, input), updatedAt: new Date().toISOString() })
    .where(eq(autoJournalRules.id, id))
    .run()
}

export function setRuleActive(db: DataDb, id: number, isActive: boolean): void {
  setActiveById(db, autoJournalRules, id, isActive, '自動仕訳ルール', { touchUpdatedAt: true })
}

export function deleteRule(db: DataDb, id: number): void {
  getByIdOrThrow(db, autoJournalRules, id, '自動仕訳ルール')
  db.delete(autoJournalRules).where(eq(autoJournalRules.id, id)).run()
}

/** 当てはめる順を、渡した id の順にする。 */
export function orderRules(db: DataDb, ids: readonly number[]): void {
  const known = new Set(orderedRules(db).map((r) => r.id))
  if (
    ids.length !== known.size ||
    new Set(ids).size !== known.size ||
    !ids.every((id) => known.has(id))
  )
    throw new Error('ルールの一覧が変わっています。画面を読み直してから並べ替えてください')
  db.transaction((tx) => {
    ids.forEach((id, i) =>
      tx.update(autoJournalRules).set({ priority: i }).where(eq(autoJournalRules.id, id)).run(),
    )
  })
}

// --- 試し当て・確認待ちへの適用 ---------------------------------------------------

type RuleResult = Pick<
  RulePreviewInput,
  'resultAccountId' | 'resultSubAccountId' | 'resultTaxCategoryId'
>

/** 下書きの相手科目が、もうルールの決める科目になっているか。 */
const settled = ({ lines: [, counter] }: DraftView, rule: RuleResult): boolean =>
  counter.accountId === rule.resultAccountId &&
  counter.subAccountId === rule.resultSubAccountId &&
  (rule.resultTaxCategoryId === null || counter.taxCategoryId === rule.resultTaxCategoryId)

/** 保存する前のルールを、これまでの取込明細に当てはめてみる。 */
export function previewRule(
  db: DataDb,
  {
    id,
    resultAccountId = null,
    resultSubAccountId = null,
    resultTaxCategoryId = null,
    ...input
  }: RulePreviewInput,
): RulePreview {
  const condition = checkCondition(db, input)
  const rules = orderedRules(db)
  const place = rules.findIndex((r) => r.id === id)
  const before = place >= 0 ? rules.slice(0, place) : catchesAll(condition) ? rules : []
  const earlier = firstRule(before.filter((r) => r.isActive))
  const hits = importedRows(db).filter(ruleMatcher(condition))
  const mine = hits.filter((raw) => !earlier(raw))
  const drafts = untouchedDrafts(db)
  const result = { resultAccountId, resultSubAccountId, resultTaxCategoryId }

  const examples = hits.slice(0, EXAMPLES)
  const counterOf = resolveCounters(
    db,
    examples.flatMap((e) => e.journalEntryId ?? []),
  )
  const labels = new Map(
    db
      .select({ ref: subAccounts.linkedAccountRef, name: subAccounts.name })
      .from(subAccounts)
      .where(isNotNull(subAccounts.linkedAccountRef))
      .all()
      .map((s) => [s.ref, s.name]),
  )
  return {
    count: hits.length,
    takenByOthers: hits.length - mine.length,
    waiting: mine.filter((raw) => drafts.has(raw.id) && !settled(drafts.get(raw.id)!, result))
      .length,
    examples: examples.map(({ accountRef, journalEntryId, ...raw }) => {
      const counter =
        journalEntryId === null
          ? null
          : counterOf(journalEntryId, raw.direction === 'in' ? 'debit' : 'credit')
      return {
        ...raw,
        accountLabel: labels.get(accountRef) ?? null,
        counterAccount: counter?.account ?? null,
        counterSubAccount: counter?.sub ?? null,
      }
    }),
  }
}

/** 確認待ちの下書きのうち、このルールが当てはまるものの科目を直す。利用者が選び直した下書きには触らない。直した件数を返す。 */
export function applyRule(db: DataDb, id: number): number {
  const rule = getByIdOrThrow(db, autoJournalRules, id, '自動仕訳ルール')
  const ruleFor = firstRule(orderedRules(db).filter((r) => r.isActive))
  const drafts = untouchedDrafts(db)
  const targets = importedRows(db).filter(
    (raw) => ruleFor(raw)?.id === id && drafts.has(raw.id) && !settled(drafts.get(raw.id)!, rule),
  )
  const guess = {
    accountId: rule.resultAccountId,
    subAccountId: rule.resultSubAccountId,
    taxCategoryId: rule.resultTaxCategoryId,
    source: 'auto_rule',
    reason: ruleReason(rule.matchValue),
    confidence: 'high',
  } as const
  db.transaction((tx) => targets.forEach((raw) => setGuess(tx, drafts.get(raw.id)!, guess)))
  return targets.length
}
