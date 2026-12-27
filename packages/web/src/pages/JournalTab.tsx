import { useState } from 'react'
import { BULK_EDIT_LIMIT, type BulkEditResult } from '@kanean/shared'
import { api, qsOf, type EntryView } from '../api.js'
import { BulkEditDialog, type BulkEditKind } from '../components/BulkEditDialog.js'
import { CsvButton } from '../components/CsvButton.js'
import { EntryDrawer } from '../components/EntryDrawer.js'
import { HistoryDialog } from '../components/HistoryDialog.js'
import { JournalTable } from '../components/JournalTable.js'
import { MonthPicker } from '../components/MonthPicker.js'
import { NoEntries } from '../components/NoEntries.js'
import { useDraftNote } from '../components/report.js'
import { TaxCategorySelect } from '../components/TaxCategorySelect.js'
import { undoEdits } from '../components/undo.js'
import { yenText } from '../lib/format.js'
import {
  ALL_ENTRIES,
  describeView,
  fixedElsewhere,
  toFilter,
  useJournalView,
  type JournalView,
} from '../lib/journal.js'
import { useAccountOptions, useCounterpartyOptions, useMasters } from '../lib/masters.js'
import { periodLabel } from '../lib/period.js'
import { useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import { Icon } from '../ui/Icon.js'
import { Combo, MoneyInput } from '../ui/inputs.js'
import { Empty, Field, Loaded, Page, Pager, Seg } from '../ui/layout.js'
import { attempt, toast } from '../ui/overlay.js'
import { PaperHead, PrintButton, printPaper } from '../ui/print.js'
import { SearchBox } from '../ui/SearchBox.js'

const PAGE_SIZE = 100

const STATUS_LABELS = { confirmed: '確定', draft: '確認待ち', all: 'すべて' } as const
const DETAIL_KEYS = [
  'account',
  'counterpartyId',
  'taxCategoryId',
  'amountMin',
  'amountMax',
] as const

/** 仕訳帳。 */
export function JournalTab() {
  const { year, book, readOnly } = useWorkspace()
  // 選び始めてから読むと、部門のボタンだけがあとから出てくる。
  const masters = useMasters()
  const { departments } = masters
  const [view, setView] = useJournalView()
  const [openId, setOpenId] = useState<number | null>(null)
  const [history, setHistory] = useState(false)
  const [picked, setPicked] = useState<ReadonlyMap<number, EntryView>>(new Map())
  const active = DETAIL_KEYS.filter((k) => view[k] != null).length
  const [showDetail, setShowDetail] = useState(active > 0)
  const narrowed = active > 0 || view.q !== '' || view.month !== null
  const filter = toFilter(view)
  const query = useQuery('journal', { ...filter, offset: view.offset }, () =>
    api.entries({ ...filter, offset: view.offset, limit: PAGE_SIZE }),
  )
  /** 探しているものが、まだ確認待ちにあるとき、その件数。 */
  const missed = narrowed && view.status === 'confirmed' && query.data?.total === 0
  const waiting =
    useQuery('journal/waiting', missed ? filter : null, () =>
      missed
        ? api.entries({ ...filter, status: 'draft', limit: 1 }).then((p) => p.total)
        : Promise.resolve(0),
    ).data ?? 0
  const unconfirmed = useDraftNote()

  /** 条件を変えたら1ページ目に戻す。見えなくなった仕訳を、選んだままにしない。 */
  const patch = (p: Partial<JournalView>) => {
    setView({ ...view, offset: 0, ...p })
    setPicked(new Map())
  }
  const move = (offset: number) => {
    setView({ ...view, offset })
    window.scrollTo({ top: 0 })
  }

  /** 紙の仕訳帳は、日付の古い順に全件を並べる。 */
  const print = async () => {
    const { entries, amountTotal } = await api.entries({ ...filter, order: 'asc' })
    const notes = [
      periodLabel({ month: view.month, upTo: false }, year.year),
      '（単位: 円）',
      view.status !== 'confirmed' && STATUS_LABELS[view.status],
      ...describeView(view, masters),
    ]
    await printPaper(
      <>
        <PaperHead
          title="仕訳帳"
          book={book.name}
          caption={notes.filter(Boolean).join('　')}
          note={view.status === 'confirmed' ? unconfirmed : null}
        />
        <JournalTable entries={entries} showStatus={view.status === 'all'} total={amountTotal} />
      </>,
    )
  }

  return (
    <Page
      title="仕訳帳"
      actions={
        <>
          <CsvButton
            path={`/api/reports/journal.csv${qsOf({ ...filter })}`}
            filename={`仕訳帳_${view.month ?? year.year}.csv`}
          />
          <PrintButton onPrint={print} />
          {!readOnly && (
            <a
              className={query.data?.total === 0 && !narrowed ? 'btn' : 'btn btn-primary'}
              href={formatHash({ tab: 'entry' })}
            >
              <Icon name="plus" />
              仕訳を入力
            </a>
          )}
        </>
      }
    >
      <div className="toolbar">
        <SearchBox
          value={view.q}
          onChange={(q) => patch({ q })}
          placeholder="摘要・取引先・金額・No."
          label="仕訳を検索"
          width={290}
        />
        <Seg
          label="表示する仕訳"
          value={view.status}
          onChange={(status) => patch({ status })}
          options={(['confirmed', 'draft', 'all'] as const).map((value) => ({
            value,
            label: STATUS_LABELS[value],
          }))}
        />
        <button
          type="button"
          className={active > 0 ? 'btn on' : 'btn'}
          aria-expanded={showDetail}
          onClick={() => setShowDetail(!showDetail)}
        >
          <Icon name="filter" />
          絞り込み
          {active > 0 && <span className="count corner">{active}</span>}
        </button>
        <span className="spacer" />
        {!readOnly && !view.selecting && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setView({ ...view, selecting: true })}
          >
            まとめて直す
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => setHistory(true)}>
          変更の履歴
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => patch({ order: view.order === 'asc' ? 'desc' : 'asc' })}
        >
          <Icon name={view.order === 'asc' ? 'oldest' : 'newest'} size={13} />
          {view.order === 'asc' ? '古い順' : '新しい順'}
        </button>
      </div>
      {showDetail && <DetailFilter view={view} active={active} onChange={patch} />}
      <MonthPicker value={view.month} onChange={(month) => patch({ month })} />

      <Loaded query={query}>
        {(page) => (
          <>
            <div className="row between list-summary">
              <span>
                <b>{page.total.toLocaleString()}</b>件
                <span className="muted">
                  {'　'}金額の合計 {yenText(page.amountTotal)}円
                </span>
              </span>
              <Pager offset={view.offset} limit={PAGE_SIZE} total={page.total} onMove={move} />
            </div>
            {page.entries.length === 0 ? (
              narrowed ? (
                <Empty
                  title={waiting > 0 ? '確定した仕訳にはありません' : '条件に合う仕訳はありません'}
                >
                  {waiting > 0 && <p>確認待ちに{waiting.toLocaleString()}件あります。</p>}
                  <span className="row">
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        patch({
                          ...ALL_ENTRIES,
                          status: view.status,
                          order: view.order,
                          selecting: view.selecting,
                        })
                      }
                    >
                      条件をすべて外す
                    </button>
                    {waiting > 0 && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => patch({ status: 'draft' })}
                      >
                        確認待ちを見る
                      </button>
                    )}
                  </span>
                </Empty>
              ) : view.status === 'draft' ? (
                <Empty icon="ok" title="確認待ちの仕訳はありません" />
              ) : (
                <NoEntries icon="journal" />
              )
            ) : (
              <>
                <JournalTable
                  entries={page.entries}
                  selectedId={openId}
                  onOpen={setOpenId}
                  showStatus={view.status === 'all'}
                  pick={
                    view.selecting
                      ? {
                          picked: new Set(picked.keys()),
                          onPick: (entries, on) => {
                            const next = new Map(picked)
                            for (const e of entries)
                              if (on) next.set(e.id, e)
                              else next.delete(e.id)
                            setPicked(next)
                          },
                        }
                      : undefined
                  }
                />
                <div className="row list-foot">
                  <Pager offset={view.offset} limit={PAGE_SIZE} total={page.total} onMove={move} />
                </div>
              </>
            )}
            {view.selecting && (
              <Picked
                key={JSON.stringify(toFilter(view))}
                view={view}
                total={page.total}
                entries={[...picked.values()]}
                hasDepartments={departments.length > 0}
                onPick={(entries) => setPicked(new Map(entries.map((e) => [e.id, e])))}
                onClose={() => patch({ selecting: false, offset: view.offset })}
              />
            )}
            {openId != null && (
              <EntryDrawer
                id={openId}
                ids={page.entries.map((e) => e.id)}
                onMove={setOpenId}
                onClose={() => setOpenId(null)}
              />
            )}
          </>
        )}
      </Loaded>
      {history && <HistoryDialog onClose={() => setHistory(false)} />}
    </Page>
  )
}

