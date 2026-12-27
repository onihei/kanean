import { type FamilyWorkers, type Yen, yen } from '@kanean/shared'
import type { Side } from './ledger.js'
import { blueDeductionLimits } from './taxYear.js'

/**
 * 個人事業特有の期末処理（accounting-spec §1.3）。
 *
 * 事業主貸／事業主借／控除前所得金額を期末に **元入金** へ振り替えた結果としての
 * 「翌期首の元入金」を算出する純関数。
 *
 *   翌期首元入金 = 前期末元入金 + 当期所得 + 事業主借 − 事業主貸
 *
 * すべて円整数入力なので丸めは発生しない（中間で非整数が生じれば yen() が弾く）。
 *
 * 注意（legalRisk:high）: 本算出は **翌期 opening_balances の元入金を決める計算** であり、
 * 当年度の仕訳起票は行わない（決算書・貸借の期末表示＝事業主貸借／控除前所得の連結を
 * 壊さないため）。税理士サインオフを経るまで確定値として扱わない。
 */
export interface CapitalRollforwardInput {
  /** 前期末元入金（＝当年度期首の元入金 opening balance）。 */
  priorMotoire: Yen
  /** 当期所得（控除前所得金額 ㊸ ＝ 損益計算書の当期所得）。負値可。 */
  incomeBeforeDeduction: Yen
  /** 事業主借 期末残高（貸方正の残高）。 */
  ownerLoan: Yen
  /** 事業主貸 期末残高（借方正の残高）。 */
  ownerDraw: Yen
}

export interface CapitalRollforwardResult {
  /** 翌期首の元入金。 */
  nextMotoire: Yen
  /** 当期の元入金増減（＝ 当期所得 + 事業主借 − 事業主貸）。 */
  netChange: Yen
  /** 入力の内訳（表示・検算用にそのまま返す）。 */
  priorMotoire: Yen
  incomeBeforeDeduction: Yen
  ownerLoan: Yen
  ownerDraw: Yen
}

/** §1.3 元入金振替の翌期首残高を算出する（純関数）。 */
export function ownerCapitalRollforward(input: CapitalRollforwardInput): CapitalRollforwardResult {
  const { priorMotoire, incomeBeforeDeduction, ownerLoan, ownerDraw } = input
  const netChange = yen(incomeBeforeDeduction + ownerLoan - ownerDraw)
  const nextMotoire = yen(priorMotoire + netChange)
  return { nextMotoire, netChange, priorMotoire, incomeBeforeDeduction, ownerLoan, ownerDraw }
}

/**
 * 青色申告特別控除（㊹）と所得金額（㊺）の判定（青色決算書 損益・form-mapping §1.1）。
 *
 *   ㊸ 控除前所得金額 → ㊹ 青色申告特別控除額 → ㊺ 所得金額 = ㊸ − ㊹
 *
 * 控除限度額は年分と要件で決まる（数値は taxYear.ts の blueDeductionLimits）:
 *   - 白色（filingType='white'）→ 0（青色申告特別控除は青色のみ）
 *   - 青色 + 簡易簿記 / 現金主義 → 100,000
 *   - 青色 + 複式簿記 → 期限内の e-Tax 提出と、優良な電子帳簿の有無で段階が変わる
 *       令和8年分まで: どちらかを満たせば 650,000 / どちらも無ければ 550,000
 *       令和9年分から: 両方で 750,000 / e-Tax だけで 650,000 / 書面提出は 100,000
 *   - 控除額 = min(限度額, max(0, 控除前所得))（赤字なら0・控除は所得を超えない）
 *
 * ⚠️ legalRisk:high — 要件（複式簿記・貸借対照表添付・期限内提出・優良電子帳簿）は
 *    税理士サインオフ対象。本関数は与えられた要件フラグから機械的に算出するだけで、要件充足の
 *    事実認定は呼び出し側／申告者の責任。複数所得（不動産＋事業）の合算・順序は対象外（事業所得単独前提）。
 */
