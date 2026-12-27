/** 金額・サイズ・期間の書き方。 */

/** 金額の文字（単位なし）。負の数は帳簿・申告書と同じく △ を付ける。 */
export const yenText = (n: number): string =>
  n < 0 ? `△${(-n).toLocaleString()}` : n.toLocaleString()

/** 文の中に置く金額（単位つき）。 */
export const yen = (n: number): string => `${yenText(n)}円`

/** 打たれた・貼り付けられた文字を円の整数にする。区切りや円記号は読み飛ばし、小数点から先は捨てる。数字が無ければ null。 */
export function parseMoney(text: string, negative = false): number | null {
  const t = text.normalize('NFKC')
  const digits = t.replace(/\..*$/, '').replace(/\D/g, '').slice(0, 12)
  if (digits === '') return null
  return Number(digits) * (negative && /^\s*[-−ー△▲]/.test(t) ? -1 : 1)
}

export const fmtSize = (n: number | null) =>
  n == null
    ? ''
    : n < 1024
      ? `${n}B`
      : n < 1024 * 1024
        ? `${(n / 1024).toFixed(1)}KB`
        : `${(n / 1024 / 1024).toFixed(1)}MB`

/** 月（YYYY-MM）→ その月の初日/末日。 */
export function monthBounds(ym: string): { from: string; to: string } {
  const [y, m] = ym.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` }
}
