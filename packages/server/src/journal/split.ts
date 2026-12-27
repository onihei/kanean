import {
  grossBeforeWithholding,
  yen,
  type DraftSuggestion,
  type DraftView,
  type EntryLineView,
  type Side,
  type SplitLine,
  type Yen,
} from '@kanean/shared'
import { and, desc, eq, ne } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import {
  accounts,
  importBatches,
  journalEntries,
  journalLines,
  mappingHistory,
  rawTransactions,
  statementItems,
  accountCategories,
} from '../db/data/schema.js'
import { findAccountIdByName, requireAccountIdByName, requireOpenYearOn } from '../db/lookups.js'
import { SUSPENSE_ACCOUNT } from '../import/precondition.js'
import { collect, collectionLines, FEE, matchDue, sum, type Collection } from './collection.js'
import { confirmEntryIn } from './confirm.js'
import { getEntry } from './entries.js'
import { toLineValues, validateAndResolveLines, type ManualEntryLineInput } from './manualEntry.js'
import { openReceivables } from './openReceivables.js'
import { sourceTypesOf, type Payer } from './payers.js'
import { findWithheldAccount, OWNER_DRAW, WITHHELD } from './withheldAccount.js'

/**
 * 1つの科目では足りない入出金（源泉徴収された売上、手数料を引かれた入金、借入金の返済など）。
 * 前回どう分けたかを覚えておき、今回の額に当てはめた分け方を確認の一覧に添える。
 */

const SALE = '売上高'
/** 元金と利息のように、同じ額でも内訳が毎回変わる目印。 */
const INTEREST = '利子割引料'

/**
 * 源泉徴収とみる入金の、もとの額のきざみ。はじめての相手では、偶然の一致を避けて大きく取る。
 */
const FIRST_UNIT = 1_000
const KNOWN_UNIT = 100
/** これより小さい売上は、偶然の一致とみて源泉徴収を疑わない。 */
const SMALLEST_FEE = 3_000

/** 振込手数料によくある額か（5円きざみか、税込にした11の倍数）。相手の名前で確かめられないときは、これで偶然の一致を減らす。 */
const isUsualFee = (fee: number): boolean => fee % 5 === 0 || fee % 11 === 0

const isWithheld = (l: Pick<SplitLine, 'side' | 'accountName' | 'subAccountName'>): boolean =>
  l.side === 'debit' && l.accountName === OWNER_DRAW && l.subAccountName === WITHHELD

type Split = Omit<Extract<DraftSuggestion, { kind: 'split' }>, 'kind' | 'confidence'>

const toSplitLine = ({
  side,
  accountId,
  accountName,
  subAccountId,
  subAccountName,
  counterpartyId,
  counterpartyName,
  departmentId,
  taxCategoryId,
  amount,
}: EntryLineView): SplitLine => ({
  side,
  accountId,
  accountName,
  subAccountId,
  subAccountName,
  counterpartyId,
  counterpartyName,
  departmentId,
  taxCategoryId,
  amount,
})

/**
 * 前回の分け方を、今回の額に当てはめる（純関数）。last の先頭は口座の行。
 * - 同じ額なら、前回のまま。ただし利息のように内訳が毎回変わるものは、額を見直してもらう。
 * - 違う額なら、源泉徴収は計算し直し、手数料は前回と同じ額とみて、残りを売上にする。
 * どちらでも決まらなければ、前回の額のまま ready: false で返す。源泉徴収は、支払者が分からなければ ready にしない。
 */
export function splitLike(last: readonly EntryLineView[], amount: number): Split {
  const [own, ...rest] = last
  const lines = rest.map(toSplitLine)
  const withheld = lines.find(isWithheld)
  const reason = withheld ? 'withheld' : 'again'
  const payerKnown = !withheld || lines.some((l) => l.counterpartyId !== null)
  if (own.amount === amount)
    return { reason, lines, ready: payerKnown && !lines.some((l) => l.accountName === INTEREST) }

  const main = lines.filter((l) => l.side !== own.side)
  const fees = lines.filter((l) => l.side === own.side && l !== withheld)
  if (own.side === 'debit' && main.length === 1 && fees.every((l) => l.accountName === FEE)) {
    const beforeFee = yen(amount + fees.reduce((s, l) => s + l.amount, 0))
    const found = withheld
      ? grossBeforeWithholding(beforeFee, KNOWN_UNIT)
      : { gross: beforeFee, withholding: yen(0) }
    if (found) {
      const amountOf = (l: SplitLine) =>
        l === withheld ? found.withholding : l === main[0] ? found.gross : l.amount
      return { reason, lines: lines.map((l) => ({ ...l, amount: amountOf(l) })), ready: payerKnown }
    }
  }
  return { reason, lines, ready: false }
}

/**
 * 入出金に、分け方の候補を付ける（下書きの id ごと）。
 * 取引先の売掛金が残っていれば、入金はその回収とみる（前の年の売上や、もう入れた売上を、もう一度売上にしないように）。
 * uncovered は、売掛金の回収と推測したのに、消す売掛金が残っていない入金。
 */