export type BookkeepingMethod = 'double_entry' | 'simple' | 'cash'

export interface BlueDeductionInput {
  /** 年分（西暦）。限度額と要件が年分で変わる。 */
  year: number
  /** ㊸ 控除前所得金額（損益計算書の当期所得。負値＝赤字可）。 */
  incomeBeforeDeduction: Yen
  /** 申告区分（青色/白色）。 */
  filingType: 'blue' | 'white'
  /** 記帳方法（簡易簿記・現金主義は10万円まで）。 */
  bookkeeping: BookkeepingMethod
  /** 期限内に e-Tax で提出する（申告書・貸借対照表・損益計算書）。 */
  eTax: boolean
  /** 優良な電子帳簿の要件を満たして保存している（届出済み）。 */
  qualifiedBooks: boolean
}

export interface BlueDeductionResult {
  /** 控除限度額。 */
  limit: Yen
  /** ㊹ 青色申告特別控除額（= min(限度額, max(0, ㊸))）。 */
  deduction: Yen
  /** ㊺ 所得金額（= ㊸ − ㊹）。 */
  incomeAfter: Yen
  /** 判定根拠（表示用）。 */
  basis: string
  /** 要件を足すと限度額が上がる場合の、次の段階（上がらなければ null）。 */
  upgrade: { limit: Yen; condition: string } | null
  /** e-Tax を使わず、紙で出したときの限度額。 */
  paperLimit: Yen
}

/**
 * 年度繰越（year-end rollover）の純関数（accounting-spec §1.3 / §5.2）。
 *
 * 当期の資産・負債科目の期末残高を翌期 opening_balances へ繰越し、資本は元入金1本に集約する
 * （事業主貸・事業主借・控除前所得は元入金へ振替済み＝翌期は繰越さない）。
 * 翌期首BSの貸借一致は nextMotoire（§1.3）が貸借差を吸収して成立する。
 */

export interface OpeningSide {
  side: Side
  amount: Yen
}

/**
 * normal_balance 方向の符号付き残高を opening_balances の (side, amount) に変換する。
 * balance>=0 は normal 側、balance<0 は反対側（評価勘定・マイナス残高も正しく変換）。
 */
export function toOpeningSide(normalBalance: Side, balance: Yen): OpeningSide {
  const onNormalSide = balance >= 0
  const side: Side = onNormalSide ? normalBalance : normalBalance === 'debit' ? 'credit' : 'debit'
  return { side, amount: yen(Math.abs(balance)) }
}

export interface RolloverAccountRow {
  accountId: number
  /** 補助科目ID（補助科目なしの残高は null）。補助科目別の内訳行として渡す。 */
  subAccountId?: number | null
  normalBalance: Side
  /** 期末残高（normal_balance 方向・符号付き）。 */
  balance: Yen
}

export interface RolloverOpeningBalance {
  accountId: number
  subAccountId: number | null
  side: Side
  amount: Yen
}

export interface RolloverInput {
  /** 当期の資産・負債科目の期末残高（資本科目は渡さない）。 */
  assetLiabilityRows: RolloverAccountRow[]
  /** 元入金の勘定科目ID。 */
  motoireAccountId: number
  /** 翌期首の元入金（ownerCapitalRollforward の結果＝§1.3）。 */
  nextMotoire: Yen
}

/**
 * 翌期 opening_balances 候補を生成する。資産・負債は期末残高をそのまま繰越（残高0は省略）、
 * 元入金は nextMotoire で1行（0なら省略）。事業主貸/事業主借は呼び出し側が assetLiabilityRows に
 * 含めない（＝翌期リセット）。
 * 補助科目レベルの繰越は呼び出し側が (勘定科目, 補助科目) 粒度の内訳行を渡すことで表現する
 * （補助元帳の期首繰越が翌期に引き継がれる）。
 */
