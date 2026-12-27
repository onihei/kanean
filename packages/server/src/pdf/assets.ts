import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { eraYearText } from '@kanean/shared'

/**
 * PDF 帳票の共有プリミティブ。フォントと様式テンプレートのバイト列は、
 * ファイル名をキーにプロセス内で使い回す。
 */

const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets')

const cache = new Map<string, Buffer>()
function readCached(file: string): Buffer {
  let b = cache.get(file)
  if (!b) {
    b = fs.readFileSync(file)
    cache.set(file, b)
  }
  return b
}

/** assets/fonts/ のフォント（ipaexg.ttf 等）。 */
export function fontBytes(file: string): Buffer {
  return readCached(path.join(ASSETS, 'fonts', file))
}

/** assets/forms/ の官製様式テンプレ PDF。 */
export function templateBytes(file: string): Buffer {
  return readCached(path.join(ASSETS, 'forms', file))
}

/** その年分の官製様式を持っていない（描画の失敗とは区別して、画面に理由を出す）。 */
export class UnsupportedFormYearError extends Error {
  constructor(form: string, year: number, reason = '') {
    super(`${eraYearText(year)}分の${form}の様式には対応していません${reason && `。${reason}`}`)
  }
}

/** registerFontkit＋日本語フォントのサブセット埋込（registerFontkit を忘れると空白化する規約を1箇所に）。 */
export async function embedJapaneseFont(doc: PDFDocument, fontFile: string): Promise<PDFFont> {
  doc.registerFontkit(fontkit)
  return doc.embedFont(fontBytes(fontFile), { subset: true })
}

const glyphs = new Map<string, Set<number>>()
/** 書体に無くて、□ で出てしまう文字。 */
export function missingGlyphs(text: string, fontFile = 'ipaexg.ttf'): string[] {
  if (!glyphs.has(fontFile))
    glyphs.set(fontFile, new Set(fontkit.create(fontBytes(fontFile)).characterSet))
  const known = glyphs.get(fontFile)!
  return [...new Set(text.replace(/[\p{Cc}\ufe0e\ufe0f\u200d]/gu, ''))].filter(
    (ch) => !known.has(ch.codePointAt(0)!),
  )
}

/** テンプレート PDF の1ページ。 */
export interface TemplatePage {
  file: string
  page: number
}

/**
 * 官製様式のページを、渡した順に背景として敷いた新しいドキュメントを作る。
 * 様式の組み合わせは申告の内容で変わる（消費税の付表など）ので、ページ単位で選べるようにする。
 */
export async function loadFormPages(
  refs: readonly TemplatePage[],
  fontFile: string,
): Promise<{ doc: PDFDocument; font: PDFFont; pages: PDFPage[] }> {
  // 作成日時を書かない。帳簿が同じなら同じバイト列になり、画面は中身が変わったときだけ描き直せる。
  const doc = await PDFDocument.create({ updateMetadata: false })
  const font = await embedJapaneseFont(doc, fontFile)
  const sources = new Map<string, PDFDocument>()
  const pages: PDFPage[] = []
  for (const { file, page } of refs) {
    const src = sources.get(file) ?? (await PDFDocument.load(templateBytes(file)))
    sources.set(file, src)
    const [background] = await doc.embedPages([src.getPage(page)])
    const target = doc.addPage([background.width, background.height])
    target.drawPage(background)
    pages.push(target)
  }
  return { doc, font, pages }
}

/** テンプレート PDF の全ページを背景に敷く。 */
export async function loadOverlay(
  templateFile: string,
  fontFile: string,
): Promise<{ doc: PDFDocument; font: PDFFont; pages: PDFPage[] }> {
  const count = (await PDFDocument.load(templateBytes(templateFile))).getPageCount()
  return loadFormPages(
    Array.from({ length: count }, (_, page) => ({ file: templateFile, page })),
    fontFile,
  )
}
