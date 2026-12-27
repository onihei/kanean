/** 金額・サイズ・期間の書き方。 */

/** 金額の文字（単位なし）。負の数は帳簿・申告書と同じく △ を付ける。 */
export const yenText = (n: number): string =>
  n < 0 ? `△${(-n).toLocaleString()}` : n.toLocaleString()

/** 文の中に置く金額（単位つき）。 */
export const yen = (n: number): string => `${yenText(n)}円`

/** 打たれた金額の読み取り。 */
export interface TypedMoney {
  /** 円の整数。数字が無いか、読めなければ null。 */
  value: number | null
  /** 読めない理由。 */
  problem: string | null
  /** 式や小数点を打っている途中。3桁の区切りを入れ直さず、打ったままの文字を見せる。 */
  raw: boolean
}

const LARGEST = 999_999_999_999

/**
 * 打たれた・貼り付けられた文字を円の整数にする。区切りや円記号は読み飛ばす。
 * レシートを足すときの「1,200+300」や、税を足すときの「(1000+500)*1.1」のような式は計算する（1円未満は切り捨て）。
 * 小数や、許していない欄のマイナスは、黙って別の額にせずに理由を返す。表計算から写した「(1,234)」はマイナスとみる。
 * 「1000*10%」は1割の額にする。掛け算でない % は、何の1割か決まらないので断る。
 */
export function readMoney(text: string, negative = false): TypedMoney {
  const t = text
    .normalize('NFKC')
    .replace(/[−ー–—‐△▲]/g, '-')
    .replace(/[×xX]/g, '*')
    .replace(/÷/g, '/')
    .replace(/(\*\s*\d+(?:\.\d+)?)\s*%/g, '$1/100')
    .replace(/[^\d.+\-*/()%]/g, '')
    .replace(/\(\)/g, '')
    .replace(/^\(([\d.]+)\)$/, '-$1')
  const no = (problem: string): TypedMoney => ({ value: null, problem, raw: true })
  if (/\d\s*%/.test(t)) return no('計算できません')
  const minus = t.startsWith('-')
  if (minus && !negative) return no('マイナスの額は入れられません')
  const body = minus ? t.slice(1) : t
  if (!/\d/.test(body)) return { value: null, problem: null, raw: minus || body.includes('(') }
  if (!/\d\.?[+\-*/]|[()]/.test(body)) {
    const [whole, fraction] = body.replace(/[+\-*/]/g, '').split('.')
    if (Number(fraction ?? 0) > 0) return no('1円より小さい額は入れられません')
    return {
      value: Number(whole.slice(0, 12)) * (minus ? -1 : 1),
      problem: null,
      raw: fraction !== undefined,
    }
  }
  const total = calculate(`${minus ? '-' : ''}${body}`)
  if (total === null || !Number.isFinite(total)) return no('計算できません')
  // 1100/1.1 のような計算で出る端数（999.99999…）を、切り捨てで落とさない。
  const value = Math.sign(total) * Math.floor(Math.abs(total) + 1e-6) || 0
  if (value < 0 && !negative) return no('答えがマイナスになります')
  return Math.abs(value) > LARGEST ? no('額が大きすぎます') : { value, problem: null, raw: true }
}

/** かっこの使える四則の式を計算する。打っている途中の、数の続いていない記号と、閉じていないかっこは無視する。式になっていなければ null。 */
function calculate(expression: string): number | null {
  const tokens = expression.replace(/[+\-*/(]+$/, '').match(/\d+(?:\.\d*)?|\.\d+|[^\d]/g) ?? []
  let at = 0
  const take = (...symbols: string[]): string | null =>
    symbols.includes(tokens[at]) ? tokens[at++] : null
  const factor = (): number => {
    if (take('-')) return -factor()
    if (!take('(')) return Number(tokens[at++])
    const inner = sum()
    take(')')
    return inner
  }
  const product = (): number => {
    let value = factor()
    for (let op = take('*', '/'); op; op = take('*', '/'))
      value = op === '*' ? value * factor() : value / factor()
    return value
  }
  const sum = (): number => {
    let value = product()
    for (let op = take('+', '-'); op; op = take('+', '-'))
      value = op === '+' ? value + product() : value - product()
    return value
  }
  const total = sum()
  return at < tokens.length || Number.isNaN(total) ? null : total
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
