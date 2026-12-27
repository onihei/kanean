import { describe, expect, it } from 'vitest'
import { searchTarget } from '../../lib/kana.js'
import { findOptions, type ComboOption } from '../inputs.js'

const option = (
  key: string,
  name: string,
  reading: string,
  over: Partial<ComboOption> = {},
): ComboOption => ({ key, label: name, search: searchTarget(name, reading), ...over })
const keys = (options: ComboOption[], text: string) => findOptions(options, text).map((o) => o.key)

describe('候補の並べ方', () => {
  const gaichu = option('gaichu', '外注工賃', 'がいちゅうこうちん')
  const songai = option('songai', '損害保険料', 'そんがいほけんりょう', { weight: 9 })
  const zappi = option('zappi', '雑費', 'ざっぴ', {
    words: [{ label: '町内会費', search: searchTarget('町内会費', 'ちょうないかいひ') }],
  })
  const kaigi = option('kaigi', '会議費', 'かいぎひ')

  it('語の頭から当たるもの、よく使うもの、言い換えで当たるものの順に並べる', () => {
    expect(keys([songai, gaichu], 'gai')).toEqual(['gaichu', 'songai'])
    expect(keys([zappi, kaigi], 'かい')).toEqual(['kaigi', 'zappi'])
    const used = { ...kaigi, key: 'used', weight: 3 }
    expect(keys([kaigi, used], 'かい')).toEqual(['used', 'kaigi'])
  })

  it('言い換えで当たったら、当たった言葉を添える', () => {
    expect(findOptions([zappi], '町内会')).toEqual([{ ...zappi, matched: '町内会費' }])
    expect(findOptions([zappi], 'ざっぴ')).toEqual([zappi])
    expect(findOptions([zappi], 'ないなまえ')).toEqual([])
  })
})
