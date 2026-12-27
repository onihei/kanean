import type { ServiceKind } from '@kanean/shared'
import { and, asc, eq, gte, like, lte } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import {
  accountCategories,
  accounts,
  autoJournalRules,
  counterparties,
  fiscalYears,
  importBatches,
  mappingHistory,
  openingBalances,
  rawTransactions,
  statementItems,
  subAccounts,
} from '../db/data/schema.js'
import { TAX_PAYABLE } from '../closing/consumptionTax.js'
import { findAccountIdByName } from '../db/lookups.js'
import { catalogBySourceType, serviceKind } from '../services/catalog.js'
import { SUSPENSE_ACCOUNT } from '../import/precondition.js'
import { FORMER_JOURNAL } from '../journalImport/learn.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { foldBankText, nameFinder } from './bankText.js'
import { knownCardIn, linkedPayees, payeeIn } from './cardPayments.js'
import { classifyInstitutionEntry, type InstitutionMatch } from './institutionRules.js'
import { guessByMerchant } from './merchants.js'
import { firstRule, suggest, type HistoryLike } from './suggest.js'

/**
 * 取込明細の相手科目を決める。CSV でも巡回でも、科目の候補が付いていない明細はここを通る
 * （取り込み方で科目が変わらないように、順番を1か所で持つ）。
 *
 *   自動仕訳ルール → 過去に確定した仕訳 → 金融機関の決まった形
 *   → 連携サービスへの支払い（カードの引き落とし・EC の代金） → 取引先からの入金
 *   → 取り込んだ仕訳帳で付けていた科目 → 自分の名義の口座との行き来 → 店名の辞書
 *
 * どれにも当たらなければ null（呼び出し側が未確定勘定に置く）。推測した理由と確かさを返し、確認画面に出す。
 */
export interface CounterGuess {
  accountId: number
  subAccountId: number | null
  /** null は科目の既定に従う。 */
  taxCategoryId: number | null
  /** 仕訳の source に入れる印。auto_institution は確定しても学習しない（同じ形なら毎回ここで決まる）。 */
  source: 'auto_rule' | 'auto_institution'
  reason: string
  /** high はそのまま確定してよい水準（利用者自身が決めた科目・決まった形）。medium は確かめてほしい推測。 */
  confidence: 'high' | 'medium'
}

export interface GuessTarget {
  description: string | null
  amount: number
  direction: 'in' | 'out'
  txnDate: string
}

export interface GuessOptions {
  /** 銀行の明細で「税引前利息」の入金があった日（利息の源泉徴収を見分ける）。 */
  interestDates?: Iterable<string>
}

/** 推測の理由と確かさ（raw_transactions.proposal_json の形）。確認画面はここから理由を出す。 */
export const proposalJson = ({
  reason,
  confidence,
}: Pick<CounterGuess, 'reason' | 'confidence'>): string => JSON.stringify({ reason, confidence })

/** 自動仕訳ルールで決めたときの理由。摘要の条件が無いルールは、条件を書かない。 */
export const ruleReason = (matched: string): string =>
  matched ? `自動仕訳ルール「${matched}」` : '自動仕訳ルール'

export type Guesser = (raw: GuessTarget) => CounterGuess | null

const INSTITUTION_REASON: Record<InstitutionMatch['reason'], string> = {
  interest_income: '預金の利息（事業の収入に入れません）',
  interest_withholding: '利息から引かれた税金',
  consumption_tax_payment: '消費税の納付（納めた年の経費）',
}

