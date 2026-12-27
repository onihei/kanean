import { useState } from 'react'
import { RAW_STATES, wideKana, type RawState } from '@kanean/shared'
import { api, type RawListFilter, type RawTransactionView } from '../api.js'
import { EntryDrawer } from '../components/EntryDrawer.js'
import { AccountName } from '../components/JournalTable.js'
import { MonthPicker } from '../components/MonthPicker.js'
import { monthDay, slashDate } from '../lib/date.js'
import { monthBounds, yenText } from '../lib/format.js'
import { useKept, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { TextCol, YenCol } from '../ui/cols.js'
import { Icon } from '../ui/Icon.js'
import { Empty, Loaded, Pager, Seg } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt, Menu, type MenuItem } from '../ui/overlay.js'
import { SearchBox } from '../ui/SearchBox.js'

const PAGE_SIZE = 100
const STATE_LABEL: Record<RawState, string> = {
  draft: '確認待ち',
  confirmed: '確定',
  ignored: '載せない',
  pending: '仕訳なし',
}

interface View {
  state: RawState | 'all'
  accountRef: string
  month: string | null
  q: string
  allYears: boolean
  offset: number
}
export const RAW_VIEW: View = {
  state: 'all',
  accountRef: '',
  month: null,
  q: '',
  allYears: false,
  offset: 0,
}

const stateOf = (r: RawTransactionView): RawState =>
  r.status === 'journalized'
    ? r.entryStatus === 'confirmed'
      ? 'confirmed'
      : 'draft'
    : r.status === 'ignored'
      ? 'ignored'
      : 'pending'

