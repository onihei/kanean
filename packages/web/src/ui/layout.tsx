import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { Query } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { useReady } from './Hold.js'
import { Icon, type IconName } from './Icon.js'
import { PrintCaption } from './print.js'

/** 画面の共通の組み立て（見出し・面・知らせ・読み込みの扱い）。 */

export function Page({
  title,
  paperTitle,
  lead,
  actions,
  tabs,
  caption,
  captionNote,
  children,
}: {
  title: ReactNode
  /** 印刷したときの題（帳簿の名前など）。省くと title。 */
  paperTitle?: string
  /** 見出しの下の一言。画面の使い方ではなく、いま見えているものの前提を書く。 */
  lead?: ReactNode
  actions?: ReactNode
  tabs?: ReactNode
  /** 印刷したときに、帳簿の名前に続けて題の下へ出すこと（集計の期間など）。省くと年。 */
  caption?: string
  /** 印刷したときに、1ページ目の題の下にだけ出す断り。 */
  captionNote?: string | null
  children: ReactNode
}) {
  const { book, year } = useWorkspace()
  const heading = useRef<HTMLHeadingElement>(null)
  // 画面が替わって焦点の置き場が無くなったら（ナビや検索から来たときも）、見出しから始める。
  useEffect(() => {
    const at = document.activeElement
    if (!at || at === document.body || at.closest('.sidebar'))
      heading.current?.focus({ preventScroll: true })
  }, [])
  return (
    <>
      <header className="page-head">
        <div className="grow">
          <h1 ref={heading} tabIndex={-1}>
            {paperTitle ? (
              <>
                <span className="screen-only">{title}</span>
                <span className="print-only">{paperTitle}</span>
              </>
            ) : (
              title
            )}
          </h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      <PrintCaption
        title={paperTitle ?? (typeof title === 'string' ? title : undefined)}
        book={book.name}
        caption={caption ?? `${year.year}年　（単位: 円）`}
        note={captionNote}
      />
      {tabs}
      {children}
    </>
  )
}

export function Panel({
  title,
  note,
  actions,
  flush = false,
  children,
}: {
  title?: ReactNode
  note?: ReactNode
  actions?: ReactNode
  /** 中身（表）を枠いっぱいに置く。 */
  flush?: boolean
  children?: ReactNode
}) {
  return (
    <section className="panel">
      {(title || actions) && (
        <div className="panel-head">
          {title && <h2>{title}</h2>}
          {note && <span className="muted small">{note}</span>}
          {actions && <div className="actions">{actions}</div>}
        </div>
      )}
      {flush ? children : <div className="panel-body">{children}</div>}
    </section>
  )
}

const CALLOUT_ICON: Record<string, IconName> = {
  info: 'info',
  ok: 'ok',
  warn: 'warn',
  error: 'warn',
  plain: 'info',
}

