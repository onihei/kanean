import { foldText } from '@kanean/shared'

/** 候補の検索。漢字・かな・カナ・ローマ字のどれで打っても、名前か読みに当たるようにする。 */

const SYLLABLES = new Map([
  ['shi', 'し'],
  ['chi', 'ち'],
  ['tsu', 'つ'],
  ['thi', 'てぃ'],
  ['dhi', 'でぃ'],
  ['wi', 'うぃ'],
  ['we', 'うぇ'],
  ['nn', 'ん'],
  ['-', 'ー'],
])
const addRow = (consonant: string, kana: string): void => {
  ;[...'aiueo'].forEach((v, i) => {
    const k = kana.split(' ')[i]
    if (k && k !== '-') SYLLABLES.set(consonant + v, k)
  })
}
addRow('', 'あ い う え お')
addRow('k', 'か き く け こ')
addRow('s', 'さ し す せ そ')
addRow('t', 'た ち つ て と')
addRow('n', 'な に ぬ ね の')
addRow('h', 'は ひ ふ へ ほ')
addRow('m', 'ま み む め も')
addRow('y', 'や - ゆ - よ')
addRow('r', 'ら り る れ ろ')
addRow('w', 'わ - - - を')
addRow('g', 'が ぎ ぐ げ ご')
addRow('z', 'ざ じ ず ぜ ぞ')
addRow('d', 'だ ぢ づ で ど')
addRow('b', 'ば び ぶ べ ぼ')
addRow('p', 'ぱ ぴ ぷ ぺ ぽ')
addRow('f', 'ふぁ ふぃ ふ ふぇ ふぉ')
addRow('j', 'じゃ じ じゅ じぇ じょ')
for (const [c, k] of [
  ['ky', 'き'],
  ['sy', 'し'],
  ['sh', 'し'],
  ['ty', 'ち'],
  ['ch', 'ち'],
  ['ny', 'に'],
  ['hy', 'ひ'],
  ['my', 'み'],
  ['ry', 'り'],
  ['gy', 'ぎ'],
  ['zy', 'じ'],
  ['jy', 'じ'],
  ['by', 'び'],
  ['py', 'ぴ'],
]) {
  addRow(c, `${k}ゃ - ${k}ゅ ${k}ぇ ${k}ょ`)
}

/** 打ちかけの子音の先に来るかな（「sh」なら「し」、「m」なら「まみむめも」）。 */
const NEXT = new Map<string, string>()
for (const [roman, [first]] of SYLLABLES) {
  for (let n = 1; n < roman.length; n++) {
    const typed = roman.slice(0, n)
    const heads = NEXT.get(typed) ?? ''
    if (!heads.includes(first)) NEXT.set(typed, heads + first)
  }
}

/** ローマ字をひらがなへ。next は、打ちかけの子音の先に来るかな。ローマ字として読めないつづり（「ufj」「jcb」）は null。 */
export function readRomaji(text: string): { kana: string; next: string } | null {
  let kana = ''
  let rest = text
  while (rest) {
    // 「konna」の nn は、ん と な行
    const roman = [3, 2, 1]
      .map((n) => rest.slice(0, n))
      .find((s) => SYLLABLES.has(s) && !(s === 'nn' && /^nn[aiueoy]/.test(rest)))
    if (roman) kana += SYLLABLES.get(roman)
    else if (NEXT.has(rest)) return { kana, next: NEXT.get(rest)! }
    else if (rest[0] === 'n') kana += 'ん'
    else if (rest[0] === rest[1] || rest.startsWith('tch')) kana += 'っ'
    else if (rest[0] !== "'") return null
    rest = rest.slice(roman?.length ?? 1)
  }
  return { kana, next: '' }
}

/** 長音のゆれを畳む（「こうつうひ」と「kotsuhi」を同じに見る）。 */
const foldLongVowels = (kana: string): string =>
  kana
    .replace(/ー/g, '')
    .replace(/([おこそとのほもよろをごぞどぼぽょうくすつぬふむゆるぐずづぶぷゅ])う/g, '$1')
    .replace(/おお/g, 'お')

/** 検索される側の文字列（名前と読みをつなげて1回だけ作っておく）。 */
export function searchTarget(...parts: (string | null | undefined)[]): string {
  const text = foldText(parts.filter(Boolean).join(' '))
  return `${text} ${foldLongVowels(text)}`
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 濁点を外す。連濁などで読みがゆれる語（未払金は「みはらい」とも「みばらい」とも読む）を同じに見る。 */
const unvoiced = (text: string): string => text.normalize('NFD').replace(/[\u3099\u309a]/g, '')

/** ローマ字で打たれた語が指すかなの形。「kaigi」は「かいぎょう」には当てない（その先を打つなら「kaigyo」になる）。 */
function romajiPattern(term: string): string | null {
  const read = readRomaji(term)
  return (
    read && foldLongVowels(read.kana) + (read.next ? `[${read.next}]` : '(?![ゃゅょぁぃぅぇぉ])')
  )
}

/**
 * 打たれた文字への当たり具合を答える関数を作る。小さいほどよく当たり、当たらなければ null。
 * 語の頭から当たれば 0、途中なら 1。空白で区切った語はすべて含むこと（当たり具合は足し合わせる）。空なら何にでも 0。
 * loose なら、濁点の有る無しを見ない。
 */
export function ranker(query: string, loose = false): (target: string) => number | null {
  const same = loose ? unvoiced : (text: string) => text
  const patterns = foldText(query)
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => {
      const latin = /^[a-z'-]+$/.test(term)
      const kana = latin ? romajiPattern(term) : escaped(foldLongVowels(term))
      const found = [same(escaped(term)), kana && same(kana)].filter(Boolean)
      // 「三菱UFJ銀行」の UFJ のように、漢字に続くつづりも語の頭とみる。
      const heads = found.map((p, i) => (latin && i === 0 ? `(?<![a-z])${p}` : `(?:^|\\s)${p}`))
      return { head: new RegExp(heads.join('|')), anywhere: new RegExp(found.join('|')) }
    })
  return (text) => {
    const target = same(text)
    let score = 0
    for (const { head, anywhere } of patterns) {
      if (head.test(target)) continue
      if (!anywhere.test(target)) return null
      score++
    }
    return score
  }
}

/** 打たれた文字に当たるかを答える関数を作る（{@link ranker}）。 */
export function matcher(query: string): (target: string) => boolean {
  const [exact, loose] = [ranker(query), ranker(query, true)]
  return (target) => exact(target) !== null || loose(target) !== null
}