/** 取り込んだ明細の控え。どの明細がどの仕訳になったか、帳簿に載せなかったものは何かを確かめる。 */
export function RawTransactionsTab() {
  const { year, years, readOnly } = useWorkspace()
  const [view, setView] = useKept<View>('raw', RAW_VIEW)
  const [openId, setOpenId] = useState<number | null>(null)
  const services = useQuery('services', null, api.services, true)
  const filter: RawListFilter = {
    status: view.state === 'all' ? undefined : view.state,
    years: view.allYears ? 'all' : 'open',
    accountRef: view.accountRef,
    q: view.q,
    ...(view.month && !view.allYears ? monthBounds(view.month) : {}),
    offset: view.offset,
    limit: PAGE_SIZE,
  }
  const query = useQuery('rawTransactions', filter, () => api.rawTransactions(filter))
  const patch = (p: Partial<View>) => setView({ ...view, offset: 0, ...p })
  const move = (offset: number) => {
    patch({ offset })
    window.scrollTo({ top: 0 })
  }
  const counts = query.data?.counts
  const typed =
    useQuery('draftCount', null, api.draftCount, true).data?.years.find((y) => y.year === year.year)
      ?.typed ?? 0
  const filtered = view.state !== 'all' || !!view.accountRef || !!view.month || !!view.q
  const isOpen = (date: string) =>
    years.some((y) => y.status === 'open' && y.startDate <= date && date <= y.endDate)

  return (
    <ScreenPage lead="口座やサービスから取り込んだ明細の控えです。">
      <div className="toolbar">
        <SearchBox
          value={view.q}
          onChange={(q) => patch({ q })}
          placeholder="摘要・金額"
          label="取込明細を検索"
          width={200}
        />
        <select
          aria-label="口座"
          value={view.accountRef}
          onChange={(e) => patch({ accountRef: e.target.value })}
        >
          <option value="">すべての口座</option>
          {services.data?.map((s) => (
            <option key={s.accountRef} value={s.accountRef}>
              {s.name}
            </option>
          ))}
        </select>
        <Seg
          label="明細の状態"
          value={view.state}
          onChange={(state) => patch({ state })}
          options={[
            { value: 'all', label: 'すべて' },
            // 仕訳を削除したときだけ出る状態なので、無ければ並べない
            ...RAW_STATES.filter(
              (s) => s !== 'pending' || view.state === s || (counts?.pending ?? 0) > 0,
            ).map((s) => ({
              value: s,
              label: (
                <>
                  {STATE_LABEL[s]}
                  <span className="seg-count">{counts?.[s] ?? ''}</span>
                </>
              ),
            })),
          ]}
        />
      </div>
      {!view.allYears && <MonthPicker value={view.month} onChange={(month) => patch({ month })} />}
      <Loaded query={query}>
        {(page) => (
          <>
            <div className="row between list-summary">
              <span>
                <b>{page.total.toLocaleString()}</b>件
                <span className="muted">
                  {'　'}入金 {yenText(page.totalIn)}円{'　'}出金 {yenText(page.totalOut)}円{'　'}
                </span>
                {(view.allYears || page.outOfYearTotal > 0) && (
                  <button
                    type="button"
                    className="btn-link small"
                    onClick={() => patch({ allYears: !view.allYears, month: null })}
                  >
                    {view.allYears
                      ? '選んだ年度だけにする'
                      : `ほかの年度の${page.outOfYearTotal.toLocaleString()}件も表示`}
                  </button>
                )}
              </span>
              <Pager offset={view.offset} limit={PAGE_SIZE} total={page.total} onMove={move} />
            </div>
            {view.state === 'draft' && !view.accountRef && typed > 0 && (
              <p className="muted small list-note">
                ほかに、手で入力した確認待ちの仕訳が{typed}件あります。
                <a href={formatHash({ tab: 'services' })}>確認待ちの一覧</a>には、まとめて出ます。
              </p>
            )}
            {page.rawTransactions.length === 0 ? (
              filtered ? (
                <Empty title="条件に合う明細はありません">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setView({ ...RAW_VIEW, allYears: view.allYears })}
                  >
                    条件をすべて外す
                  </button>
                </Empty>
              ) : (
                <Empty
                  title={
                    readOnly
                      ? `${year.year}年度に取り込んだ明細はありません`
                      : `${year.year}年度の明細はまだありません`
                  }
                >
                  {!readOnly && (
                    <a className="btn" href={formatHash({ tab: 'services' })}>
                      明細を取り込む
                    </a>
                  )}
                </Empty>
              )
            ) : (
              <>
                <RawTable
                  rows={page.rawTransactions}
                  fullDate={view.allYears}
                  showAccount={!view.accountRef}
                  isOpen={isOpen}
                  onOpen={setOpenId}
                />
                <div className="row list-foot">
                  <Pager offset={view.offset} limit={PAGE_SIZE} total={page.total} onMove={move} />
                </div>
              </>
            )}
            {openId != null && (
              <EntryDrawer
                id={openId}
                ids={[...new Set(page.rawTransactions.flatMap((r) => r.journalEntryId ?? []))]}
                onMove={setOpenId}
                onClose={() => setOpenId(null)}
              />
            )}
          </>
        )}
      </Loaded>
    </ScreenPage>
  )
}