export function rolloverOpeningBalances(input: RolloverInput): RolloverOpeningBalance[] {
  const out: RolloverOpeningBalance[] = []
  for (const r of input.assetLiabilityRows) {
    if (r.balance === 0) continue
    const { side, amount } = toOpeningSide(r.normalBalance, r.balance)
    out.push({ accountId: r.accountId, subAccountId: r.subAccountId ?? null, side, amount })
  }
  if (input.nextMotoire !== 0) {
    const { side, amount } = toOpeningSide('credit', input.nextMotoire)
    out.push({ accountId: input.motoireAccountId, subAccountId: null, side, amount })
  }
  return out
}

const manYen = (n: number): string => `${n / 10_000}万円`

/** 複式簿記の青色申告: 要件の組み合わせから、限度額・根拠・次の段階を決める。 */
function doubleEntryLimit(
  year: number,
  eTax: boolean,
  qualifiedBooks: boolean,
): { limit: number; basis: string; upgrade: BlueDeductionResult['upgrade']; paperLimit: number } {
  const limits = blueDeductionLimits(year)
  const limitOf = (e: boolean, b: boolean): number =>
    e && b ? limits.eTaxAndBooks : e ? limits.eTax : b ? limits.books : limits.paper
  const limit = limitOf(eTax, qualifiedBooks)
  const met = [eTax && '期限内のe-Tax提出', qualifiedBooks && '優良な電子帳簿']
    .filter(Boolean)
    .join('・')
  const candidates = [
    { limit: limitOf(true, qualifiedBooks), condition: '期限内にe-Taxで提出する' },
    { limit: limitOf(eTax, true), condition: '優良な電子帳簿の要件を満たす' },
  ]
  const next = candidates.find((c) => c.limit > limit)
  return {
    limit,
    basis: `青色・複式簿記・${met || '書面提出'}（${manYen(limit)}）`,
    upgrade: next ? { limit: yen(next.limit), condition: next.condition } : null,
    paperLimit: limitOf(false, qualifiedBooks),
  }
}

/** 事業専従者控除の1人あたりの上限（配偶者・そのほかの家族）。 */
const FAMILY_WORKER_LIMIT = { spouse: 860_000, other: 500_000 }

/**
 * 白色申告の事業専従者控除（所得税法57条3項）。1人ごとに、上の上限と、
 * 控除前の所得を「専従者の人数 ＋ 1」で割った額（1円未満切捨て）の低いほう。赤字なら 0。
 */
export function familyWorkerDeduction(
  incomeBeforeDeduction: Yen,
  { spouse, others }: FamilyWorkers,
): Yen {
  const share = Math.floor(Math.max(0, incomeBeforeDeduction) / (Number(spouse) + others + 1))
  return yen(
    (spouse ? Math.min(FAMILY_WORKER_LIMIT.spouse, share) : 0) +
      others * Math.min(FAMILY_WORKER_LIMIT.other, share),
  )
}

export function blueSpecialDeduction(input: BlueDeductionInput): BlueDeductionResult {
  const { year, incomeBeforeDeduction, filingType, bookkeeping, eTax, qualifiedBooks } = input
  const { limit, basis, upgrade, paperLimit } =
    filingType !== 'blue'
      ? { limit: 0, basis: '白色申告（青色申告特別控除なし）', upgrade: null, paperLimit: 0 }
      : bookkeeping !== 'double_entry'
        ? {
            limit: 100_000,
            basis: '青色・簡易簿記/現金主義（10万円）',
            upgrade: null,
            paperLimit: 100_000,
          }
        : doubleEntryLimit(year, eTax, qualifiedBooks)

  const deduction = Math.min(limit, Math.max(0, incomeBeforeDeduction))
  return {
    limit: yen(limit),
    deduction: yen(deduction),
    incomeAfter: yen(incomeBeforeDeduction - deduction),
    basis,
    upgrade,
    paperLimit: yen(paperLimit),
  }
}