export function Callout({
  kind = 'plain',
  actions,
  children,
}: {
  kind?: 'plain' | 'info' | 'ok' | 'warn' | 'error'
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <div className={`callout ${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      <div className="says">
        <Icon name={CALLOUT_ICON[kind]} />
        <div className="grow">{children}</div>
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  )
}

export function Empty({
  icon = 'list',
  title,
  children,
}: {
  icon?: IconName
  title: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="empty">
      <Icon name={icon} size={32} />
      <strong>{title}</strong>
      {children}
    </div>
  )
}

export const Loading = () => <div className="loading" aria-label="読み込み中" />

/**
 * 取得した値を描く。最初の読み込みは枠だけ、失敗は理由を出す。
 * 読み直しの間は前の値を出したままにする（失敗したら、値の上に理由を添える）。
 */
export function Loaded<T>({
  query,
  children,
}: {
  query: Query<T>
  children: (data: T) => ReactNode
}) {
  const error = query.error && (
    <Callout
      kind="error"
      actions={
        <button className="btn btn-sm" onClick={query.reload}>
          読み直す
        </button>
      }
    >
      {query.error}
    </Callout>
  )
  useReady(query.data !== undefined || !!query.error)
  if (query.data === undefined) return error || <Loading />
  return (
    <>
      {error}
      {children(query.data)}
    </>
  )
}

/** 並んだ選択肢から1つ選ぶ。 */
/** 1つだけ選ぶボタンの並びを、キーボードでは1つの欄として扱う。Tab は選んでいる1つにだけ止まり、矢印で選び直す。 */
export function moveChoice(e: KeyboardEvent<HTMLElement>): void {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
  if (!step) return
  e.preventDefault()
  const choices = [
    ...e.currentTarget.querySelectorAll<HTMLElement>(
      ':is([role="radio"], [role="tab"]):not(:disabled)',
    ),
  ]
  const next = choices[choices.findIndex((c) => c === document.activeElement) + step]
  next?.focus()
  next?.click()
}

interface Choices<T extends string> {
  value: T
  options: readonly { value: T; label: ReactNode }[]
  onChange: (value: T) => void
  /** 何を切り替えるか（読み上げ用）。 */
  label: string
}

/** 1つの画面の中を移る、下線のタブ。同じものの見せ方を替えるだけなら {@link Seg}。 */
export function Tabs<T extends string>({ value, options, onChange, label }: Choices<T>) {
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={moveChoice}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          className={o.value === value ? 'tab active' : 'tab'}
          aria-selected={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 同じものの見せ方・範囲の切り替えと、選択肢の少ない入力。 */
export function Seg<T extends string>({ value, options, onChange, label }: Choices<T>) {
  return (
    <div className="seg" role="radiogroup" aria-label={label} onKeyDown={moveChoice}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** ラベル付きの入力欄。label が入力を包むので、ラベルのクリックで入力に移る。 */
export function Field({
  label,
  hint,
  error,
  style,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  style?: React.CSSProperties
  children: ReactNode
}) {
  /** 中の欄が、打たれた文字を読み取れなかった理由。 */
  const [unread, setUnread] = useState<string | null>(null)
  const wrong = unread ?? error
  return (
    <label className="field" style={style}>
      <span>{label}</span>
      <Unread value={setUnread}>{children}</Unread>
      {wrong ? (
        <span className="error">{wrong}</span>
      ) : (
        hint && <span className="hint">{hint}</span>
      )}
    </label>
  )
}

const Unread = createContext<((problem: string | null) => void) | null>(null)

/** 打たれた文字を読み取れない理由（日付でない、など）を、囲んでいる {@link Field} の下に出す。 */
export function useFieldProblem(problem: string | null): void {
  const report = useContext(Unread)
  useLayoutEffect(() => {
    report?.(problem)
    return () => report?.(null)
  }, [report, problem])
}

/** {@link Field} に入れない欄（表の中など）の、読み取れない理由を受け取る。 */
export const UnreadTo = ({
  report,
  children,
}: {
  report: (problem: string | null) => void
  children: ReactNode
}) => <Unread value={report}>{children}</Unread>

/** 前後のページへ。1ページに収まるときは何も出さない。 */
export function Pager({
  offset,
  limit,
  total,
  onMove,
}: {
  offset: number
  limit: number
  total: number
  onMove: (offset: number) => void
}) {
  if (total <= limit) return null
  const last = Math.min(offset + limit, total)
  return (
    <div className="pager">
      <span>{`${(offset + 1).toLocaleString()}–${last.toLocaleString()} / ${total.toLocaleString()}件`}</span>
      <button
        className="btn btn-sm btn-icon btn-ghost"
        aria-label="前のページ"
        disabled={offset === 0}
        onClick={() => onMove(Math.max(0, offset - limit))}
      >
        <Icon name="left" />
      </button>
      <button
        className="btn btn-sm btn-icon btn-ghost"
        aria-label="次のページ"
        disabled={last >= total}
        onClick={() => onMove(offset + limit)}
      >
        <Icon name="right" />
      </button>
    </div>
  )
}
