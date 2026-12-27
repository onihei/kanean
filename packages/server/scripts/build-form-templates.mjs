/**
 * 官製様式のテンプレート PDF を作る（様式が改まったときだけ手で実行する）。
 *
 *   node scripts/build-form-templates.mjs [--gray] <出力ファイル> <国税庁の様式PDF>...
 *
 * 国税庁の様式は、ページ全体が1枚の画像（300dpi・A4）になっている。配布 PDF は暗号化されていて
 * pdf-lib では開けないため、ページ画像を取り出し、同じ画像を A4 に敷いた PDF を作り直す。
 * 複数の PDF を渡すと、その順にページをつなげて1つのテンプレートにする。
 *
 * JPEG のページはそのまま使う。それ以外の形式と、白黒の様式（--gray）は 16階調のグレーにして収める。
 * 画像の抽出に poppler の pdfimages を使う（実行時のアプリには不要）。出典と手順は assets/forms/README.md。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument, PDFName, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } from 'pdf-lib'

/** A4 の短辺・長辺（pt）。 */
const A4 = [595.28, 841.89]

const args = process.argv.slice(2)
const forceGray = args.includes('--gray')
const [out, ...sources] = args.filter((a) => a !== '--gray')
if (!out || sources.length === 0) {
  console.error('使い方: node scripts/build-form-templates.mjs [--gray] <出力ファイル> <様式PDF>...')
  process.exit(1)
}

/** PGM / PPM（P5・P6、8bit）を読む。 */
function readPnm(file) {
  const bytes = fs.readFileSync(file)
  const header = /^P([56])\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+255\s/.exec(bytes.subarray(0, 200).toString('latin1'))
  if (!header) throw new Error(`読めない画像です: ${file}`)
  const [, kind, w, h] = header
  return { width: Number(w), height: Number(h), channels: kind === '6' ? 3 : 1, data: bytes.subarray(header[0].length) }
}

/** 16階調のグレー（1バイトに2画素）にまとめる。 */
function toGray4({ width, height, channels, data }) {
  const stride = Math.ceil(width / 2)
  const gray = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * channels
      const v = channels === 3 ? (data[at] * 299 + data[at + 1] * 587 + data[at + 2] * 114) / 1000 : data[at]
      const level = Math.min(15, Math.round(v / 17))
      gray[y * stride + (x >> 1)] |= x % 2 === 0 ? level << 4 : level
    }
  }
  return gray
}

function addPage(doc, width, height) {
  const [w, h] = width < height ? A4 : [A4[1], A4[0]]
  return doc.addPage([w, h])
}

const doc = await PDFDocument.create()
for (const src of sources) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'form-template-'))
  try {
    execFileSync('pdfimages', ['-all', src, path.join(dir, 'page')])
    const images = fs.readdirSync(dir).sort()
    if (images.length === 0) throw new Error(`ページ画像がありません: ${src}`)
    if (!forceGray && images.every((f) => f.endsWith('.jpg'))) {
      for (const file of images) {
        const image = await doc.embedJpg(fs.readFileSync(path.join(dir, file)))
        const page = addPage(doc, image.width, image.height)
        page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() })
      }
      continue
    }
    for (const f of images) fs.rmSync(path.join(dir, f))
    execFileSync('pdfimages', [src, path.join(dir, 'page')])
    for (const file of fs.readdirSync(dir).sort()) {
      const image = readPnm(path.join(dir, file))
      const page = addPage(doc, image.width, image.height)
      const ref = doc.context.register(
        doc.context.flateStream(toGray4(image), {
          Type: 'XObject',
          Subtype: 'Image',
          Width: image.width,
          Height: image.height,
          ColorSpace: 'DeviceGray',
          BitsPerComponent: 4,
        }),
      )
      page.node.setXObject(PDFName.of('Form'), ref)
      page.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(page.getWidth(), 0, 0, page.getHeight(), 0, 0),
        drawObject('Form'),
        popGraphicsState(),
      )
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
fs.writeFileSync(out, await doc.save())
console.log(`${out}: ${doc.getPageCount()}ページ`)
