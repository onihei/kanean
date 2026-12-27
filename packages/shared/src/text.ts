/** 文字を探したり比べたりするための形。全角と半角、大文字と小文字、ひらがなとカタカナの違いをそろえる。 */
export const foldText = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))

const LARGE: Record<string, string> = {
  ぁ: 'あ',
  ぃ: 'い',
  ぅ: 'う',
  ぇ: 'え',
  ぉ: 'お',
  っ: 'つ',
  ゃ: 'や',
  ゅ: 'ゆ',
  ょ: 'よ',
  ゎ: 'わ',
  ゕ: 'か',
  ゖ: 'け',
}

/**
 * 摘要などを探すための形。{@link foldText} に加えて、小さいかなと、長音・ハイフンの違いもそろえる。
 * 銀行やカードの明細は「スターバツクス」「カ-ド」のように書いてくるが、探す人はふつうの書き方で打つ。
 */
export const foldSearch = (text: string): string =>
  foldText(text)
    .replace(/[ぁぃぅぇぉっゃゅょゎゕゖ]/g, (c) => LARGE[c])
    .replace(/[-‐‑‒–—−]/g, 'ー')

/** 検索語を、空白で区切った言葉に分ける。すべての言葉が当たるものを探す。 */
export const searchWords = (query: string): string[] =>
  query.normalize('NFKC').split(/\s+/).filter(Boolean)

/** 半角カナの並びを全角にする（画面と紙に出すとき。取り込んだ元の文字は変えない）。 */
export const wideKana = (text: string): string =>
  text.replace(/[\uff61-\uff9f]+/g, (kana) => kana.normalize('NFKC'))

/** 「普通預金/三菱UFJ銀行」のように「科目/補助科目」とつないだ名前を分ける。補助科目の名前に「/」が入っていてもよい。 */
export function splitAccountLabel(label: string): [account: string, sub?: string] {
  const at = label.indexOf('/')
  return at < 0 ? [label] : [label.slice(0, at), label.slice(at + 1)]
}