function RawTable({
  rows,
  fullDate,
  showAccount,
  isOpen,
  onOpen,
}: {
  rows: readonly RawTransactionView[]
  /** 年度をまたいで並べるときは、日付に年を付ける。 */
  fullDate: boolean
  showAccount: boolean
  isOpen: (date: string) => boolean
  onOpen: (entryId: number) => void
}) {
  // 残高は、口座を1つに絞ったときだけ出す。口座が混ざった一覧では、上下の行と続かない数字になる。
  const showBalance = !showAccount && rows.some((r) => r.balance !== null)
  return (
    <div className="tbl-wrap sticky-head">
      <table className="tbl fixed">
        <colgroup>
          <col className={fullDate ? 'date' : 'day'} />
          <col />
          {showAccount && (
            <TextCol
              least="96px"
              most="142px"
              texts={rows.map((r) => r.accountLabel ?? NO_ACCOUNT)}
            />
          )}
          <YenCol values={rows.map((r) => (r.direction === 'in' ? r.amount : null))} />
          <YenCol values={rows.map((r) => (r.direction === 'out' ? r.amount : null))} />
          {showBalance && <YenCol values={rows.map((r) => r.balance)} />}
          <col style={{ width: 214 }} />
          <col className="menu" />
        </colgroup>
        <thead>
          <tr>
            <th>日付</th>
            <th>摘要</th>
            {showAccount && <th>口座</th>}
            <th className="num">入金</th>
            <th className="num">出金</th>
            {showBalance && <th className="num">残高</th>}
            <th className="rule-l">仕訳</th>
            <th aria-label="操作" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.id}
              className={r.journalEntryId ? 'clickable' : undefined}
              onClick={() => r.journalEntryId && onOpen(r.journalEntryId)}
            >
              <td className="sub">{fullDate ? slashDate(r.txnDate) : monthDay(r.txnDate)}</td>
              <td title={wideKana(r.description ?? '') || undefined}>
                {wideKana(r.description ?? '')}
              </td>
              {showAccount && (
                <td className="sub" title={r.accountLabel ?? undefined}>
                  {r.accountLabel ?? NO_ACCOUNT}
                </td>
              )}
              <td className="num">{r.direction === 'in' && <Money v={r.amount} />}</td>
              <td className="num">{r.direction === 'out' && <Money v={r.amount} />}</td>
              {showBalance && (
                <td className="num sub">{r.balance !== null && <Money v={r.balance} />}</td>
              )}
              <td className="rule-l">
                <Booked row={r} open={isOpen(r.txnDate)} />
              </td>
              <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                <RowActions row={r} onOpen={onOpen} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** ボタンを読み上げるときの、行の名前。 */
const nameOf = (row: RawTransactionView): string =>
  `${monthDay(row.txnDate)} ${row.description ?? ''}`

/** 連携を外した口座の明細に出す、口座の名前。 */
const NO_ACCOUNT = '（連携を外した口座）'

/** どの科目に記帳したか。まだなら、いまの状態と、仕訳にするボタン。 */
function Booked({ row, open }: { row: RawTransactionView; open: boolean }) {
  const state = stateOf(row)
  if (state === 'ignored' || state === 'pending') {
    return (
      <span className="row between">
        {state === 'ignored' ? (
          <span className="muted">帳簿に載せない</span>
        ) : (
          <span className="badge warn">仕訳なし</span>
        )}
        <button
          type="button"
          className="btn-link"
          aria-label={`${nameOf(row)}を仕訳にする`}
          disabled={!open}
          title={open ? undefined : '締めた年度の明細は仕訳に戻せません'}
          onClick={() => void attempt(() => api.restoreRaw(row.id), '確認待ちに戻しました')}
        >
          仕訳にする
        </button>
      </span>
    )
  }
  return (
    <>
      {state === 'draft' && <span className="badge warn">確認待ち</span>}{' '}
      <AccountName
        account={row.counterAccount ?? ''}
        sub={row.counterSubAccount}
        draft={state === 'draft'}
      />
    </>
  )
}

function RowActions({
  row,
  onOpen,
}: {
  row: RawTransactionView
  onOpen: (entryId: number) => void
}) {
  const state = stateOf(row)
  const entryId = row.journalEntryId
  if (state === 'ignored' || state === 'pending') return null
  const items: MenuItem[] =
    entryId === null
      ? []
      : [{ label: '仕訳を見る', icon: 'journal', onSelect: () => onOpen(entryId) }]
  if (state === 'draft') {
    items.push(
      row.transfer
        ? {
            label: '振替をやめて2件に戻す',
            icon: 'undo',
            onSelect: () => void attempt(() => api.unlinkTransfer(row.id), '2件の明細に戻しました'),
          }
        : {
            label: '帳簿に載せない',
            icon: 'x',
            onSelect: () =>
              void attempt(() => api.ignoreRaw(row.id), '帳簿に載せない明細にしました'),
          },
    )
  }
  return (
    <Menu
      className="btn btn-icon btn-sm btn-ghost"
      label={`${nameOf(row)}の操作`}
      align="right"
      button={<Icon name="more" />}
      items={items}
    />
  )
}
