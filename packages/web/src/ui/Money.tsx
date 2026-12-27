import { yenText } from '../lib/format.js'

/**
 * 金額。マイナスは、帳簿・申告書と同じく △ で書く。0 は zero で差し替えられる。
 *
 * 赤くするのは、ふつうはマイナスにならない額がマイナスになったとき（赤字・残高不足）だけ。
 * 計算の途中で引く額と、もともと差し引く科目（減価償却累計額など）は、引く額を less で渡す。△ が付き、墨色のまま。
 */
export function Money({
  v,
  zero,
  unit = false,
  signed = false,
  less = false,
}: {
  v: number
  zero?: string
  unit?: boolean
  signed?: boolean
  less?: boolean
}) {
  if (v === 0 && zero !== undefined) return <span className="muted">{zero}</span>
  return (
    <span className={v < 0 && !less ? 'num neg' : 'num'}>
      {signed && v > 0 ? '+' : ''}
      {yenText(less ? 0 - v : v)}
      {unit && <span style={{ marginLeft: 2, fontSize: '0.72em', fontWeight: 500 }}>円</span>}
    </span>
  )
}