export function splitSuggestions(
  db: DataDb,
  drafts: readonly DraftView[],
  payers: ReadonlyMap<number, Payer>,
): { splits: Map<number, DraftSuggestion>; uncovered: Set<number> } {
  const targets = drafts
    .filter((d) => d.rawId !== null && d.source !== 'transfer' && d.lines.length === 2 && !d.edited)
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.id - b.id)
  const splits = new Map<number, DraftSuggestion>()
  const uncovered = new Set<number>()
  if (targets.length === 0) return { splits, uncovered }
  const add = (d: DraftView, split: Split, confidence: 'high' | 'medium' = 'medium') =>
    splits.set(d.id, { kind: 'split', ...split, confidence })

  const again = splitBefore(db, targets)
  const first = withheldFinder(db)
  const receivables = openReceivables(db)
  const banks = bankAccounts(db)
  const book = collectionLines(db, receivables)
  const saleId = requireAccountIdByName(db, SALE)
  const suspenseId = findAccountIdByName(db, SUSPENSE_ACCOUNT)
  /** 消す売掛金が残っていないときの分け方。源泉徴収されていれば売上にし、ほかは売上を入れたかを確かめてもらう。 */
  const asSale = (split: Split): Split => {
    const [main, ...rest] = split.lines
    if (main.accountId !== receivables.accountId) return split
    return split.reason === 'withheld'
      ? {
          ...split,
          lines: [
            {
              ...main,
              accountId: saleId,
              accountName: SALE,
              subAccountId: null,
              subAccountName: null,
            },
            ...rest,
          ],
        }
      : { ...split, ready: false, uncovered: true }
  }
  const settle = (
    d: DraftView,
    settled: Collection,
    sub: number | null,
    payer: Payer | null,
    named: boolean,
  ) => {
    receivables.take(d.entryDate, sub, settled.receivable)
    // 科目の推測がもう売掛金で、差し引かれたものも無ければ、分けるものは無い。
    if (settled.withholding + settled.fee === 0 && d.lines[1].accountId === receivables.accountId)
      return
    add(
      d,
      { reason: 'receivable', ready: true, lines: book(settled, sub, payer) },
      named && settled.matched && sub !== null ? 'high' : 'medium',
    )
  }

  const unnamed: DraftView[] = []
  for (const d of targets) {
    const [own, other] = d.lines
    const isDeposit = own.side === 'debit' && banks.has(own.accountId)
    const guessed = other.accountId === receivables.accountId
    const payer = payers.get(d.id) ?? (guessed ? receivables.payerOf(other.subAccountId) : null)
    const divide = () => again(d) ?? (isDeposit ? first(yen(own.amount), payer) : null)
    const sure = d.origin.confidence === 'high'
    const split = sure ? null : divide()
    const main = split?.lines[0]
    const collects = guessed || main?.accountId === receivables.accountId
    // 売上とみた入金でも、相手の売掛金が残っていれば、もう入れた売上かもしれない。
    if (
      !isDeposit ||
      !(collects || (payer && [saleId, suspenseId].includes(main?.accountId ?? other.accountId)))
    ) {
      if (split) add(d, split)
      if (isDeposit && !payer && other.accountId === suspenseId && split?.reason !== 'again')
        unnamed.push(d)
      continue
    }

    const sub = guessed
      ? other.subAccountId
      : payer
        ? receivables.subOf(payer.id)
        : main!.subAccountId
    const settled = collect(
      yen(own.amount),
      receivables.due(d.entryDate, sub),
      split && partsOf(split, own.amount),
    )
    if (settled && (collects || !sure || settled.matched)) {
      settle(d, settled, sub, payer, true)
    } else if (guessed && sum(receivables.due(d.entryDate, sub, true)) >= own.amount) {
      // 請求書の分も合わせれば足りるので、請求書の一部の入金とみる。
    } else {
      if (guessed) uncovered.add(d.id)
      const sale = guessed ? divide() : split
      if (sale) add(d, asSale(sale))
    }
  }
  // 名義から相手が分からなくても（取引先にフリガナが無いなど）、額が合う取引先が1件だけなら、確かめる候補に出す。
  for (const d of unnamed) {
    const fits = receivables.waiting(d.entryDate).flatMap(({ due, ...who }) => {
      const settled = matchDue(yen(d.lines[0].amount), due)
      return settled && isUsualFee(settled.fee) ? [{ ...who, settled }] : []
    })
    if (fits.length === 1) settle(d, fits[0].settled, fits[0].subAccountId, fits[0].payer, false)
  }
  return { splits, uncovered }
}

/** 分け方のうち、消す売掛金（または売上）・源泉所得税・手数料。今回の入金と合わなければ null。 */
function partsOf(
  { lines: [main, ...rest] }: Split,
  amount: number,
): Omit<Collection, 'matched'> | null {
  const withholding = sum(rest.filter(isWithheld).map((l) => l.amount))
  const fee = sum(
    rest.filter((l) => l.side === 'debit' && l.accountName === FEE).map((l) => l.amount),
  )
  return main.amount - withholding - fee === amount
    ? { receivable: main.amount, withholding: yen(withholding), fee: yen(fee) }
    : null
}

