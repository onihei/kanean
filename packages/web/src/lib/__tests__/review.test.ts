import { describe, expect, it } from 'vitest'
import type { DraftLineView, DraftSuggestion, DraftView } from '../../api.js'
import { flowOf, inlineLines, matchesText, reviewState, similarDrafts } from '../review.js'

let id = 0
const line = (side: 'debit' | 'credit', accountName: string, amount = 1000): DraftLineView => ({
  ...({} as DraftLineView),
  side,
  accountName,
  subAccountName: null,
  amount,
})
const draft = (over: Partial<DraftView> = {}): DraftView => ({
  id: ++id,
  entryDate: '2026-12-01',
  description: 'デンキダイ 12ガツ',
  source: 'import',
  origin: { reason: null, confidence: 'medium', evidence: null } as DraftView['origin'],
  rawId: id,
  edited: false,
  suggestion: null,
  card: null,
  lines: [line('credit', '普通預金'), line('debit', '水道光熱費')],
  ...over,
})
const origin = (confidence: 'high' | 'medium' | null) =>
  ({ reason: null, confidence, evidence: null }) as DraftView['origin']

describe('確認待ちの仕分け', () => {
  it('科目が決まっていない・推測・そのまま確定してよい', () => {
    expect(
      reviewState(
        draft({
          lines: [line('credit', '普通預金'), line('debit', '未確定勘定')],
          origin: origin('high'),
        }),
      ),
    ).toBe('choose')
    expect(reviewState(draft())).toBe('check')
    expect(reviewState(draft({ origin: origin('high') }))).toBe('ready')
    expect(reviewState(draft({ edited: true }))).toBe('ready')
  })

  it('候補があれば、確度が高くても人が確かめる', () => {
    const suggestion: DraftSuggestion = {
      kind: 'transfer',
      outRawId: 1,
      inRawId: 2,
      label: '普通預金/貯蓄用',
      confidence: 'high',
    }
    expect(reviewState(draft({ suggestion, origin: origin('high') }))).toBe('check')
  })

  it('1つの科目欄で直せるのは、取り込んだ2行の仕訳だけ', () => {
    expect(inlineLines(draft())?.counter.accountName).toBe('水道光熱費')
    expect(inlineLines(draft({ rawId: null }))).toBeNull()
    expect(inlineLines(draft({ source: 'transfer' }))).toBeNull()
    expect(
      inlineLines(
        draft({
          lines: [line('credit', '普通預金'), line('debit', '水道光熱費'), line('debit', '通信費')],
        }),
      ),
    ).toBeNull()
  })

  it('同じ摘要は、月や番号が違っても同じ相手とみる。向きが違うもの・直したものは除く', () => {
    const target = draft()
    const same = draft({ description: 'デンキダイ 11ガツ' })
    const others = [
      draft({ description: 'ガスダイ 12ガツ' }),
      draft({ edited: true }),
      draft({ lines: [line('debit', '普通預金'), line('credit', '事業主借')] }),
      draft({
        suggestion: { kind: 'transfer', outRawId: 1, inRawId: 2, label: '', confidence: 'high' },
      }),
    ]
    expect(similarDrafts(target, [target, same, ...others]).map((d) => d.id)).toEqual([same.id])
    expect(
      similarDrafts(draft({ description: '12/01 #3' }), [draft({ description: '12/02 #4' })]),
    ).toEqual([])
  })

  it('摘要・科目・金額で探せる', () => {
    const d = draft({
      lines: [line('credit', '普通預金', 12800), line('debit', '水道光熱費', 12800)],
    })
    for (const q of ['でんきだい', '水道', '12,800', 'デンキ 12800', ''])
      expect(matchesText(d, q), q).toBe(true)
    expect(matchesText(d, 'ガス')).toBe(false)
    expect(flowOf(d)).toBe('out')
  })
})
