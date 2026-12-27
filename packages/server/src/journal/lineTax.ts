import { eq } from 'drizzle-orm'
import { categoryOnDate, FOOD_RATE_CUT, yen, type Rounding } from '@kanean/shared'
import { inclusiveTax } from '@kanean/core'
import type { DataDb, DataTx } from '../db/router.js'
import { accounts, businessSettings, subAccounts, taxCategories } from '../db/data/schema.js'

/**
 * 仕訳明細の税区分自動付与と税額算出（accounting-spec §4 / roadmap Phase1 F-JNL-3）。
 * - 税区分: 明示 > 推定（ルール・過去の仕訳）> 補助科目の既定 > 勘定科目の既定（default_tax_category_id はシード済）。
 *   明示でない軽減税率は、取引の日の税率に読み替える（飲食料品は令和9年4月から2年間 1%）。
 * - 税額: 課税区分のみ。**税込経理（既定）の内税逆算**。端数は
 *   売上=rounding_sales / 仕入=rounding_purchase（business_settings、既定 floor）。
 * - 非課税/対象外、または率なしは tax_amount=null。
 * - amount は記帳額（税込グロス）前提。税抜経理（本体・仮払/仮受の分離記帳, §4.1）は
 *   別フェーズ。現状 accounting_method は tax_included 固定運用のため内税逆算に統一する。
 */

export interface LineTaxInput {
  accountId: number
  subAccountId?: number | null
  /** 人が選んだ税区分（そのまま使う）。 */
  taxCategoryId?: number | null
  /** ルールや過去の仕訳から推定した税区分（既定より優先）。 */
  suggestedTaxCategoryId?: number | null
  /** 税込経理なら税込金額、税抜経理なら本体金額。 */
  amount: number
  /** 取引の日。 */
  date: string
}

export interface ResolvedLineTax {
  taxCategoryId: number | null
  taxAmount: number | null
}

const asRounding = (v: string | undefined): Rounding =>
  v === 'ceil' || v === 'round' ? v : 'floor'

export type LineTaxResolver = (input: LineTaxInput) => ResolvedLineTax

/** 同じ引数の読み出しを1度で済ませる。 */
function remember<K, V>(read: (key: K) => V): (key: K) => V {
  const known = new Map<K, V>()
  return (key) => {
    if (!known.has(key)) known.set(key, read(key))
    return known.get(key)!
  }
}

/** 明細の税区分と税額を決める。科目や税区分の読み出しを使い回すので、まとめて書き込むときは1つを続けて使う。 */
export function lineTaxResolver(db: DataDb | DataTx): LineTaxResolver {
  const categories = remember(() => db.select().from(taxCategories).all())
  const settings = remember(() => db.select().from(businessSettings).get())
  const accountOf = remember((id: number) =>
    db
      .select({ name: accounts.name, categoryId: accounts.defaultTaxCategoryId })
      .from(accounts)
      .where(eq(accounts.id, id))
      .get(),
  )
  const subOf = remember((id: number) =>
    db
      .select({ accountId: subAccounts.accountId, categoryId: subAccounts.defaultTaxCategoryId })
      .from(subAccounts)
      .where(eq(subAccounts.id, id))
      .get(),
  )
  const all = () => categories(undefined)

  /** 人が選んでいないときの税区分。 */
  const implied = ({ accountId, subAccountId, suggestedTaxCategoryId, date }: LineTaxInput) => {
    const account = accountOf(accountId)
    // 補助科目の既定は、その補助がこの科目のものであるときだけ使う（別の科目の補助の混入を防ぐ）。
    const sub = subAccountId == null ? undefined : subOf(subAccountId)
    const id =
      suggestedTaxCategoryId ??
      (sub?.accountId === accountId ? sub.categoryId : null) ??
      account?.categoryId
    const category = all().find((t) => t.id === id)
    return category && categoryOnDate(all(), category, date, account?.name ?? '')
  }

  return (input) => {
    const category =
      input.taxCategoryId == null ? implied(input) : all().find((t) => t.id === input.taxCategoryId)
    if (!category) return { taxCategoryId: null, taxAmount: null }
    if (category.rate === 1 && input.date < FOOD_RATE_CUT.from)
      throw new Error(`「${category.label}」は、2027年4月1日からの取引に使います`)
    if (category.taxability !== 'taxable' || !category.rate)
      return { taxCategoryId: category.id, taxAmount: null }
    const bs = settings(undefined)
    const rounding = asRounding(
      category.direction === 'sale' ? bs?.roundingSales : bs?.roundingPurchase,
    )
    return {
      taxCategoryId: category.id,
      taxAmount: inclusiveTax(yen(input.amount), category.rate, rounding),
    }
  }
}

/** 明細1行の税区分と税額を決める。 */
export const resolveLineTax = (db: DataDb | DataTx, input: LineTaxInput): ResolvedLineTax =>
  lineTaxResolver(db)(input)
