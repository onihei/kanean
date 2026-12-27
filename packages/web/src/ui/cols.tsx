/**
 * 表の列の幅。
 *
 * 表は、列の幅を先に決めて組む（table-layout: fixed。行が替わっても列が動かず、行の多い元帳でも速い）。
 * 金額や番号は「…」で欠けると別の数に見えるので、いちばん長い中身がそのまま入る幅にする。
 * 残りの幅は、幅を決めない列（摘要など）に回る。
 */

/** 文字の並びの幅。数字1つの幅（ch）を1として数える。 */
export function widthOf(text: string): number {
  let wide = 0
  for (const c of text)
    wide += ',./'.includes(c) ? 0.5 : c <= '~' ? 1 : c >= '｡' && c <= 'ﾟ' ? 0.8 : 1.6
  return wide
}

/** 金額の幅。桁の数だけで決まるので、文字にせずに数える。 */
export function widthOfYen(v: number): number {
  const digits = String(Math.abs(v)).length
  return digits + Math.floor((digits - 1) / 3) * 0.5 + (v < 0 ? 1.25 : 0)
}

const widest = <T,>(items: Iterable<T>, of: (item: T) => number): number => {
  let max = 0
  for (const item of items) max = Math.max(max, of(item))
  return max
}
const cell = (ch: number): string => `calc(${ch.toFixed(2)}ch + 2 * var(--cell-x) + 1px)`

type Amounts = Iterable<number | null | undefined>
/** 金額がどれも入る幅。合計の行の太字（1割弱広い）でも欠けないようにする。 */
export const yenCell = (values: Amounts): string =>
  cell(widest(values, (v) => (v == null ? 0 : widthOfYen(v))) * 1.07)

/** 金額の列。least までは、どの表でも同じ幅。桁の多い額があれば広がる。 */
export const YenCol = ({
  values,
  least = 'var(--col-yen)',
}: {
  values: Amounts
  least?: string
}) => <col style={{ width: `max(${least}, ${yenCell(values)})` }} />

/** 文字の列。中身が入る幅にする。most を決めると、それより広げない（切れた文字は、指すと全文が出る）。 */
export function TextCol({
  texts,
  least = '0px',
  most,
}: {
  texts: Iterable<string | null | undefined>
  least?: string
  most?: string
}) {
  const width = `max(${least}, ${cell(widest(texts, (t) => (t ? widthOf(t) : 0)))})`
  return <col style={{ width: most ? `min(${most}, ${width})` : width }} />
}
