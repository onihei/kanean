import { useCallback, useEffect, useMemo, useState } from 'react'
import { SCREEN_LABELS } from '@kanean/shared'
import { api, setCurrentBookId, type AppMode, type BookInfo, type FiscalYearView } from './api.js'
import { EntryDrawer } from './components/EntryDrawer.js'
import { YearBar } from './components/YearBar.js'
import { clearQueryCache } from './lib/query.js'
import { inDesktop } from './lib/shell.js'
import { topDialog } from './lib/unsaved.js'
import { WorkspaceContext, type Workspace } from './lib/workspace.js'
import { CommandPalette } from './nav/CommandPalette.js'
import { navigate, replaceRoute, useHashRoute, type Route } from './nav/route.js'
import { Sidebar } from './nav/Sidebar.js'
import { useCutText } from './ui/cutText.js'
import { useFocusKeeper } from './ui/focusKeeper.js'
import { dropToastActions, OverlayHost } from './ui/overlay.js'
import { PaperHost, printCurrent } from './ui/print.js'
import { Welcome } from './ui/Welcome.js'
import { FiscalYearSetup } from './pages/FiscalYearSetup.js'
import { ModeSetup } from './pages/ModeSetup.js'
import { BookPicker } from './pages/BookPicker.js'
import { BrokenBook } from './pages/BrokenBook.js'
import { PersonalBookRepair } from './pages/PersonalBookRepair.js'
import { HomeTab } from './pages/HomeTab.js'
import { ReviewTab } from './pages/ReviewTab.js'
import { RawTransactionsTab } from './pages/RawTransactionsTab.js'
import { ReconcileTab } from './pages/ReconcileTab.js'
import { EntryTab } from './pages/EntryTab.js'
import { JournalTab } from './pages/JournalTab.js'
import { TrialBalanceTab } from './pages/TrialBalanceTab.js'
import { PlTab } from './pages/PlTab.js'
import { BsTab } from './pages/BsTab.js'
import { TrendTab } from './pages/TrendTab.js'
import { DepartmentReportTab } from './pages/DepartmentReportTab.js'
import { ConsumptionTaxTab } from './pages/ConsumptionTaxTab.js'
import { IncomeTaxTab } from './pages/IncomeTaxTab.js'
import { FilingTab } from './pages/FilingTab.js'
import { FixedAssetsTab } from './pages/FixedAssetsTab.js'
import { InvoicesTab } from './pages/InvoicesTab.js'
import { ProrationTab } from './pages/ProrationTab.js'
import { StatementTab } from './pages/StatementTab.js'
import { ClosingTab } from './pages/ClosingTab.js'
import { SettingsTab } from './pages/SettingsTab.js'
import { LedgerView } from './pages/LedgerView.js'

/**
 * 前回開いた帳簿の記憶。**自動で開くためではなく、帳簿選択画面でハイライトするため**に使う
 * （web-app spec「前回開いた帳簿を示す」）。事務所モードでは前回の帳簿を黙って開かない＝
 * 別の顧問先の帳簿に気づかず仕訳を打つ、という最悪の事故を構造的に防ぐ。
 */
const BOOK_STORAGE_KEY = 'kanean.bookId'

/**
 * 起動シーケンス（app-mode spec / web-app spec「初回セットアップ導線」）。
 *
 *   GET /api/app-mode
 *     ├ 未設定    → ModeSetup（選ぶまで進まない）
 *     ├ personal → アクティブ1冊をそのまま開く。2冊以上なら PersonalBookRepair
 *     └ office   → BookPicker（必ず選ぶ）→ Workbench →「帳簿を閉じる」で戻る
 *
 * 認証は無い（サーバは 127.0.0.1 限定バインド）。サーバが起動時に最低1冊を用意するため
 * アクティブな帳簿は必ず1冊以上ある。取得失敗＝サーバ未起動などの異常。
 */
export function App() {
  useCutText()
  useFocusKeeper()
  return (
    <>
      <Startup />
      <OverlayHost />
    </>
  )
}

