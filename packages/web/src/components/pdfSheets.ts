import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** サーバの作った PDF を、pdf.js で画面に描く。 */

/** pdf.js のデコード資材（vite.config.ts の pdfjsAssets で配信。BASE_URL 配下）。 */
const PDFJS_ASSET_BASE = `${import.meta.env.BASE_URL}pdfjs/`

let pdfjsLoader: Promise<typeof import('pdfjs-dist')> | null = null
/** pdf.js 本体（約1MB）は、紙面を初めて開いたときに読む。 */
function loadPdfjs() {
  pdfjsLoader ??= import('pdfjs-dist').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
    return pdfjs
  })
  return pdfjsLoader
}

/** 全ページを描いた canvas。描き終わる前に要らなくなったら null。 */
async function drawPages(
  bytes: Uint8Array,
  pixelsPerPoint: number,
  cancelled: () => boolean,
): Promise<HTMLCanvasElement[] | null> {
  const pdfjs = await loadPdfjs()
  // cMap/wasm は様式の CID フォント・CCITT/JBIG2 画像の描画に必要（無いと文字や画像が抜ける）。
  const task = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js は渡したバッファを worker へ移すので、手元の分は残す
    cMapUrl: `${PDFJS_ASSET_BASE}cmaps/`,
    cMapPacked: true,
    wasmUrl: `${PDFJS_ASSET_BASE}wasm/`,
    standardFontDataUrl: `${PDFJS_ASSET_BASE}standard_fonts/`,
    iccUrl: `${PDFJS_ASSET_BASE}iccs/`,
  })
  try {
    const doc = await task.promise
    const sheets: HTMLCanvasElement[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale: pixelsPerPoint })
      const canvas = document.createElement('canvas')
      canvas.width = viewport.width
      canvas.height = viewport.height
      await page.render({ canvas, viewport }).promise
      if (cancelled()) return null
      sheets.push(canvas)
    }
    return sheets
  } finally {
    void task.destroy()
  }
}

function copyOf(sheet: HTMLCanvasElement): HTMLCanvasElement {
  const copy = document.createElement('canvas')
  copy.width = sheet.width
  copy.height = sheet.height
  copy.getContext('2d')?.drawImage(sheet, 0, 0)
  return copy
}

/** 最後に描いた紙面。 */
let latest: { slot: string; sheets: readonly HTMLCanvasElement[] } | null = null

const sameBytes = (a: Uint8Array | null, b: Uint8Array): boolean =>
  a !== null && a.length === b.length && a.every((v, i) => v === b[i])

/**
 * holder の中に、PDF の全ページを canvas で並べる。
 * bytes が変わると描き直す。描き終わるまで前の紙面を残し、いちどに入れ替えるので、ちらつかない。
 * @param pixelsPerPoint 何倍の細かさで描くか。3 なら、拡大しても文字がにじまない。
 * @param slot 同じ紙面を別の場所にも出すときの名前。直前に描いたものをまず写し、描き終わるのを待たせない。
 */
export function usePdfSheets(
  bytes: Uint8Array | undefined,
  pixelsPerPoint: number,
  { labels, slot }: { labels?: readonly string[]; slot?: string } = {},
): { holder: RefObject<HTMLDivElement | null>; count: number; failed: string } {
  const holder = useRef<HTMLDivElement>(null)
  const drawn = useRef<Uint8Array | null>(null)
  const [count, setCount] = useState(0)
  const [failed, setFailed] = useState('')
  useLayoutEffect(() => {
    if (slot !== undefined && latest?.slot === slot && !drawn.current)
      holder.current?.replaceChildren(...latest.sheets.map(copyOf))
  }, [slot])
  useEffect(() => {
    if (!bytes || sameBytes(drawn.current, bytes)) return
    let stale = false
    drawPages(bytes, pixelsPerPoint, () => stale)
      .then((sheets) => {
        if (!sheets || stale || !holder.current) return
        drawn.current = bytes
        if (slot !== undefined) latest = { slot, sheets }
        holder.current.replaceChildren(...sheets)
        for (const [i, sheet] of sheets.entries())
          sheet.setAttribute('aria-label', labels?.[i] ?? `${i + 1}ページ`)
        setCount(sheets.length)
        setFailed('')
      })
      .catch((e: unknown) => setFailed(e instanceof Error ? e.message : String(e)))
    return () => {
      stale = true
    }
  }, [bytes, pixelsPerPoint, labels, slot])
  return { holder, count, failed }
}
