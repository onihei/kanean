import { describe, expect, it } from 'vitest'
import { foldSearch, foldText, searchWords, splitAccountLabel, wideKana } from '../text.js'

describe('文字の比べ方', () => {
  it('全角と半角・大文字と小文字・ひらがなとカタカナをそろえる', () => {
    expect(foldText('ﾔﾁﾝ ＡＢｃ')).toBe('やちん abc')
  })

  it('探すときは、小さいかなと長音の書き方の違いも見ない', () => {
    expect(foldSearch('スターバックス')).toBe(foldSearch('スタ-バツクス'))
  })

  it('検索語は、空白で分ける', () => {
    expect(searchWords('　見本  12月 ')).toEqual(['見本', '12月'])
  })

  it('半角カナだけを全角にする', () => {
    expect(wideKana('ﾌﾘｺﾐ ABC ｱｵﾊﾞ')).toBe('フリコミ ABC アオバ')
  })
})

describe('科目と補助科目をつないだ名前', () => {
  it('はじめの「/」だけで分ける', () => {
    expect(splitAccountLabel('普通預金/UFJ/事業用')).toEqual(['普通預金', 'UFJ/事業用'])
    expect(splitAccountLabel('bank_ufj-1')).toEqual(['bank_ufj-1'])
  })
})
