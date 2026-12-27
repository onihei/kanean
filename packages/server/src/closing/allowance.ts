import { yen, type AllowanceState } from '@kanean/shared'
import { and, eq, inArray, ne } from 'drizzle-orm'
import { journalEntries, journalLines, openingBalances } from '../db/data/schema.js'
import { requireAccountIdByName, requireFiscalYear, taxYearOfFiscalYear } from '../db/lookups.js'
import type { DataDb } from '../db/router.js'
import { reserveAllowanceCalc } from '../reports/breakdowns.js'
import { taxProfile } from '../taxreturn/profile.js'
import {
  bookedClosingEntries,
  closingEntriesState,
  debitTo,
  replaceClosingEntries,
  type ClosingEntry,
} from './entries.js'

/**
 * 貸倒引当金（accounting-spec §1.3・所得税法52条2項、3項）。青色申告なら、年末の売掛金などの 5.5% までを
 * その年の経費にできる。経費にした額は、翌年の収入に戻す。
 *   借) 貸倒引当金 / 貸) 貸倒引当金戻入（去年の分。必ず入れる）
 *   借) 貸倒引当金繰入 / 貸) 貸倒引当金（今年の分。入れるかどうかは事業主が選ぶ）
 */
const ALLOWANCE = '貸倒引当金'
const PROVISION = '貸倒引当金繰入'
const REVERSAL = '貸倒引当金戻入'

/** 売掛金も、去年の分も、入っている仕訳も無ければ null。 */
export function allowanceState(db: DataDb, fiscalYearId: number): AllowanceState | null {
  const provisionId = requireAccountIdByName(db, PROVISION)
  const { receivables, limit, carried } = basis(db, fiscalYearId)
  const booked = bookedClosingEntries(db, fiscalYearId, 'allowance')
  const manual = hasManualEntries(db, fiscalYearId)
  if (limit === 0 && carried === 0 && booked.length === 0 && !manual) return null
  const provision = booked.find((e) => e.lines.some((l) => l.accountId === provisionId))
  return {
    receivables,
    limit,
    carried,
    provided: provision ? yen(debitTo(provisionId)(provision)) : null,
    upToDate:
      manual ||
      closingEntriesState(
        plan(db, fiscalYearId, provision !== undefined),
        booked,
        debitTo(provisionId),
      ).upToDate,
    manual,
  }
}

/** 去年の分を収入に戻す仕訳と、provide なら今年の分を経費にする仕訳を入れる（入っていれば入れ替える）。 */
export function postAllowance(db: DataDb, fiscalYearId: number, provide: boolean): void {
  if (hasManualEntries(db, fiscalYearId))
    throw new Error(
      '貸倒引当金の仕訳が、仕訳入力ですでに入っています。二重にならないよう、先にその仕訳を消してください',
    )
  if (provide && taxProfile(db, fiscalYearId).filingType !== 'blue')
    throw new Error('売掛金の5.5%を貸倒引当金にできるのは、青色申告の人だけです')
  if (provide && basis(db, fiscalYearId).limit === 0)
    throw new Error('年末の売掛金が無いので、貸倒引当金にする額がありません')
  const fiscalYear = requireFiscalYear(db, fiscalYearId)
  const entries = plan(db, fiscalYearId, provide)
  db.transaction((tx) => replaceClosingEntries(tx, fiscalYear, 'allowance', entries))
}

function plan(db: DataDb, fiscalYearId: number, provide: boolean): ClosingEntry[] {
  const { limit, carried } = basis(db, fiscalYearId)
  const allowance = requireAccountIdByName(db, ALLOWANCE)
  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const entry = (
    ref: string,
    description: string,
    debit: number,
    credit: number,
    amount: number,
  ): ClosingEntry[] =>
    amount > 0
      ? [
          {
            ref: `${fiscalYearId}/${ref}`,
            description,
            lines: [
              { side: 'debit', accountId: debit, amount },
              { side: 'credit', accountId: credit, amount },
            ],
          },
        ]
      : []
  return [
    ...entry(
      'reversal',
      `貸倒引当金の戻し入れ（${year - 1}年分）`,
      allowance,
      requireAccountIdByName(db, REVERSAL),
      carried,
    ),
    ...(provide
      ? entry(
          'provision',
          `貸倒引当金の繰り入れ（年末の売掛金などの5.5%）`,
          requireAccountIdByName(db, PROVISION),
          allowance,
          limit,
        )
      : []),
  ]
}

/** 計算のもと。年末の売掛金などと、今年の上限と、期首に残っている去年の分。 */
function basis(
  db: DataDb,
  fiscalYearId: number,
): Pick<AllowanceState, 'receivables' | 'limit' | 'carried'> {
  const { grossReceivables, limit } = reserveAllowanceCalc(db, fiscalYearId)
  const blue = taxProfile(db, fiscalYearId).filingType === 'blue'
  const opening = db
    .select({ side: openingBalances.side, amount: openingBalances.amount })
    .from(openingBalances)
    .where(
      and(
        eq(openingBalances.fiscalYearId, fiscalYearId),
        eq(openingBalances.accountId, requireAccountIdByName(db, ALLOWANCE)),
      ),
    )
    .all()
  return {
    receivables: grossReceivables,
    limit: yen(blue ? Math.max(0, limit) : 0),
    carried: yen(
      Math.max(
        0,
        opening.reduce((s, r) => s + (r.side === 'credit' ? r.amount : -r.amount), 0),
      ),
    ),
  }
}

/** 貸倒引当金に、決算の手順のほかから入れた仕訳があるか。 */
function hasManualEntries(db: DataDb, fiscalYearId: number): boolean {
  const accountIds = [ALLOWANCE, PROVISION, REVERSAL].map((name) =>
    requireAccountIdByName(db, name),
  )
  return (
    db
      .select({ id: journalLines.id })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(
        and(
          eq(journalEntries.fiscalYearId, fiscalYearId),
          ne(journalEntries.source, 'allowance'),
          inArray(journalLines.accountId, accountIds),
        ),
      )
      .get() !== undefined
  )
}