/** まとめて直す仕訳を選んでいる間、画面の下に出し続ける。 */
function Picked({
  view,
  total,
  entries,
  hasDepartments,
  onPick,
  onClose,
}: {
  view: JournalView
  total: number
  entries: readonly EntryView[]
  hasDepartments: boolean
  onPick: (entries: readonly EntryView[]) => void
  onClose: () => void
}) {
  const [editing, setEditing] = useState<BulkEditKind | null>(null)
  const [busy, setBusy] = useState(false)
  /** 条件には合うが、ほかの画面で入れたので選べない仕訳の数。すべて選ぶまでは分からない。 */
  const [fixed, setFixed] = useState(0)
  /** 直せずに残った仕訳の理由。 */
  const [refused, setRefused] = useState('')
  const pickAll = async () => {
    setBusy(true)
    await attempt(async () => {
      const { entries: found } = await api.entries({ ...toFilter(view), limit: BULK_EDIT_LIMIT })
      const ours = found.filter((e) => !fixedElsewhere(e))
      setFixed(found.length - ours.length)
      onPick(ours)
    })
    setBusy(false)
  }
  const done = ({ logIds, skipped }: BulkEditResult) => {
    // 直せなかった仕訳だけを、理由と一緒に選んだままにする。
    onPick(entries.filter((e) => skipped.some((s) => s.entryId === e.id)))
    setRefused(
      skipped.length > 0 ? `${skipped.length}件は直せませんでした。${skipped[0].reason}` : '',
    )
    if (logIds.length === 0) return
    toast(`${logIds.length}件の仕訳を直しました`, undoEdits(logIds))
  }
  return (
    <div className="pick-bar" role="region" aria-label="まとめて直す">
      <b className="nowrap">
        {entries.length === 0
          ? '仕訳を選んでください'
          : `${entries.length.toLocaleString()}件を選択中`}
      </b>
      {entries.length + fixed < total && total <= BULK_EDIT_LIMIT && (
        <button type="button" className="btn-link" disabled={busy} onClick={() => void pickAll()}>
          {total.toLocaleString()}件すべてを選ぶ
        </button>
      )}
      {fixed > 0 && (
        <span className="muted small">固定資産や請求書の画面で入れた{fixed}件を除いています</span>
      )}
      <span className="spacer" />
      <button
        type="button"
        className="btn"
        disabled={entries.length === 0}
        onClick={() => setEditing('account')}
      >
        科目を変える
      </button>
      <button
        type="button"
        className="btn"
        disabled={entries.length === 0}
        onClick={() => setEditing('tax')}
      >
        税区分を変える
      </button>
      <button
        type="button"
        className="btn"
        disabled={entries.length === 0}
        onClick={() => setEditing('counterparty')}
      >
        取引先を付ける
      </button>
      {hasDepartments && (
        <button
          type="button"
          className="btn"
          disabled={entries.length === 0}
          onClick={() => setEditing('department')}
        >
          部門を付ける
        </button>
      )}
      <button type="button" className="btn btn-ghost" onClick={onClose}>
        やめる
      </button>
      {refused && <p className="error-text small">{refused}</p>}
      {editing && (
        <BulkEditDialog
          kind={editing}
          entries={entries}
          filteredBy={view.account}
          onDone={done}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}

function DetailFilter({
  view,
  active,
  onChange,
}: {
  view: JournalView
  active: number
  onChange: (p: Partial<JournalView>) => void
}) {
  const { year } = useWorkspace()
  const accounts = useAccountOptions()
  const counterparties = [
    { key: 'none', label: '（取引先なし）', search: 'なし nashi' },
    ...useCounterpartyOptions(),
  ]
  return (
    <div className="filter-panel">
      <Field label="科目・補助科目" style={{ width: 220 }}>
        <Combo
          placeholder="すべて"
          value={view.account}
          options={accounts}
          onChange={(account) => onChange({ account })}
        />
      </Field>
      <Field label="取引先" style={{ width: 200 }}>
        <Combo
          placeholder="すべて"
          value={view.counterpartyId == null ? null : String(view.counterpartyId)}
          options={counterparties}
          onChange={(id) =>
            onChange({ counterpartyId: id === 'none' ? id : id ? Number(id) : null })
          }
        />
      </Field>
      <Field label="税区分" style={{ width: 170 }}>
        <TaxCategorySelect
          usedOnly
          className={view.taxCategoryId === null ? 'unset' : undefined}
          emptyLabel="すべて"
          date={year.endDate}
          value={view.taxCategoryId}
          onChange={(taxCategoryId) => onChange({ taxCategoryId })}
        />
      </Field>
      <Field label="金額">
        <span className="with-suffix">
          <MoneyInput
            aria-label="金額の下限"
            style={{ width: 100 }}
            value={view.amountMin}
            onChange={(amountMin) => onChange({ amountMin })}
          />
          〜
          <MoneyInput
            aria-label="金額の上限"
            style={{ width: 100 }}
            value={view.amountMax}
            onChange={(amountMax) => onChange({ amountMax })}
          />
        </span>
      </Field>
      {active > 0 && (
        <button
          type="button"
          className="btn-link small"
          onClick={() =>
            onChange({
              account: null,
              counterpartyId: null,
              taxCategoryId: null,
              amountMin: null,
              amountMax: null,
            })
          }
        >
          外す
        </button>
      )}
    </div>
  )
}