function Startup() {
  const [mode, setMode] = useState<AppMode | null | 'loading' | 'error'>('loading')
  const [books, setBooks] = useState<BookInfo[] | null>(null)
  const [bookId, setBookId] = useState<string | null>(null)

  const loadBooks = () => api.books().then((list) => (setBooks(list), list))

  useEffect(() => {
    api
      .appMode()
      .then((m) => {
        setMode(m)
        return loadBooks()
      })
      .catch(() => setMode('error'))
  }, [])

  const openBook = (id: string) => {
    localStorage.setItem(BOOK_STORAGE_KEY, id)
    setCurrentBookId(id) // ← 以降の API 呼び出しが X-Book-Id を載せる
    clearQueryCache()
    setBookId(id)
  }

  // じぶんの帳簿モードは唯一のアクティブ帳簿へ直行する（選ばせない）。
  // 選択中の帳簿が消えた（アーカイブされた等）ときは選び直しへ戻す。
  useEffect(() => {
    if (books === null) return
    if (mode === 'personal' && books.length === 1 && bookId !== books[0].id) openBook(books[0].id)
    else if (bookId !== null && !books.some((b) => b.id === bookId)) setBookId(null)
  }, [mode, books, bookId])

  if (mode === 'loading' || (mode !== 'error' && books === null)) return null
  if (mode === 'error')
    return (
      <Welcome
        title="Kanean を開けませんでした"
        lead="アプリの中の処理が止まっています。Kanean を終了して、開き直してください。"
      >
        <button
          type="button"
          className="btn"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => window.location.reload()}
        >
          読み直す
        </button>
      </Welcome>
    )

  // モード未設定＝初回起動。何より先に選ばせる（既定へ倒さない）。
  if (mode === null) {
    return (
      <ModeSetup
        onDone={(m) => {
          setMode(m)
          loadBooks()
        }}
      />
    )
  }

  const active = books ?? []
  if (active.length === 0)
    return <Welcome title="開ける帳簿がありません">アプリを起動し直してください。</Welcome>

  const lastOpened = localStorage.getItem(BOOK_STORAGE_KEY)

  // じぶんの帳簿モードで不変条件が壊れている（外部でファイルを足した・復元した等）。
  // list[0] を黙って選ぶ＝気づかないうちにどれかの帳簿へ書き込む、なので選ばせて残りをアーカイブする。
  if (mode === 'personal' && active.length > 1) {
    return (
      <PersonalBookRepair
        books={active}
        onDone={() => {
          setBookId(null)
          loadBooks()
        }}
      />
    )
  }

  // 事務所モード: 必ず選んでから始める（前回分はハイライトのみ）。
  if (mode === 'office' && bookId === null) {
    return (
      <BookPicker
        books={active}
        lastOpenedId={lastOpened}
        onSelect={openBook}
        onCreated={(list, created) => {
          setBooks(list)
          openBook(created.id)
        }}
      />
    )
  }

  const book = bookId === null ? undefined : active.find((b) => b.id === bookId)
  if (!book) return null // personal の直行待ち・帳簿が消えた直後

  // key に bookId を渡し、帳簿の切替で画面をすべて作り直す（絞り込みなどを前の帳簿から持ち越さない）。
  return (
    <Workbench
      key={bookId}
      mode={mode}
      book={book}
      // 閉じたら経路も戻す。前の帳簿の科目 id や年度を、URL 経由で次の帳簿へ持ち越さない。
      closeBook={
        mode === 'office'
          ? () => {
              setBookId(null)
              replaceRoute({ tab: 'home', year: null })
            }
          : undefined
      }
      onBooksChanged={setBooks}
      onModeChanged={setMode}
      chooseMode={() => setMode(null)}
    />
  )
}