/** 前回も科目を分けた明細の、分け方。前回と同じ見つけ方をする（journal/suggest.ts）。 */
function splitBefore(db: DataDb, drafts: readonly DraftView[]): (d: DraftView) => Split | null {
  const sources = sourceTypesOf(
    db,
    drafts.map((d) => d.rawId!),
  )
  // 長い摘要ほど具体的なので先に見る。
  const history = db
    .select()
    .from(mappingHistory)
    .all()
    .sort((a, b) => b.pattern.length - a.pattern.length || b.hitCount - a.hitCount)
  const lastOf = new Map<number, EntryLineView[] | null>()
  return (d) => {
    const hit = history.find(
      (h) => h.sourceType === sources.get(d.rawId!) && (d.description ?? '').includes(h.pattern),
    )
    if (!hit?.isSplit) return null
    if (!lastOf.has(hit.id)) lastOf.set(hit.id, lastLines(db, hit.sourceType, hit.pattern))
    const last = lastOf.get(hit.id)
    return last && last[0].side === d.lines[0].side ? splitLike(last, d.lines[0].amount) : null
  }
}

/** 同じ摘要の明細から、いちばん新しく確定した仕訳の行。 */
function lastLines(db: DataDb, sourceType: string, description: string): EntryLineView[] | null {
  const last = db
    .select({ id: journalEntries.id })
    .from(rawTransactions)
    .innerJoin(importBatches, eq(rawTransactions.batchId, importBatches.id))
    .innerJoin(journalEntries, eq(rawTransactions.journalEntryId, journalEntries.id))
    .where(
      and(
        eq(importBatches.sourceType, sourceType),
        eq(rawTransactions.description, description),
        eq(journalEntries.status, 'confirmed'),
      ),
    )
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.id))
    .limit(1)
    .get()
  if (!last) return null
  const { lines, documents } = getEntry(db, last.id)
  // 請求書の入金は、請求書ごとに分け方が決まる。前回と同じにはしない。
  return lines.length > 2 && documents.length === 0 ? lines : null
}

const bankAccounts = (db: DataDb): Set<number> =>
  new Set(
    db
      .select({ id: accounts.id })
      .from(accounts)
      .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
      .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
      .where(eq(accountCategories.name, '現金及び預金'))
      .all()
      .map((a) => a.id),
  )

/** はじめての入金でも、源泉徴収された報酬とみて1円まで割り切れるなら、売上と源泉所得税に分ける。 */
function withheldFinder(db: DataDb): (amount: Yen, payer: Payer | null) => Split | null {
  const withheld = findWithheldAccount(db)
  const saleId = requireAccountIdByName(db, SALE)
  return (amount, payer) => {
    const found = withheld && grossBeforeWithholding(amount, FIRST_UNIT)
    if (!found || found.gross < SMALLEST_FEE) return null
    const theirs = {
      counterpartyId: payer?.id ?? null,
      counterpartyName: payer?.name ?? null,
      departmentId: null,
      taxCategoryId: null,
    }
    return {
      reason: 'withheld',
      ready: payer !== null,
      lines: [
        {
          side: 'credit',
          accountId: saleId,
          accountName: SALE,
          subAccountId: null,
          subAccountName: null,
          ...theirs,
          amount: found.gross,
        },
        {
          side: 'debit',
          ...withheld,
          accountName: OWNER_DRAW,
          subAccountName: WITHHELD,
          ...theirs,
          amount: found.withholding,
        },
      ],
    }
  }
}

/** 下書きの相手の行を、分けた科目に差し替えて確定する。取り込んだ口座の行はそのまま残す。 */
export function confirmSplit(
  db: DataDb,
  entryId: number,
  lines: readonly ManualEntryLineInput[],
  description?: string | null,
): void {
  const entry = db.select().from(journalEntries).where(eq(journalEntries.id, entryId)).get()
  if (!entry) throw new Error('仕訳が見つかりません。削除されたかもしれません')
  if (entry.status !== 'draft') throw new Error('すでに確定している仕訳です')
  const own = db
    .select()
    .from(journalLines)
    .where(and(eq(journalLines.entryId, entryId), eq(journalLines.lineNo, 1)))
    .get()
  if (!own) throw new Error('口座の行がない仕訳は、詳しい画面で直してください')
  const all = [{ ...own, side: own.side as Side }, ...lines]
  const resolved = validateAndResolveLines(
    db,
    requireOpenYearOn(db, entry.entryDate, '取引日'),
    entry.entryDate,
    all,
  )
  db.transaction((tx) => {
    tx.delete(journalLines)
      .where(and(eq(journalLines.entryId, entryId), ne(journalLines.id, own.id)))
      .run()
    tx.insert(journalLines)
      .values(toLineValues(entryId, all, resolved).slice(1))
      .run()
    if (description)
      tx.update(journalEntries).set({ description }).where(eq(journalEntries.id, entryId)).run()
    confirmEntryIn(tx, entryId)
  })
}
