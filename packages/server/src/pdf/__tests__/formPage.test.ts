import { describe, it, expect } from 'vitest'
import type { PDFFont, PDFPage } from 'pdf-lib'
import { FormPage, type FormRect } from '../formPage.js'
import { AOIRO_WIDTH, aoiroLayout } from '../templates/aoiro.js'
import { KAKUTEI_WIDTH, kakuteiLayout } from '../templates/kakutei.js'

interface Drawn {
  text: string
  x: number
  y: number
  size: number
}

/** 1px = 1pt の用紙と、全角1字＝1em・半角1字＝0.5em の等幅フォント。描いた文字を記録する。 */
function canvas(width = 1000, height = 1000) {
  const drawn: Drawn[] = []
  const widthOf = (text: string, size: number): number =>
    [...text].reduce((w, ch) => w + (/[ -~]/.test(ch) ? 0.5 : 1) * size, 0)
  const page = {
    getWidth: () => width,
    getHeight: () => height,
    drawText: (text: string, o: { x: number; y: number; size: number }) =>
      drawn.push({ text, x: o.x, y: o.y, size: o.size }),
  } as unknown as PDFPage
  const font = { widthOfTextAtSize: widthOf } as unknown as PDFFont
  return { form: new FormPage(page, font, width), drawn, widthOf, height }
}

const box: FormRect = { x0: 100, x1: 200, y0: 300, y1: 340 }

describe('FormPage', () => {
  it('文字は欄の中に置く（左上原点の px → 左下原点の pt）', () => {
    const { form, drawn, widthOf, height } = canvas()
    form.text(box, '青葉', { align: 'right', size: 10 })
    expect(drawn).toHaveLength(1)
    const [d] = drawn
    expect(d.x + widthOf(d.text, d.size)).toBeCloseTo(box.x1 - 8)
    expect(d.y).toBeGreaterThan(height - box.y1)
    expect(d.y + d.size).toBeLessThan(height - box.y0)
  })

  it('1行では小さくなりすぎる文字は2行に折り返し、欄からはみ出さない', () => {
    const { form, drawn, widthOf, height } = canvas()
    form.text(box, '東京都千代田区千代田一丁目一番一号')
    expect(drawn).toHaveLength(2)
    expect(drawn.map((d) => d.text).join('')).toBe('東京都千代田区千代田一丁目一番一号')
    for (const d of drawn) {
      expect(d.x + widthOf(d.text, d.size)).toBeLessThanOrEqual(box.x1)
      expect(d.y).toBeGreaterThan(height - box.y1)
      expect(d.y + d.size).toBeLessThan(height - box.y0 + 1)
    }
  })

  it('折り返しは空白を優先する', () => {
    const { form, drawn } = canvas()
    form.text(box, 'MacBook Pro 14インチ M5 Max')
    expect(drawn.map((d) => d.text)).toEqual(['MacBook Pro', '14インチ M5 Max'])
  })

  it('2行でも入らない文字は、下限の大きさで「…」に省く', () => {
    const { form, drawn, widthOf } = canvas()
    form.text(box, '長'.repeat(80))
    expect(drawn.every((d) => widthOf(d.text, d.size) <= box.x1 - box.x0)).toBe(true)
    expect(drawn[0].text.endsWith('…')).toBe(true)
  })

  it('金額は0を空欄に、マイナスを△にする', () => {
    const { form, drawn } = canvas()
    form.amount(box, 0)
    form.amount(box, -1_234_567)
    expect(drawn.map((d) => d.text)).toEqual(['△1,234,567'])
  })

  it('桁の欄は、印字済みの0の左から1桁ずつ並べる', () => {
    const { form, drawn, widthOf } = canvas()
    form.digits(box, 580_000, { pitch: 10, inset: 5 }, 4)
    const centers = drawn.map((d) => [d.text, d.x + widthOf(d.text, d.size) / 2])
    expect(centers).toEqual([
      ['8', 200 - 5 - 40],
      ['5', 200 - 5 - 50],
    ])
  })

  it('印字済みの0と食い違う金額は書かずに止める', () => {
    const { form } = canvas()
    expect(() => form.digits(box, 581_000, { pitch: 10, inset: 5 }, 4)).toThrow(
      '10000円単位の欄に記入できません',
    )
  })
})

/** レイアウトに含まれる矩形と、表（列×行）のセルをすべて集める。 */
function rectsOf(node: unknown, path = ''): [string, FormRect][] {
  if (node == null || typeof node !== 'object') return []
  if ('x0' in node) return [[path, node as FormRect]]
  const own = Object.entries(node).flatMap(([k, v]) => rectsOf(v, `${path}.${k}`))
  if (!('cols' in node) || !('rows' in node)) return own
  const { cols, rows } = node as { cols: Record<string, [number, number]>; rows: number[] }
  const cells = Object.entries(cols).flatMap(([name, [x0, x1]]) =>
    rows
      .slice(1)
      .map((y1, i): [string, FormRect] => [`${path}.${name}[${i}]`, { x0, x1, y0: rows[i], y1 }]),
  )
  return [...own, ...cells]
}

describe('様式の欄の位置', () => {
  it.each([
    ['確定申告書 令和7年分', kakuteiLayout(2025), KAKUTEI_WIDTH, 3508],
    ['確定申告書 令和8年分', kakuteiLayout(2026), KAKUTEI_WIDTH, 3508],
    ['決算書 令和7年分', aoiroLayout(2025), AOIRO_WIDTH, 2481],
    ['決算書 令和8年分', aoiroLayout(2026), AOIRO_WIDTH, 2481],
  ])('%s: どの欄も用紙の中にあり、裏返っていない', (_, layout, width, height) => {
    const rects = rectsOf(layout)
    expect(rects.length).toBeGreaterThan(60)
    const broken = rects.filter(
      ([, r]) =>
        !(r.x0 >= 0 && r.x0 < r.x1 && r.x1 <= width && r.y0 >= 0 && r.y0 < r.y1 && r.y1 <= height),
    )
    expect(broken).toEqual([])
  })

  it('年分に対応する様式だけを返す', () => {
    expect([2024, 2025, 2026, 2027].map((y) => kakuteiLayout(y)?.template)).toEqual([
      undefined,
      'kakutei_r07.pdf',
      'kakutei_r08.pdf',
      'kakutei_r08.pdf',
    ])
    expect([2022, 2023, 2025, 2026].map((y) => aoiroLayout(y)?.template)).toEqual([
      undefined,
      'aoiro_r05.pdf',
      'aoiro_r05.pdf',
      'aoiro_r08.pdf',
    ])
  })
})
