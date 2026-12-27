import { foldSearch, foldText, searchWords } from '@kanean/shared'
import type { DraftLineView, DraftView, LinkedService, RuleInput } from '../api.js'

/** 取込の確認画面の判断（どの下書きに何をすればよいか）。 */

/** 科目が決まるまでの置き場所。 */
export const SUSPENSE = '未確定勘定'

/** choose＝科目を選ぶ、check＝推測なので確かめる、ready＝そのまま確定してよい。 */
export type ReviewState = 'choose' | 'check' | 'ready'

export const REVIEW_LABEL: Record<ReviewState, string> = {
  choose: '科目を選ぶ',
  check: '確かめる',
  ready: '確定できる',
}

/**
 * 1つの科目欄で直せる下書きの、取り込んだ口座の行と相手の行。
 * 手入力・口座間の振替・科目を分けた仕訳は1つの欄に収まらないので null（詳細で直す）。
 */
export function inlineLines(d: DraftView): { own: DraftLineView; counter: DraftLineView } | null {
  if (d.rawId === null || d.source === 'transfer' || d.lines.length !== 2) return null
  return { own: d.lines[0], counter: d.lines[1] }
}

export const isUndecided = (d: DraftView): boolean =>
  d.lines.some((l) => l.accountName === SUSPENSE)

export function reviewState(d: DraftView): ReviewState {
  if (d.suggestion) return 'check'
  if (isUndecided(d)) return 'choose'
  return d.edited || d.source === 'transfer' || d.origin.confidence === 'high' ? 'ready' : 'check'
}

/** 口座のお金の動き。帳簿の借方が増える側（入金・返金）なら in。 */
export const flowOf = (d: DraftView): 'in' | 'out' => (d.lines[0]?.side === 'debit' ? 'in' : 'out')

const FLOW_LABEL: Record<NonNullable<LinkedService['kind']>, Record<'in' | 'out', string>> = {
  bank: { in: '入金', out: '出金' },
  card: { in: '返金', out: '利用' },
  ec: { in: '返金', out: '購入' },
}
export const flowLabel = (flow: 'in' | 'out', kind: LinkedService['kind'] = 'bank'): string =>
  FLOW_LABEL[kind][flow]

/** 摘要から、日付や番号のように毎回変わる部分を除いたもの（「デンキダイ 5ガツ」と「デンキダイ 6ガツ」を同じに見る）。 */
const descriptionKey = (d: DraftView): string =>
  foldText(d.description ?? '').replace(/[\d\s/.:*#-]+/g, '')

/** 同じ相手の、同じ向きの取引。1件の科目を決めたとき、残りにもまとめて当てる。 */
export function similarDrafts(target: DraftView, drafts: readonly DraftView[]): DraftView[] {
  const key = descriptionKey(target)
  if (key.length < 2) return []
  return drafts.filter(
    (d) =>
      d.id !== target.id &&
      !d.suggestion &&
      !d.edited &&
      inlineLines(d) &&
      flowOf(d) === flowOf(target) &&
      descriptionKey(d) === key,
  )
}

/** この下書きの明細から作るルールの、最初の条件。摘要は、余分なところを利用者が削って使う。 */
export function ruleFor(d: DraftView): Partial<RuleInput> {
  const matchValue = (d.description ?? '').normalize('NFKC')
  const counter = inlineLines(d)?.counter
  if (!counter || isUndecided(d)) return { matchValue, direction: flowOf(d) }
  return {
    matchValue,
    direction: flowOf(d),
    resultAccountId: counter.accountId,
    resultSubAccountId: counter.subAccountId,
  }
}

/** 検索の文字に当たるか（摘要・科目・金額）。 */
export function matchesText(d: DraftView, query: string): boolean {
  const terms = searchWords(query).map(foldSearch)
  const target = foldSearch(
    [d.description, ...d.lines.flatMap((l) => [l.accountName, l.subAccountName, l.amount])]
      .filter(Boolean)
      .join(' '),
  )
  return terms.every((t) => target.includes(t.replace(/,/g, '')))
}
