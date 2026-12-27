import { NO_SUB_ID, STATEMENT_SECTIONS } from '@kanean/shared'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { api, ledgerUrl, type GeneralLedger, type SubLedger, type TrialBalance } from '../api.js'
import { CsvButton } from '../components/CsvButton.js'
import { EntryDrawer } from '../components/EntryDrawer.js'
import { LedgerTable, subNote } from '../components/LedgerTable.js'
import { MonthPicker } from '../components/MonthPicker.js'
import { NoEntries } from '../components/NoEntries.js'
import { useDraftNote } from '../components/report.js'
import { monthBounds } from '../lib/format.js'
import { matcher, searchTarget } from '../lib/kana.js'
import { shortCompany } from '../lib/labels.js'
import { ledgerPeriod } from '../lib/ledger.js'
import { useMasters } from '../lib/masters.js'
import { periodLabel, useReportPeriod } from '../lib/period.js'
import { useKept, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { BackLink } from '../nav/BackLink.js'
import { SCREENS } from '../nav/nav.js'
import { formatHash, navigate, replaceRoute, useHashRoute } from '../nav/route.js'
import { Icon } from '../ui/Icon.js'
import { Loaded, Page } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt, Menu } from '../ui/overlay.js'
import { PaperHead, printPaper } from '../ui/print.js'

/** 元帳で見る月（null は通年）。帳票と同じ期間を使うが、元帳は1か月か通年なので、年初からの累計は通年として開く。 */
function useLedgerMonth(): [string | null, (month: string | null) => void] {
  const { period, setPeriod } = useReportPeriod()
  return [period.upTo ? null : period.month, (month) => setPeriod({ month, upTo: false })]
}

/**
 * 総勘定元帳・補助元帳。左で科目を選び、右に期首からの動きを月計・累計つきで出す。
 * 試算表などの科目から開いたとき（accountId あり・別のタブ）は、上に戻る道を出す。
 */
export function LedgerView({ accountId, subId }: { accountId?: number; subId?: number }) {
  const { tab } = useHashRoute()
  const [last, setLast] = useKept<number | null>('ledger/account', null)
  const balances = useQuery('trial', {}, () => api.trialBalance())
  const [month] = useLedgerMonth()
  const atMonth = useQuery('trial/month', { month }, async () =>
    month === null ? null : api.trialBalance({ to: monthBounds(month).to }),
  )
  const rows = (balances.data?.rows ?? []).toSorted(
    (a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section),
  )
  const first = (rows.find((r) => r.debit + r.credit > 0) ?? rows[0])?.accountId

  // 科目を指定せずに開いたら、前に見ていた科目（無ければ先頭）を出す。
  useEffect(() => {
    if (accountId != null) setLast(accountId)
    else if (last ?? first) replaceRoute({ tab: 'ledger', ledgerAccountId: last ?? first })
  }, [accountId, last, first, setLast])

  if (!balances.data && balances.error)
    return (
      <Page title="総勘定元帳">
        <Loaded query={balances}>{() => null}</Loaded>
      </Page>
    )
  if (balances.data && first == null) {
    return (
      <Page title="総勘定元帳">
        <NoEntries icon="ledger">科目ごとに、日付順の動きと残高を出します。</NoEntries>
      </Page>
    )
  }
  const from = SCREENS.find((s) => s.key === tab)
  return (
    <>
      {tab !== 'ledger' && from && <BackLink to={{ tab }}>{from.label}に戻る</BackLink>}
      <div className="with-list">
        <AccountList
          balances={rows}
          at={(month !== null && atMonth.data) || balances.data}
          accountId={accountId}
          subId={subId}
        />
        <div className="grow">
          {accountId != null && (
            <Ledger
              key={`${accountId}/${subId ?? ''}`}
              accountId={accountId}
              subId={subId}
              all={rows.map((r) => r.accountId)}
            />
          )}
        </div>
      </div>
    </>
  )
}

const SECTIONS: readonly string[] = STATEMENT_SECTIONS

/**
 * @param balances 年度のうちに動きのある科目。月を替えても並びは変えない。
 * @param at 添える残高。月を選んでいれば、その月の終わり（右の元帳の残高と同じ時点）。
 */
