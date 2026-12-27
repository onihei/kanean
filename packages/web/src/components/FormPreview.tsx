import { useState } from 'react'
import { flushSync } from 'react-dom'
import { api, ApiError } from '../api.js'
import { paperFilename, PAPERS, type PaperKey } from '../lib/papers.js'
import { useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import { Icon } from '../ui/Icon.js'
import { Callout, Loading } from '../ui/layout.js'
import { PrintFileLink } from '../ui/print.js'
import { saveFile } from '../ui/saveFile.js'
import { usePdfSheets } from './pdfSheets.js'

/**
 * 国税庁の様式に記入した申告書を、提出するときの見た目のまま画面に出す。金額や設定を変えると描き直す。
 */

/** 上に留めている操作の帯の高さ（.form-bar）。 */
const BAR_HEIGHT = 50

/** その年分の様式が無い、税額を計算できない設定など、紙面を出せない理由。 */
interface Unavailable {
  reason: string
}

async function loadPaper(path: string, filename: string): Promise<Uint8Array | Unavailable> {
  try {
    return new Uint8Array(await (await api.file(path, filename)).arrayBuffer())
  } catch (e) {
    if (e instanceof ApiError && e.code === 'form_unavailable') return { reason: e.message }
    throw e
  }
}

export function FormPreview({
  paper,
  pages,
  blanks = [],
}: {
  paper: PaperKey
  /** ページの名前（移動の見出しになる）。 */ pages: readonly string[]
  /** 空けてある欄の名前。 */ blanks?: readonly string[]
}) {
  const { year } = useWorkspace()
  const { path, name } = PAPERS[paper]
  const filename = paperFilename(paper, year.year)
  const paperQuery = useQuery(`form ${path}`, null, () => loadPaper(path, filename))
  const bytes = paperQuery.data instanceof Uint8Array ? paperQuery.data : undefined
  const { holder, count, failed } = usePdfSheets(bytes, 3, { labels: pages })
  const [large, setLarge] = useState(false)

  /** 拡大・縮小する。見ていた所（紙面と、その中での縦横の割合）を画面の中央に保つ。 */
  const zoom = (sheet: Element | undefined, x = 0.5, y = 0) => {
    flushSync(() => setLarge(!large))
    const box = holder.current
    if (!box || !sheet) return
    const at = sheet.getBoundingClientRect()
    if (large) {
      window.scrollBy(0, at.top + y * at.height - window.innerHeight / 2)
    } else {
      const frame = box.getBoundingClientRect()
      box.scrollTo(
        box.scrollLeft + at.left - frame.left + x * at.width - box.clientWidth / 2,
        box.scrollTop + at.top - frame.top + y * at.height - box.clientHeight / 2,
      )
      window.scrollBy(0, frame.top - BAR_HEIGHT)
    }
  }
  /** いま見えている紙面。 */
  const visibleSheet = (): Element | undefined =>
    [...(holder.current?.children ?? [])].find(
      (s) => s.getBoundingClientRect().bottom > BAR_HEIGHT + 80,
    )

  if (paperQuery.data && !bytes)
    return <Callout kind="info">{(paperQuery.data as Unavailable).reason}</Callout>
  const error = paperQuery.error || failed
  return (
    <section className="form-preview" aria-label={name}>
      <div className="form-bar">
        {pages.slice(0, count).map((name, i) => (
          <button
            key={name}
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() =>
              void holder.current?.children[i]?.scrollIntoView({
                behavior: 'smooth',
                block: 'start',
              })
            }
          >
            {name}
          </button>
        ))}
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={large}
          onClick={() => zoom(visibleSheet())}
        >
          <Icon name="search" />
          {large ? '幅に合わせる' : '拡大する'}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-once
          disabled={count === 0}
          onClick={() => void saveFile(path, filename)}
        >
          <Icon name="download" />
          PDF を保存
        </button>
        <PrintFileLink path={path} className="btn-sm" />
      </div>
      {error && (
        <Callout
          kind="error"
          actions={
            <button className="btn btn-sm" onClick={paperQuery.reload}>
              読み直す
            </button>
          }
        >
          {error}
        </Callout>
      )}
      {count === 0 && !error && <Loading />}
      {count > 0 && blanks.length > 0 && (
        <p className="note">
          帳簿に無いので空けてある欄: {blanks.join('、')}
          。紙で出すときは手で書きます。作成コーナーでは、
          <a href={formatHash({ tab: 'filing' })}>確定申告</a>の画面が順に聞きます。
        </p>
      )}
      <div
        ref={holder}
        className={large ? 'sheets large' : 'sheets'}
        onClick={(e) => {
          if (!(e.target instanceof HTMLCanvasElement)) return
          const at = e.target.getBoundingClientRect()
          zoom(e.target, (e.clientX - at.left) / at.width, (e.clientY - at.top) / at.height)
        }}
      />
    </section>
  )
}
