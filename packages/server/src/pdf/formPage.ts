import { phoneNumber } from '@kanean/shared'
import type { PDFFont, PDFPage } from 'pdf-lib'

/**
 * 罫線の枠だけで区切られた官製様式への記入。
 *
 * 様式は 300dpi のページ画像なので、欄の座標は**様式画像の px（左上原点）**で持つ。
 * 罫線を実測した値をそのまま書けて、様式が改まったときに突き合わせやすい。
 * pt（左下原点）への変換はここだけで行う。
 */

/** 記入欄の内側（罫線の中心で囲んだ矩形・px）。 */
export interface FormRect {
  x0: number
  x1: number
  y0: number
  y1: number
}

export interface TextOptions {
  align?: 'left' | 'right' | 'center'
  /** 文字の大きさ（pt）。欄に入らなければ縮め、小さくなりすぎるときは2行に折り返す。 */
  size?: number
  /** 欄の罫線からの余白（px）。 */
  pad?: number
}

export interface AmountOptions extends Omit<TextOptions, 'align'> {
  /** マイナスの記号。様式の指示が「△」でないときに指定する。 */
  minus?: string
  /** 様式に印字済みの末尾の 0。金額はその手前まで書く。 */
  zeros?: { count: number; left: number }
}

/** 文字の高さの中心を欄の中心に合わせるための、ベースラインの下げ幅（文字サイズ比）。 */
const BASELINE_RATIO = 0.37
/** 1行だとこれより小さくなるときは、2行に折り返す（pt）。 */
const WRAP_BELOW = 7
/** これより小さくはしない（pt）。入らない分は「…」で省く。 */
const MIN_SIZE = 4.5
/** 2行にしたときの行送り（文字サイズ比）。 */
const LINE_HEIGHT = 1.15
const PARAGRAPH_LINE_HEIGHT = 1.5
/** 上下の罫線に文字が触れないための余白（文字サイズ比）。 */
const VERTICAL_MARGIN = 0.4

/** 桁を等間隔に置く欄（確定申告書 第一表）の寸法（px）。事前印字の 0 と同じ間隔に合わせる。 */
export interface DigitMetrics {
  /** 桁の間隔。 */
  pitch: number
  /** 右の罫線から、右端の桁の中心まで。 */
  inset: number
}
/** 桁の文字の大きさ（pt）。事前印字の 0 と同じ高さになる。 */
const DIGIT_SIZE = 10.5

/** 印字済みの 0 と食い違う金額は、書かずに例外にする。 */
function assertMultiple(value: number, zeros: number): void {
  if (value % 10 ** zeros !== 0)
    throw new Error(`${value}円は ${10 ** zeros}円単位の欄に記入できません`)
}

/** 「月」「日」の2つの枠に、日付（YYYY-MM-DD）の月と日を書く。 */
export function monthDay(
  page: FormPage,
  rects: readonly [FormRect, FormRect],
  date: string,
  opts: TextOptions = { align: 'center', size: 11, pad: 2 },
): void {
  page.text(rects[0], String(Number(date.slice(5, 7))), opts)
  page.text(rects[1], String(Number(date.slice(8, 10))), opts)
}

/** 電話番号を様式の3つの枠に分ける。どこで分けるか決まらない番号は、分けずに最初の枠へ入れる。 */
export const phoneParts = (phone: string | null): string[] =>
  phone ? (phoneNumber(phone)?.split('-') ?? [phone]) : []

export class FormPage {
  /** px → pt。 */
  private readonly scale: number
  private readonly height: number

  constructor(
    private readonly page: PDFPage,
    private readonly font: PDFFont,
    /** 様式画像の幅（px）。 */
    imageWidth: number,
  ) {
    this.scale = page.getWidth() / imageWidth
    this.height = page.getHeight()
  }

  /** 文字を欄の中に置く（上下は中央）。空文字は何もしない。 */
  text(rect: FormRect, value: string | null | undefined, opts: TextOptions = {}): void {
    if (!value) return
    const { align = 'left', size = 9, pad = 8 } = opts
    const width = (rect.x1 - rect.x0 - pad * 2) * this.scale
    const height = (rect.y1 - rect.y0) * this.scale
    const { lines, size: s } = this.fit(value, width, height, size)
    const middle = this.height - ((rect.y0 + rect.y1) / 2) * this.scale - s * BASELINE_RATIO
    lines.forEach((line, i) => {
      const w = this.font.widthOfTextAtSize(line, s)
      const left = (rect.x0 + pad) * this.scale
      const x =
        align === 'right'
          ? (rect.x1 - pad) * this.scale - w
          : align === 'center'
            ? left + (width - w) / 2
            : left
      const y = middle + ((lines.length - 1) / 2 - i) * s * LINE_HEIGHT
      this.page.drawText(line, { x, y, size: s, font: this.font })
    })
  }

