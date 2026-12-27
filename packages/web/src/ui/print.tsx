import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { api } from '../api.js'
import { dateText, todayIso } from '../lib/date.js'
import { inDesktop } from '../lib/shell.js'
import { store } from '../lib/store.js'
import { Icon } from './Icon.js'
import { attempt } from './overlay.js'

/**
 * 印刷。画面をそのまま刷るか、紙のために組んだ中身（Paper）を刷る。
 * デスクトップ版では、刷る前に仕上がりを別の窓で見せる。紙のときの見た目は app.css の「印刷」にある。
 */
export const printScreen = async (): Promise<void> =>
  inDesktop ? api.printPreview() : window.print()

const paper = store<ReactNode>(null)

/** 画面とは別の中身を刷る。画面では1ページずつ見せている一覧を、紙には全部出すときに使う。 */
export async function printPaper(content: ReactNode): Promise<void> {
  flushSync(() => paper.set(content))
  try {
    await printScreen()
  } finally {
    paper.set(null)
  }
}

/** 紙の中身の置き場。画面には出ず、置いてあるあいだは画面の代わりに刷られる。App に1つだけ置く。 */
export function PaperHost() {
  const content = paper.use()
  return content && <div className="print-sheet">{content}</div>
}

/** 紙の題。どの帳簿のいつの数字か、いつ刷ったものかを必ず添える。 */
export const PaperHead = ({
  title,
  ...caption
}: {
  title: string
  book: string
  caption: string
  note?: string | null
}) => (
  <header>
    <h1>{title}</h1>
    <PrintCaption title={title} {...caption} />
  </header>
)

export const PrintCaption = ({
  title,
  book,
  caption,
  note,
}: {
  title?: string
  book: string
  caption: string
  /** 1ページ目の題の下にだけ書く断り（確認待ちの仕訳は入っていない、など）。 */
  note?: string | null
}) => (
  <>
    <p className="print-caption">
      <span>{[book, caption, note].filter(Boolean).join('　')}</span>
      <span>{dateText(todayIso())} 出力</span>
    </p>
    {/* 1ページ目には大きな題がある。2ページ目からは紙の上の端に小さく出し、ばらけても何の紙か分かるようにする */}
    <style>{`@page { @top-left { content: ${cssText([title, book, caption].filter(Boolean).join('　'))} } } @page :first { @top-left { content: '' } }`}</style>
  </>
)

const cssText = (s: string): string => `"${s.replace(/[\r\n]+/g, ' ').replace(/["\\]/g, '\\$&')}"`

/** 「印刷」ボタン。⌘P でも、画面にあるこのボタン（`print-button`）が押される。 */
export const PrintButton = ({ onPrint = printScreen }: { onPrint?: () => Promise<void> }) => (
  <button
    type="button"
    className="btn print-button"
    data-once
    onClick={() => void attempt(onPrint)}
  >
    <Icon name="print" />
    印刷
  </button>
)

/** サーバが作る紙面（申告書の様式・請求書）の「印刷」。その PDF を別の窓で開き、そこから刷る。 */
export const PrintFileLink = ({ path, className = '' }: { path: string; className?: string }) => (
  <a
    className={`btn print-button ${className}`}
    href={api.viewUrl(path)}
    target="_blank"
    rel="noreferrer"
  >
    <Icon name="print" />
    印刷
  </a>
)

/** ⌘P。画面に「印刷」があればそれを、無ければ画面をそのまま刷る。 */
export function printCurrent(): void {
  const button = document.querySelector<HTMLElement>('.main .print-button')
  if (button) button.click()
  else void attempt(printScreen)
}