/** 1回の取込で使い回す推測器。ルールや履歴の読み出しを1度で済ませる。 */
export function counterGuesser(
  db: DataDb,
  sourceType: string,
  accountRef: string,
  options: GuessOptions = {},
): Guesser {
  const inUse = accountsInUse(db)
  const ruleFor = firstRule(
    db
      .select()
      .from(autoJournalRules)
      .where(eq(autoJournalRules.isActive, true))
      .orderBy(asc(autoJournalRules.priority), asc(autoJournalRules.id))
      .all()
      .filter((r) => inUse(r.resultAccountId, r.resultSubAccountId)),
  )
  const learned = (from: string) =>
    db
      .select()
      .from(mappingHistory)
      .where(eq(mappingHistory.sourceType, from))
      .all()
      .filter((h) => inUse(h.accountId, h.subAccountId))
  const history: HistoryLike[] = learned(sourceType)
  const former = new Map(learned(FORMER_JOURNAL).map((h) => [h.pattern, h]))
  const kind = kindOfAccount(db, sourceType, accountRef)
  const interestDates = new Set(options.interestDates)
  for (const { d } of db
    .select({ d: rawTransactions.txnDate })
    .from(rawTransactions)
    .where(
      and(
        eq(rawTransactions.accountRef, accountRef),
        eq(rawTransactions.direction, 'in'),
        like(rawTransactions.description, '%税引前利息%'),
      ),
    )
    .all())
    interestDates.add(d)
  // 費用は出金、収入は入金がふつう。向きが逆なら返金などなので、学習した科目でも確かめてもらう。
  const usualDirection = new Map(
    db
      .select({ id: accounts.id, normalBalance: accounts.normalBalance })
      .from(accounts)
      .innerJoin(statementItems, eq(accounts.statementItemId, statementItems.id))
      .innerJoin(accountCategories, eq(statementItems.categoryId, accountCategories.id))
      .where(eq(accountCategories.reportType, 'PL'))
      .all()
      .map((a) => [a.id, a.normalBalance === 'debit' ? 'out' : 'in']),
  )
  const payees = linkedPayees(db, kind === 'bank' ? ['card', 'ec'] : kind === 'card' ? ['ec'] : [])
  const customersIn = nameFinder(kind === 'bank' ? receivableCustomers(db) : [], (c) => [
    c.name,
    c.nameKana,
  ])
  const ownersIn = nameFinder(kind === 'bank' ? [getBusinessSettings(db)] : [], (s) => [
    s.ownerName,
    s.ownerNameKana,
  ])
  const byName = (
    name: string,
    rest: Omit<CounterGuess, 'accountId' | 'subAccountId' | 'taxCategoryId'>,
  ): CounterGuess | null => {
    const accountId = findAccountIdByName(db, name)
    return accountId == null || !inUse(accountId, null)
      ? null
      : { accountId, subAccountId: null, taxCategoryId: null, ...rest }
  }

  return (raw) => {
    const description = raw.description ?? ''
    const { direction } = raw
    const payee = direction === 'out' ? payeeIn(description, payees) : undefined
    const own = suggest(
      { description, amount: raw.amount, direction, accountRef },
      { ruleFor, history, sourceType },
    )
    // カードや通販を追加する前に覚えた科目は使わない。いまは中身を追加した先の明細で記帳するので、二重計上になる。
    const outdated = own?.reason === 'history' && payee && (own.usedAt ?? '') < payee.since
    if (own && !outdated) {
      const { accountId, subAccountId, taxCategoryId, matched, hitCount } = own
      const known = { accountId, subAccountId, taxCategoryId, source: 'auto_rule' } as const
      if (own.reason === 'rule')
        return { ...known, reason: ruleReason(matched), confidence: 'high' }
      // 1つの科目に決めてしまうと、分け忘れたまま確定できてしまう。分け方の候補は一覧が添える（journal/split.ts）。
      if (own.isSplit)
        return byName(SUSPENSE_ACCOUNT, {
          source: 'auto_rule',
          reason: '前回は科目を分けた明細',
          confidence: 'medium',
        })
      if (usualDirection.get(accountId) === (direction === 'in' ? 'out' : 'in'))
        return { ...known, reason: '前回と同じ科目（入金と出金の向きが逆）', confidence: 'medium' }
      if (matched === description)
        return { ...known, reason: `前回と同じ科目（${hitCount}回確定）`, confidence: 'high' }
      return { ...known, reason: `「${matched}」と同じ科目`, confidence: 'medium' }
    }
    // EC の明細は品名なので、摘要や店名の見分けは使わない。
    if (kind === 'ec') return null

    const institution = classifyInstitutionEntry(
      { description, direction, txnDate: raw.txnDate },
      { sourceType, isBank: kind === 'bank', hasSameDayInterest: (d) => interestDates.has(d) },
    )
    if (institution) {
      // 前の年に未払で計上した消費税なら、納付は経費ではなく未払の精算になる。
      if (
        institution.reason === 'consumption_tax_payment' &&
        hasOpeningBalance(db, TAX_PAYABLE, raw.txnDate)
      ) {
        return byName(TAX_PAYABLE, {
          source: 'auto_institution',
          reason: '前の年に未払で計上した消費税の納付',
          confidence: 'high',
        })
      }
      return byName(institution.accountName, {
        source: 'auto_institution',
        reason: INSTITUTION_REASON[institution.reason],
        confidence: 'high',
      })
    }

    if (payee) {
      return {
        accountId: payee.accountId,
        subAccountId: payee.id,
        taxCategoryId: null,
        source: 'auto_rule',
        reason: `${payee.name}の支払い（中身は${payee.name}の明細で記帳）`,
        confidence: 'medium',
      }
    }
    const [customer] = direction === 'in' ? customersIn(description) : []
    if (customer) {
      return {
        accountId: customer.accountId,
        subAccountId: customer.id,
        taxCategoryId: null,
        source: 'auto_rule',
        reason: `${customer.name}からの入金`,
        confidence: 'medium',
      }
    }
    const before = former.get(foldBankText(description))
    if (before) {
      const { accountId, subAccountId, taxCategoryId, hitCount } = before
      const usual = usualDirection.get(accountId) !== (direction === 'in' ? 'out' : 'in')
      return {
        accountId,
        subAccountId,
        taxCategoryId,
        source: 'auto_rule',
        reason: `取り込んだ仕訳帳と同じ科目（${hitCount}回）`,
        confidence: usual && hitCount > 1 ? 'high' : 'medium',
      }
    }
    if (ownersIn(description).length > 0) {
      const [name, reason] =
        direction === 'in'
          ? ['事業主借', '自分の名義の口座からの入金']
          : ['事業主貸', '自分の名義の口座への振込']
      return byName(name, { source: 'auto_rule', reason, confidence: 'medium' })
    }
    // 何に使ったかはカードの明細にしか無いので、店名の辞書で決めない。一覧が、明細を取り込むように勧める。
    if (kind === 'bank' && direction === 'out' && knownCardIn(description)) return null
    // カードの入金は返品や取消なので、買ったときと同じ科目を減らす。
    const shop = guessByMerchant(description, kind === 'card' ? 'out' : direction)
    const refund = kind === 'card' && direction === 'in' ? '（返金）' : ''
    return (
      shop &&
      byName(shop.account, {
        source: 'auto_rule',
        reason: `${shop.note ?? `「${shop.word}」から推測`}${refund}`,
        confidence: 'medium',
      })
    )
  }
}