  /** 広い枠に、上から折り返して書く。枠に入りきるまで文字を小さくする。 */
  paragraph(
    rect: FormRect,
    value: string | null,
    { size = 9, pad = 16 }: Pick<TextOptions, 'size' | 'pad'> = {},
  ): void {
    if (!value) return
    const width = (rect.x1 - rect.x0 - pad * 2) * this.scale
    const height = (rect.y1 - rect.y0 - pad * 2) * this.scale
    let s = size
    let lines = this.wrap(value, width / s)
    while (lines.length * s * PARAGRAPH_LINE_HEIGHT > height && s > MIN_SIZE) {
      s -= 0.5
      lines = this.wrap(value, width / s)
    }
    const top = this.height - (rect.y0 + pad) * this.scale
    lines.forEach((line, i) =>
      this.page.drawText(line, {
        x: (rect.x0 + pad) * this.scale,
        y: top - s * (0.88 + i * PARAGRAPH_LINE_HEIGHT),
        size: s,
        font: this.font,
      }),
    )
  }

  /** 改行を保って、1行が width（文字サイズ1のときの幅）に収まるように分ける。 */
  private wrap(value: string, width: number): string[] {
    return value.split(/\r?\n/).flatMap((text) => {
      const lines = ['']
      for (const ch of text) {
        if (this.font.widthOfTextAtSize(lines[lines.length - 1] + ch, 1) > width) lines.push('')
        lines[lines.length - 1] += ch
      }
      return lines
    })
  }

  /** 欄に収まる行の分け方と文字の大きさを決める。 */
  private fit(
    value: string,
    width: number,
    height: number,
    size: number,
  ): { lines: string[]; size: number } {
    const sizeFor = (lines: string[]): number =>
      Math.min(
        size,
        height / (lines.length * LINE_HEIGHT + VERTICAL_MARGIN),
        ...lines.map((l) => width / this.font.widthOfTextAtSize(l, 1)),
      )
    const single = sizeFor([value])
    if (single >= Math.min(WRAP_BELOW, size)) return { lines: [value], size: single }
    const halves = this.halve(value)
    const wrapped = halves.length > 1 ? sizeFor(halves) : 0
    const best =
      wrapped > single ? { lines: halves, size: wrapped } : { lines: [value], size: single }
    if (best.size >= MIN_SIZE) return best
    return { lines: best.lines.map((l) => this.truncate(l, width)), size: MIN_SIZE }
  }

  /** 2行に分ける。長さがほぼ半分になる位置で切り、近くに空白があればそこで切る。 */
  private halve(value: string): string[] {
    const chars = [...value]
    const candidates = chars.slice(1).map((_, i) => {
      const atSpace = chars[i + 1] === ' ' || chars[i + 1] === '\u3000'
      const parts = [
        chars.slice(0, i + 1).join(''),
        chars
          .slice(i + 1)
          .join('')
          .trimStart(),
      ]
      const longest = Math.max(...parts.map((p) => this.font.widthOfTextAtSize(p, 1)))
      return { parts, cost: atSpace ? longest / 1.25 : longest }
    })
    return candidates.reduce((a, b) => (b.cost < a.cost ? b : a), {
      parts: [value],
      cost: Number.POSITIVE_INFINITY,
    }).parts
  }

  private truncate(value: string, width: number): string {
    let t = value
    while (t.length > 1 && this.font.widthOfTextAtSize(t, MIN_SIZE) > width)
      t = `${t.replace(/…$/, '').slice(0, -1)}…`
    return t
  }

  /**
   * 金額（3桁区切り・右寄せ・マイナスは△）。0 は空欄にする（様式の慣習）。
   * `zeros` を渡すと、印字済みの 0 と続けて読めるように、その桁を除いて手前に寄せる。
   */
  amount(rect: FormRect, value: number, opts: AmountOptions = {}): void {
    if (value === 0) return
    const { minus = '△', zeros, ...text } = opts
    const formatted = value.toLocaleString('ja-JP').replace('-', minus)
    if (!zeros) return this.text(rect, formatted, { ...text, align: 'right' })
    assertMultiple(value, zeros.count)
    this.text({ ...rect, x1: zeros.left }, formatted.slice(0, -zeros.count), {
      ...text,
      align: 'right',
      pad: 2,
    })
  }

  /**
   * 桁を等間隔に置く金額欄（区切りなし・右詰め）。0 は空欄にする。
   * `zeros` は様式に事前印字された末尾の 0 の数（千円=3・百円=2・万円=4）。
   * その単位で割り切れない金額は、印字済みの 0 と食い違うので書かずに例外にする。
   */
  digits(rect: FormRect, value: number, metrics: DigitMetrics, zeros = 0): void {
    if (value === 0) return
    assertMultiple(value, zeros)
    const text = String(value / 10 ** zeros).replace('-', '△')
    for (let i = 0; i < text.length; i++) {
      const ch = text[text.length - 1 - i]
      const center = (rect.x1 - metrics.inset - (zeros + i) * metrics.pitch) * this.scale
      this.page.drawText(ch, {
        x: center - this.font.widthOfTextAtSize(ch, DIGIT_SIZE) / 2,
        y: this.height - ((rect.y0 + rect.y1) / 2) * this.scale - DIGIT_SIZE * BASELINE_RATIO,
        size: DIGIT_SIZE,
        font: this.font,
      })
    }
  }

  /** □ の中にチェックを入れる。 */
  check(rect: FormRect): void {
    this.text(rect, '✓', { align: 'center', size: 11, pad: 0 })
  }
}
