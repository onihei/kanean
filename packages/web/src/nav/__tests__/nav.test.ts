import { describe, expect, it } from 'vitest'
import { findOptions } from '../../ui/inputs.js'
import { SCREEN_TARGETS } from '../nav.js'

describe('検索・移動', () => {
  const first = (text: string) => findOptions(SCREEN_TARGETS, text)[0]?.label

  it('画面と設定は、読みでもローマ字でも見つかる', () => {
    expect(first('しわけ')).toBe('仕訳入力')
    expect(first('しさんひょう')).toBe('試算表')
    expect(first('せいきゅうしょ')).toBe('請求書')
    expect(first('せってい')).toBe('設定')
    expect(first('kessan')).toBe('決算整理')
    expect(first('かんじょうかもく')).toBe('勘定科目')
    expect(first('みつもり')).toBe('見積書')
  })

  it('そこですることの言葉でも見つかり、当たった言葉が分かる', () => {
    expect(findOptions(SCREEN_TARGETS, '控除').slice(0, 2)).toMatchObject([
      { label: '所得税', matched: '控除' },
      { label: '決算書', matched: '青色申告特別控除' },
    ])
    expect(findOptions(SCREEN_TARGETS, 'ふるさと納税')[0]).toMatchObject({
      label: '所得税',
      matched: 'ふるさと納税',
    })
    expect(first('締め')).toBe('決算整理')
    expect(first('減価償却')).toBe('固定資産')
    expect(first('青色申告決算書')).toBe('決算書')
    expect(first('まとめて直す')).toBe('仕訳帳')
    expect(first('バックアップ')).toBe('データの保管')
    expect(first('請求書を作る')).toBe('請求書を作る')
  })

  it('どの項目も、読みで見つかる', () => {
    for (const t of SCREEN_TARGETS) {
      const reading = t.search.split(' ').find((part) => /^[ぁ-んー]+$/.test(part))
      expect(reading, t.label).toBeTruthy()
    }
  })
})