function Workbench({
  mode,
  book,
  closeBook,
  onBooksChanged,
  onModeChanged,
  chooseMode,
}: Pick<Workspace, 'mode' | 'book' | 'closeBook' | 'onBooksChanged' | 'onModeChanged'> & {
  chooseMode: () => void
}) {
  const [years, setYears] = useState<FiscalYearView[] | null>(null)
  const [error, setError] = useState('')
  const [searching, setSearching] = useState(false)
  /** 検索で見つけて開いた仕訳。どの画面の上にも出す。 */
  const [entry, setEntry] = useState<{ id: number; ids: readonly number[] } | null>(null)
  const route = useHashRoute()

  const reloadYears = useCallback(
    () =>
      api.fiscalYears().then(
        (list) => {
          setYears(list)
          setError('')
        },
        (e: Error) => setError(e.message),
      ),
    [],
  )
  useEffect(() => {
    void reloadYears()
  }, [reloadYears])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      const key = e.key.toLowerCase()
      const dialog = topDialog()
      if (key === 'w' && dialog && inDesktop) {
        // 窓を閉じる（＝終了する）前に、開いているダイアログを閉じる
        e.preventDefault()
        dialog.requestClose()
        return
      }
      // デスクトップ版にはブラウザの「ページ内検索」が無いので、画面の検索欄へ移る。欄が無ければ、全体の検索を開く。
      const find = key === 'f' && inDesktop
      if (key !== 'k' && !find && !(key === 'p' && inDesktop)) return
      e.preventDefault()
      if (key === 'p') return printCurrent()
      const box =
        find && document.querySelector<HTMLInputElement>(':is(dialog[open], .main) .search input')
      if (box) box.select()
      else setSearching((open) => !open)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // URL の年度がこの帳簿に無ければ（手で書き換えた・別の帳簿のリンク）、既定の年度で開く。
  const base = years?.find((y) => y.isDefault) ?? years?.at(-1)
  const year = years?.find((y) => y.year === route.year) ?? base
  const unknownYear = year != null && route.year != null && year.year !== route.year
  useEffect(() => {
    if (unknownYear) replaceRoute({ ...route, year: null })
  }, [unknownYear, route])

  useEffect(() => dropToastActions, [year?.id])

  // 窓の名前。ウインドウの一覧に出るほか、印刷を PDF で保存するときのファイル名にもなる。
  const title = `${SCREEN_LABELS[route.ledgerAccountId == null ? route.tab : 'ledger']}${year ? ` ${year.year}年度` : ''} — ${book.name}`
  useEffect(() => {
    document.title = title
  }, [title])

  const workspace = useMemo<Workspace | null>(() => {
    if (!year || !years) return null
    return {
      mode,
      book,
      years,
      year,
      readOnly: year.status !== 'open',
      selectYear: (y) => navigate({ ...route, year: y === base?.year ? null : y }),
      reloadYears,
      closeBook,
      onBooksChanged,
      onModeChanged,
    }
  }, [mode, book, years, year, base, route, reloadYears, closeBook, onBooksChanged, onModeChanged])

  if (error) return <BrokenBook book={book} reason={error} onRestored={reloadYears} />
  if (years?.length === 0) {
    return (
      <FiscalYearSetup
        mode={mode}
        onDone={reloadYears}
        onMovedIn={async (movedId) => {
          // まだ何も入れていないこの帳簿は、取り込んだ帳簿と入れ替える。
          if (movedId !== book.id) await api.archiveBook(book.id)
          onBooksChanged(await api.books())
          await reloadYears()
        }}
        back={
          closeBook
            ? { label: '帳簿の一覧に戻る', go: closeBook }
            : { label: '使い方を選び直す', go: chooseMode }
        }
      />
    )
  }
  if (!workspace || !year || unknownYear) return null

  return (
    <WorkspaceContext value={workspace}>
      <div className="shell">
        <Sidebar tab={route.tab} onSearch={() => setSearching(true)} />
        <main className="main">
          {base && <YearBar route={route} base={base} />}
          {/* 年度を替えたら画面を作り直す。前の年度の絞り込みや入力途中の値を残さない。 */}
          <Screen key={year.id} route={route} />
        </main>
      </div>
      {searching && (
        <CommandPalette
          onOpenEntry={(id, ids) => setEntry({ id, ids })}
          onClose={() => setSearching(false)}
        />
      )}
      {entry && (
        <EntryDrawer
          id={entry.id}
          ids={entry.ids}
          onMove={(id) => setEntry({ ...entry, id })}
          onClose={() => setEntry(null)}
        />
      )}
      <PaperHost />
    </WorkspaceContext>
  )
}

/** 同じ仕事の画面を行き来するタブ（ナビの項目が複数の画面を持つとき）。 */
function Screen({ route }: { route: Route }) {
  if (route.ledgerAccountId != null)
    return <LedgerView accountId={route.ledgerAccountId} subId={route.ledgerSubId} />
  switch (route.tab) {
    case 'home':
      return <HomeTab />
    case 'services':
      return <ReviewTab serviceId={route.serviceSubId} />
    case 'raw':
      return <RawTransactionsTab />
    case 'reconcile':
      return <ReconcileTab />
    case 'entry':
      return <EntryTab />
    case 'journal':
      return <JournalTab />
    case 'ledger':
      return <LedgerView />
    case 'trial':
      return <TrialBalanceTab />
    case 'pl':
      return <PlTab />
    case 'bs':
      return <BsTab />
    case 'trend':
      return <TrendTab />
    case 'dept':
      return <DepartmentReportTab />
    case 'tax':
      return <ConsumptionTaxTab />
    case 'incometax':
      return <IncomeTaxTab />
    case 'filing':
      return <FilingTab />
    case 'assets':
      return <FixedAssetsTab scheduleId={route.assetScheduleId} />
    case 'invoices':
      return <InvoicesTab route={route} />
    case 'proration':
      return <ProrationTab />
    case 'closing':
      return <ClosingTab />
    case 'statement':
      return <StatementTab />
    case 'settings':
      return <SettingsTab section={route.settingsSection} />
  }
}
