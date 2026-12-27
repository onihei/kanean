import {
  NO_SUB_ACCOUNT,
  NO_SUB_ID,
  TAX_EXCLUSIVE_ACCOUNTS,
  yen,
  type OddBalance,
} from '@kanean/shared'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import {
  fiscalYears,
  journalEntries,
  journalLines,
  openingBalances,
  subAccounts,
} from '../db/data/schema.js'
import { requireFiscalYear } from '../db/lookups.js'
import { accountMetaById, type AccountMeta } from '../reports/base.js'
import { TAX_PAYABLE } from './consumptionTax.js'
import { earlierDrafts } from './earlierDrafts.js'

/** 残高の側が決まらない区分と、別に点検している科目。 */
const EITHER_SIDE = ['資本', '事業主貸']
const CHECKED_ELSEWHERE = ['未確定勘定']
const LONG_LIVED = ['固定資産', '繰延資産']
const CASH = '現金及び預金'
const RECEIVABLE = '売上債権'

/** 開始残高の日付。どの日よりも前に並ぶ。 */
const OPENING = ''
/** 1つの科目で、補助科目を1つずつ知らせる数の上限。多ければ、元帳の一覧で見てもらう。 */
const ONE_BY_ONE = 3

/**
 * 残高が、ふつうと逆の側に立っている科目と、使わないはずの科目の残高。記帳の抜けや、科目と貸借の取り違えで起きる。
 * 現金は手元に無いお金を払えないので、年末だけでなく、1日でもマイナスになれば知らせる。
 * 売掛金や未払金のように相手ごとに残高を持つ科目は、ほかの相手の残高に隠れないように、
 * 補助科目を1つずつ（付けずに入れた分も）見る。預金は、登録した口座だけを1つずつ見る。
 *
 * 額は元帳と同じく、確定した仕訳だけで数える。確認待ちの仕訳（締めていない前の年度の分も）を確定すれば直るものは
 * 知らせない（確認待ちの件数を別に知らせている）。
 */
export function oddBalances(db: DataDb, fiscalYearId: number): OddBalance[] {
  const subs = new Map(
    db
      .select({ id: subAccounts.id, name: subAccounts.name, linked: subAccounts.linkedAccountRef })
      .from(subAccounts)
      .all()
      .map((s) => [s.id, s]),
  )
  const booked = movements(db, fiscalYearId, ['confirmed'])
  const planned = movements(db, fiscalYearId, ['confirmed', 'draft'])
  for (const { accountId, subAccountId, amount } of earlierDrafts(
    db,
    requireFiscalYear(db, fiscalYearId),
  ))
    add(planned, { accountId, subAccountId, date: OPENING, change: amount })
  const handWritten = opensByHand(db, fiscalYearId)

  const checked = [...accountMetaById(db).values()]
    .filter(
      (m) =>
        !m.contra &&
        !EITHER_SIDE.includes(m.section) &&
        !CHECKED_ELSEWHERE.includes(m.accountName) &&
        booked.has(m.accountId),
    )
    .sort((a, b) => a.sortOrder - b.sortOrder || a.accountId - b.accountId)
  return checked.flatMap((m): OddBalance[] => {
    const now = booked.get(m.accountId)!
    const then = planned.get(m.accountId)!
    if (TAX_EXCLUSIVE_ACCOUNTS.includes(m.accountName))
      return endOf(m, wholeOf(then)) === 0 ? [] : unusedBalance(m, endOf(m, wholeOf(now)))
    if (m.itemName === '現金')
      return cashBelowZero(m, wholeOf(then)).length > 0 ? cashBelowZero(m, wholeOf(now)) : []

    const row = (
      subAccountId: number | null,
      owner: string,
      balance: number,
      detail: string,
    ): OddBalance => ({
      accountId: m.accountId,
      subAccountId,
      balance: yen(balance),
      title: `${owner}がマイナスになっています（${triangle(balance)}）`,
      detail,
    })
    /** いまマイナスで、確認待ちの仕訳を確定してもマイナスのままの分。 */
    const below = (nowDays: Days | undefined, thenDays: Days | undefined): number =>
      endOf(m, thenDays) < 0 ? Math.min(0, endOf(m, nowDays)) : 0
    // 損益の科目は、補助科目ごとに見ると返金だけの行まで拾うので、合計だけを見る。
    const looked =
      m.reportType === 'PL'
        ? []
        : [...now.keys()].filter((id) =>
            id === null
              ? m.categoryName !== CASH && now.size > 1
              : m.categoryName !== CASH || subs.get(id)?.linked,
          )
    const odd = looked
      .map((id) => ({
        sub: id === null ? null : subs.get(id)!,
        balance: below(now.get(id), then.get(id)),
      }))
      .filter((o) => o.balance < 0)
    if (odd.length > ONE_BY_ONE) {
      const some = odd
        .filter((o) => o.sub)
        .slice(0, 2)
        .map((o) => o.sub!.name)
      return [
        row(
          null,
          `${m.accountName}の補助科目${odd.length}つ`,
          odd.reduce((sum, o) => sum + o.balance, 0),
          `${some.join('、')}などです。補助科目を付けずに入れた分があれば、どの補助科目の分かを仕訳か開始残高で選びます`,
        ),
      ]
    }
    if (odd.length > 0) {
      const unassigned = endOf(m, now.get(null))
      return odd.map(({ sub, balance }) =>
        sub
          ? row(
              sub.id,
              `${sub.name}の${m.accountName}`,
              balance,
              unassigned > 0 && !sub.linked
                ? mixedIn(m, unassigned)
                : causeOf(m, sub.linked !== null, handWritten),
            )
          : row(NO_SUB_ID, `${NO_SUB_ACCOUNT}の${m.accountName}`, balance, undecided(m)),
      )
    }
    const total = below(wholeOf(now), wholeOf(then))
    return total < 0
      ? [
          row(
            null,
            m.reportType === 'PL' ? `${m.accountName}の合計` : m.accountName,
            total,
            causeOf(m, false, handWritten),
          ),
        ]
      : []
  })
}

