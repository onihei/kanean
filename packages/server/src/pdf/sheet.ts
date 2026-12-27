import {
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setCharacterSpacing,
  setLineWidth,
  setStrokingRgbColor,
  setTextRenderingMode,
  TextRenderingMode,
  type PDFDocument,
  type PDFFont,
  type PDFPage,
  type PDFImage,
} from 'pdf-lib'
import { wrapText } from './textWrap.js'

/** 罫線と文字で組む A4 の紙面。座標は左上原点の pt。 */

export const A4 = { width: 595.28, height: 841.89 } as const

type Gray = readonly [number, number, number]
export const INK: Gray = [0.09, 0.11, 0.1]
export const SUB: Gray = [0.36, 0.4, 0.38]
const HAIRLINE: Gray = [0.8, 0.83, 0.81]

export interface TextStyle {
  size: number
  /** 書体は1つの太さしか持たないので、輪郭を足して太く見せる。 */
  bold?: boolean
  color?: Gray
  align?: 'left' | 'right' | 'center'
  /** 字間（pt）。 */
  spacing?: number
  /** 大きさの違う文字と並べるとき、相手の大きさ。文字の下端が揃う。 */
  beside?: number
}

/** 文字の大きさ。紙面で使うのはこの5つだけにする。 */
export const SIZE = { note: 9, body: 10, strong: 12, name: 14, head: 22 } as const

/** 太字の輪郭の太さ（文字の大きさに対する比）。これより太いと、「請」「製」のような画の多い字がつぶれる。 */
const BOLD_STROKE = 0.02
/** 行の上端からベースラインまで（文字の大きさに対する比）。 */
const ASCENT = 0.88
/** 全角の閉じ括弧の右の空き（文字の大きさに対する比）。右揃えのとき、数字の右端と揃えるために詰める。 */
const CLOSING_BLANK = 0.45

export class Sheet {
  private page: PDFPage
  readonly pages: PDFPage[] = []

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: PDFFont,
  ) {
    this.page = this.addPage()
  }

  addPage(): PDFPage {
    this.page = this.doc.addPage([A4.width, A4.height])
    this.pages.push(this.page)
    return this.page
  }

  /** 以後の描画先を、すでにあるページにする（全体のページ数が決まってから番号を入れるため）。 */
  turnTo(index: number): void {
    this.page = this.pages[index]
  }

  width(value: string, { size, spacing = 0 }: Pick<TextStyle, 'size' | 'spacing'>): number {
    return this.font.widthOfTextAtSize(value, size) + Math.max(0, [...value].length - 1) * spacing
  }

  wrap(value: string, width: number, size: number): string[] {
    return wrapText(value, width, (s) => this.font.widthOfTextAtSize(s, size))
  }

  /** 1行の文字。x は align に応じて左端・右端・中央。y は文字（beside があれば相手の文字）の上端。 */
  text(value: string, x: number, y: number, style: TextStyle): void {
    if (!value) return
    const { size, bold = false, color = INK, align = 'left', spacing = 0, beside = size } = style
    const w = this.width(value, style)
    const blank = value.endsWith('）') ? size * CLOSING_BLANK : 0
    const left = align === 'right' ? x - w + blank : align === 'center' ? x - w / 2 : x
    this.page.pushOperators(pushGraphicsState(), setCharacterSpacing(spacing))
    if (bold)
      this.page.pushOperators(
        setTextRenderingMode(TextRenderingMode.FillAndOutline),
        setLineWidth(size * BOLD_STROKE),
        setStrokingRgbColor(...color),
      )
    this.page.drawText(value, {
      x: left,
      y: A4.height - y - beside * ASCENT,
      size,
      font: this.font,
      color: rgb(...color),
    })
    this.page.pushOperators(popGraphicsState())
  }

  /** 折り返す文字。使った高さを返す。 */
  paragraph(
    value: string,
    x: number,
    y: number,
    width: number,
    style: TextStyle & { leading: number },
  ): number {
    const lines = this.wrap(value, width, style.size)
    lines.forEach((line, i) => this.text(line, x, y + i * style.leading, style))
    return lines.length * style.leading
  }

  /** 画像を、縦横 size に収まる大きさで置く。x は右端、y は上端。 */
  image(image: PDFImage, right: number, y: number, size: number): void {
    const { width, height } = image.scaleToFit(size, size)
    this.page.drawImage(image, { x: right - width, y: A4.height - y - height, width, height })
  }

  rule(x0: number, x1: number, y: number, weight: 'hair' | 'normal' | 'strong' = 'hair'): void {
    const thickness = { hair: 0.6, normal: 0.7, strong: 1.1 }[weight]
    this.page.drawLine({
      start: { x: x0, y: A4.height - y },
      end: { x: x1, y: A4.height - y },
      thickness,
      color: rgb(...(weight === 'hair' ? HAIRLINE : INK)),
    })
  }
}
