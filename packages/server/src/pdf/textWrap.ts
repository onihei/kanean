/**
 * 日本語の折り返し。行の頭に置けない文字（、。）など）は前の行に、行の終わりに置けない文字（「（など）は
 * 次の行に送る。英数字の続き（URL・型番など）は途中で切らず、1行に入らないときだけ切る。
 */

const NOT_AT_START = new Set(
  '、。，．,.・：；:;？！?!）)］]｝}〕〉》」』】ー々ゝゞヽヾぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ％%…‥〜～',
)
const NOT_AT_END = new Set('（([［{｛〔〈《「『【￥¥')

/** 分けてはいけないまとまりの列にする。 */
function chunks(line: string): string[] {
  const words = line.match(/[!-~]+|[\s\S]/gu) ?? []
  const out: string[] = []
  for (const w of words) {
    const prev = out.at(-1)
    if (prev !== undefined && (NOT_AT_START.has(w[0]) || NOT_AT_END.has(prev.at(-1)!)))
      out[out.length - 1] = prev + w
    else out.push(w)
  }
  return out
}

/** value を幅 width に収まる行に分ける。改行はそのまま改行にする。 */
export function wrapText(value: string, width: number, measure: (s: string) => number): string[] {
  return value.split(/\r?\n/).flatMap((paragraph) => {
    const lines: string[] = []
    let line = ''
    const push = (piece: string): void => {
      if (measure(line + piece) <= width) {
        line += piece
        return
      }
      if (line.trim() !== '') lines.push(line.trimEnd())
      line = piece.trimStart()
      // まとまりが1行に入らないときは、入るところまでで切る。
      while (measure(line) > width) {
        const chars = [...line]
        let n = chars.length - 1
        while (n > 1 && measure(chars.slice(0, n).join('')) > width) n--
        if (n < 1) break
        lines.push(chars.slice(0, n).join(''))
        line = chars.slice(n).join('')
      }
    }
    chunks(paragraph).forEach(push)
    lines.push(line)
    return lines
  })
}