/** 補助科目を付けずに入れた分だけがマイナス。 */
const undecided = (m: AccountMeta): string =>
  m.categoryName === RECEIVABLE
    ? 'どの取引先からの入金かが決まっていません。元帳から仕訳を開き、補助科目で取引先を選びます'
    : 'どの補助科目の分かが決まっていません。元帳から仕訳を開き、補助科目を選びます'

/** 相手の1つがマイナスで、補助科目を付けずに入れた分が残っている。 */
const mixedIn = (m: AccountMeta, unassigned: number): string =>
  `${NO_SUB_ACCOUNT}の${m.accountName}が${unassigned.toLocaleString('ja-JP')}円あります。その中に、この分が入っているかもしれません`

const triangle = (n: number): string => `△${Math.abs(n).toLocaleString('ja-JP')}円`

/** 日付 → その日の借方 − 貸方。 */
type Days = Map<string, number>
/** 補助科目（付けていない分は null）ごとの、日々の増減。 */
type BySub = Map<number | null, Days>

/** 補助科目に分けた増減を、科目の全体にまとめる。 */
function wholeOf(subs: BySub): Days {
  const whole: Days = new Map()
  for (const days of subs.values())
    for (const [date, change] of days) whole.set(date, (whole.get(date) ?? 0) + change)
  return whole
}

const direction = (m: AccountMeta): number => (m.normalBalance === 'debit' ? 1 : -1)
const endOf = (m: AccountMeta, days: Days = new Map()): number =>
  direction(m) * [...days.values()].reduce((sum, n) => sum + n, 0)

/** 手持ちの現金が、初めてマイナスになった日。 */
function cashBelowZero(m: AccountMeta, days: Days = new Map()): OddBalance[] {
  let balance = 0
  for (const [date, change] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    balance += direction(m) * change
    if (balance >= 0) continue
    const when =
      date === OPENING
        ? '年の初めから'
        : `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日に`
    return [
      {
        accountId: m.accountId,
        subAccountId: null,
        balance: yen(balance),
        title: `${m.accountName}が${when}マイナスになっています（${triangle(balance)}）`,
        detail: '引き出した現金か、自分で立て替えた分の記帳が抜けているかもしれません',
      },
    ]
  }
  return []
}