function AccountList({
  balances,
  at,
  accountId,
  subId,
}: {
  balances: TrialBalance['rows']
  at: TrialBalance | null | undefined
  accountId?: number
  subId?: number
}) {
  const { tab } = useHashRoute()
  const { accounts } = useMasters()
  const [q, setQ] = useState('')
  const hit = matcher(q)
  const readings = new Map(accounts.map((a) => [a.id, a.searchKey]))
  const then = new Map(at?.rows.map((r) => [r.accountId, r]))
  const shown = balances.filter(
    (b) => !q || hit(searchTarget(b.accountName, readings.get(b.accountId))),
  )
  // 絞り込みから外れた科目へ（⌘K などで）移ったら、いま見ている科目が一覧に無い、ということのないように絞り込みをやめる。
  const [seen, setSeen] = useState(accountId)
  if (seen !== accountId) {
    setSeen(accountId)
    if (q && !shown.some((b) => b.accountId === accountId)) setQ('')
  }
  /** 欄に打ったまま、Enter で先頭の科目を、↓↑ で前後の科目を開く。 */
  const pick = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const at = shown.findIndex((b) => b.accountId === accountId)
    const next =
      e.key === 'Enter'
        ? shown[0]
        : e.key === 'ArrowDown'
          ? shown[at + 1]
          : e.key === 'ArrowUp'
            ? shown[at - 1]
            : undefined
    if (!next) return
    e.preventDefault()
    navigate({ tab, ledgerAccountId: next.accountId })
  }
  const current = useRef<HTMLAnchorElement>(null)
  const loaded = balances.length > 0
  useEffect(() => {
    void current.current?.scrollIntoView({ block: 'nearest' })
  }, [accountId, loaded])

  return (
    <aside className="side-list">
      <span className="search">
        <Icon name="search" />
        <input
          value={q}
          placeholder="科目を探す"
          aria-label="科目を探す"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={pick}
        />
      </span>
      <nav>
        {shown.map((b, i) => {
          const subs =
            b.accountId === accountId
              ? b.subs.map((s) => ({ ...s, id: s.subAccountId ?? NO_SUB_ID }))
              : []
          return (
            <div key={b.accountId}>
              {b.section !== shown[i - 1]?.section && <div className="nav-group">{b.section}</div>}
              <a
                ref={b.accountId === accountId ? current : undefined}
                className={b.accountId === accountId && subId == null ? 'active' : undefined}
                href={formatHash({ tab, ledgerAccountId: b.accountId })}
              >
                <span className="ellipsis">{b.accountName}</span>
                <Money v={then.get(b.accountId)?.balance ?? 0} />
              </a>
              {subs.map((s) => (
                <a
                  key={s.id}
                  className={s.id === subId ? 'subitem active' : 'subitem'}
                  href={formatHash({ tab, ledgerAccountId: b.accountId, ledgerSubId: s.id })}
                  title={s.name}
                >
                  <span className="ellipsis">{shortCompany(s.name)}</span>
                  <Money
                    v={
                      then.get(b.accountId)?.subs.find((t) => t.subAccountId === s.subAccountId)
                        ?.balance ?? 0
                    }
                  />
                </a>
              ))}
            </div>
          )
        })}
        {q && shown.length === 0 && <p className="muted small">条件に合う科目はありません。</p>}
      </nav>
    </aside>
  )
}

/** @param all 帳簿に動きのある科目。元帳を全部刷るときの並び。 */
function Ledger({
  accountId,
  subId,
  all,
}: {
  accountId: number
  subId?: number
  all: readonly number[]
}) {
  const { year, book } = useWorkspace()
  const [openId, setOpenId] = useState<number | null>(null)
  const [month, setMonth] = useLedgerMonth()
  const query = useQuery(`ledger/${accountId}/${subId ?? ''}`, null, () =>
    api.ledger(accountId, subId),
  )
  const ledger = query.data
  const title = ledger
    ? 'subAccountName' in ledger
      ? `${ledger.accountName} ／ ${ledger.subAccountName}`
      : ledger.accountName
    : ''
  const kind = subId != null ? '補助元帳' : '総勘定元帳'
  const label = periodLabel({ month, upTo: false }, year.year)
  const unconfirmed = useDraftNote()
  const print = async (ledgers: readonly (GeneralLedger | SubLedger)[], paperTitle: string) =>
    printPaper(
      <>
        <PaperHead
          title={paperTitle}
          book={book.name}
          caption={`${label}　（単位: 円）`}
          note={unconfirmed}
        />
        {ledgers.map((l) => (
          <section key={l.accountId} className="print-section">
            <LedgerTable
              ledger={l}
              month={month}
              paper={{ name: ledgers.length > 1 ? l.accountName : undefined }}
            />
          </section>
        ))}
      </>,
    )
  return (
    <Page
      title={title || kind}
      lead={ledger && [kind, subNote(ledger)].filter(Boolean).join('　')}
      actions={
        ledger && (
          <>
            <CsvButton
              path={ledgerUrl(accountId, subId, {
                file: '/csv',
                ...(month !== null && monthBounds(month)),
              })}
              filename={`${kind}_${title.replace(' ／ ', '_')}_${label}.csv`}
            />
            <Menu
              className="btn print-button"
              align="right"
              button={
                <>
                  <Icon name="print" />
                  印刷
                </>
              }
              items={[
                {
                  label: `${title}（${label}）`,
                  onSelect: () => void attempt(() => print([ledger], `${kind}　${title}`)),
                },
                {
                  label: `すべての科目（${label}）`,
                  onSelect: () =>
                    void attempt(async () =>
                      print(
                        await Promise.all(all.map((id) => api.ledger(id).then((l) => l!))),
                        '総勘定元帳',
                      ),
                    ),
                },
              ]}
            />
          </>
        )
      }
      tabs={<MonthPicker value={month} onChange={setMonth} />}
    >
      <Loaded query={query}>
        {(data) =>
          data && (
            <>
              <LedgerTable ledger={data} month={month} selectedId={openId} onOpen={setOpenId} />
              {openId != null && (
                <EntryDrawer
                  id={openId}
                  ids={[
                    ...new Set(
                      ledgerPeriod(data, month).months.flatMap((m) => m.rows.map((r) => r.entryId)),
                    ),
                  ]}
                  onMove={setOpenId}
                  onClose={() => setOpenId(null)}
                />
              )}
            </>
          )
        }
      </Loaded>
    </Page>
  )
}