/** 使っている科目（と補助科目）か。使わないことにした科目は、覚えていても推測に使わない。 */
function accountsInUse(db: DataDb): (accountId: number, subAccountId: number | null) => boolean {
  const idsOf = (rows: { id: number }[]) => new Set(rows.map((r) => r.id))
  const retired = idsOf(
    db.select({ id: accounts.id }).from(accounts).where(eq(accounts.isActive, false)).all(),
  )
  const retiredSubs = idsOf(
    db
      .select({ id: subAccounts.id })
      .from(subAccounts)
      .where(eq(subAccounts.isActive, false))
      .all(),
  )
  return (accountId, subAccountId) =>
    !retired.has(accountId) && (subAccountId === null || !retiredSubs.has(subAccountId))
}

/** その日を含む年度の期首に、この科目の残高があるか。 */
function hasOpeningBalance(db: DataDb, accountName: string, date: string): boolean {
  return (
    db
      .select({ id: openingBalances.id })
      .from(openingBalances)
      .innerJoin(accounts, eq(openingBalances.accountId, accounts.id))
      .innerJoin(fiscalYears, eq(openingBalances.fiscalYearId, fiscalYears.id))
      .where(
        and(
          eq(accounts.name, accountName),
          lte(fiscalYears.startDate, date),
          gte(fiscalYears.endDate, date),
        ),
      )
      .limit(1)
      .all().length > 0
  )
}

/** 1件だけ仕訳を作り直すとき（除外した明細の復帰など）の推測器。 */
export function guesserForRaw(db: DataDb, raw: { batchId: number; accountRef: string }): Guesser {
  const batch = db
    .select({ sourceType: importBatches.sourceType })
    .from(importBatches)
    .where(eq(importBatches.id, raw.batchId))
    .all()[0]
  return counterGuesser(db, batch?.sourceType ?? '', raw.accountRef)
}

/** 取込口座の種類（銀行・カード・EC）。口座がまだ無ければ、カタログの種類。 */
function kindOfAccount(
  db: DataDb,
  sourceType: string,
  accountRef: string,
): ServiceKind | undefined {
  const account = db
    .select({ normalBalance: accounts.normalBalance })
    .from(subAccounts)
    .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
    .where(eq(subAccounts.linkedAccountRef, accountRef))
    .all()[0]
  return account
    ? serviceKind(sourceType, account.normalBalance)
    : catalogBySourceType(sourceType)?.kind
}

/** 売掛金を取引先ごとに管理している相手。 */
function receivableCustomers(
  db: DataDb,
): { id: number; accountId: number; name: string; nameKana: string | null }[] {
  return db
    .select({
      id: subAccounts.id,
      accountId: subAccounts.accountId,
      name: counterparties.name,
      nameKana: counterparties.nameKana,
    })
    .from(subAccounts)
    .innerJoin(accounts, eq(subAccounts.accountId, accounts.id))
    .innerJoin(counterparties, eq(subAccounts.counterpartyId, counterparties.id))
    .where(and(eq(accounts.name, '売掛金'), eq(subAccounts.isActive, true)))
    .all()
}