/** 税込の帳簿では使わない科目の残高。消費税の納付を、名前の似た科目に入れたときに残る。 */
function unusedBalance(m: AccountMeta, balance: number): OddBalance[] {
  if (balance === 0) return []
  return [
    {
      accountId: m.accountId,
      subAccountId: null,
      balance: yen(balance),
      title: `${m.accountName}に残高があります（${balance < 0 ? triangle(balance) : `${balance.toLocaleString('ja-JP')}円`}）`,
      detail:
        '税込でつける帳簿では使わない科目です。消費税を納めた分なら、科目を「租税公課」に直します',
    },
  ]
}

/** 考えられる原因。handWritten は、開始残高を手で入れる年度（前の年度の帳簿が無い）。 */
function causeOf(m: AccountMeta, service: boolean, handWritten: boolean): string {
  const earlier = (what: string): string =>
    handWritten ? `。前の年の${what}なら、開始残高に入れます` : ''
  if (m.categoryName === CASH)
    return handWritten
      ? '開始残高か、入金の記帳が抜けているかもしれません'
      : '入金の記帳が抜けているかもしれません'
  if (m.categoryName === RECEIVABLE)
    return `入金だけが入っていて、売上の仕訳が抜けているかもしれません${earlier('売上')}`
  if (m.categoryName === '仕入債務' || /^未払(金|費用)$/.test(m.accountName)) {
    return service
      ? `引き落としだけが入っていて、利用明細の取り込みが抜けているかもしれません${earlier('利用分')}`
      : `支払いだけが入っていて、買ったときの仕訳が抜けているかもしれません${earlier('分')}`
  }
  if (m.accountName === TAX_PAYABLE)
    return `納付だけが入っています。前の年に未払で計上していない消費税なら、科目を「租税公課」に直します${earlier('未払の分')}`
  if (LONG_LIVED.includes(m.section))
    return '買ったときの仕訳が抜けていて、償却だけが入っているかもしれません'
  if (m.reportType === 'PL') return '返金だけの科目でなければ、借方と貸方の取り違えかもしれません'
  return '記帳の抜けか、科目の取り違えが無いか確かめてください'
}

/** 前の年度の帳簿が無く、開始残高を手で入れる年度か。 */
function opensByHand(db: DataDb, fiscalYearId: number): boolean {
  const years = db
    .select({ id: fiscalYears.id, startDate: fiscalYears.startDate })
    .from(fiscalYears)
    .all()
  const start = years.find((y) => y.id === fiscalYearId)?.startDate ?? ''
  return years.every((y) => y.startDate >= start)
}

/** 科目ごと・補助科目ごとの、日々の増減（開始残高を含む）。 */
function movements(db: DataDb, fiscalYearId: number, statuses: string[]): Map<number, BySub> {
  const opening = db
    .select()
    .from(openingBalances)
    .where(eq(openingBalances.fiscalYearId, fiscalYearId))
    .all()
    .map((o) => ({ ...o, date: OPENING }))
  const lines = db
    .select({
      accountId: journalLines.accountId,
      subAccountId: journalLines.subAccountId,
      date: journalEntries.entryDate,
      side: journalLines.side,
      amount: sql<number>`sum(${journalLines.amount})`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(eq(journalEntries.fiscalYearId, fiscalYearId), inArray(journalEntries.status, statuses)),
    )
    .groupBy(
      journalLines.accountId,
      journalLines.subAccountId,
      journalEntries.entryDate,
      journalLines.side,
    )
    .all()
  const accounts = new Map<number, BySub>()
  for (const { accountId, subAccountId, date, side, amount } of [...opening, ...lines])
    add(accounts, { accountId, subAccountId, date, change: side === 'debit' ? amount : -amount })
  return accounts
}

function add(
  accounts: Map<number, BySub>,
  {
    accountId,
    subAccountId,
    date,
    change,
  }: { accountId: number; subAccountId: number | null; date: string; change: number },
): void {
  const subs = accounts.get(accountId) ?? new Map<number | null, Days>()
  const days = subs.get(subAccountId) ?? new Map<string, number>()
  days.set(date, (days.get(date) ?? 0) + change)
  accounts.set(accountId, subs.set(subAccountId, days))
}
