import { compareCell, type BookBackups } from '@kanean/shared'
import {
  api,
  type HomeAccount,
  type HomeReceivable,
  type HomeSummary,
  type McpLinkStatus,
  type MonthlyTrend,
} from '../api.js'
import { TaxForecastPanel } from '../components/home/TaxForecastPanel.js'
import { HouseholdNote } from '../components/report.js'
import { monthDay } from '../lib/date.js'
import { yen } from '../lib/format.js'
import { useDueInvoices } from '../lib/dueInvoices.js'
import { dateTime } from '../lib/history.js'
import { setupItems, todoItems, type SetupItem, type TodoItem } from '../lib/home.js'
import { settled, useKept, useQuery, type Query } from '../lib/query.js'
import { inDesktop } from '../lib/shell.js'
import { overviewSeries, trendPlLines } from '../lib/statement.js'
import { useStored } from '../lib/stored.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash, ledgerRoute } from '../nav/route.js'
import { useStartNextYear } from '../nav/startNextYear.js'
import { MonthlyChart } from '../ui/Chart.js'
import { Icon } from '../ui/Icon.js'
import { Kpi } from '../ui/Kpi.js'
import { Callout, Empty, Loading, Page, Panel } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt, toast } from '../ui/overlay.js'
import { RAW_VIEW } from './RawTransactionsTab.js'

/** ホーム。いまやることと、選んだ年度の状況。締めた年度を見ているときは、状況だけを出す。 */
export function HomeTab() {
  const { book, year, readOnly } = useWorkspace()
  const home = useQuery('home', null, api.home)
  const trend = useQuery('trend', null, () => api.monthlyTrend())
  const forecast = useQuery('forecast', null, () =>
    readOnly ? Promise.resolve(null) : api.taxForecast(),
  )
  const link = useQuery('mcpLink', null, api.mcpLink, true)
  const backups = useQuery('backups', { book: book.id }, () => api.backups(book.id), true)
  const queries = [home, trend, forecast]
  const errors = queries.filter((q) => q.error)
  // 確定した仕訳が1件も無いうちは、0の並ぶ集計を出さない。
  const started = trend.data?.lastMonth !== null
  // 年が明けたばかりで仕訳が無くても、前の年から持ち越した残高と、入金の予定はある。
  const receivables = readOnly ? [] : (home.data?.receivables ?? [])
  const side = home.data && (home.data.accounts.length > 0 || receivables.length > 0) && (
    <>
      <Accounts accounts={home.data.accounts} />
      {receivables.length > 0 && <Receivables rows={receivables} today={home.data.today} />}
    </>
  )

  return (
    <Page
      title="ホーム"
      lead={`${year.year}年度の、確定した仕訳の集計`}
      actions={
        !readOnly && (
          <>
            <a
              className="btn"
              href={formatHash({ tab: 'invoices', newDocument: { docType: 'invoice' } })}
            >
              <Icon name="invoice" />
              請求書を作る
            </a>
            <a className="btn" href={formatHash({ tab: 'entry' })}>
              <Icon name="pen" />
              仕訳を入力
            </a>
          </>
        )
      }
    >
      {!settled(...queries) ? (
        <Loading />
      ) : (
        <div className="stack">
          {errors.length > 0 && <LoadErrors queries={errors} />}
          {home.data && !readOnly && (
            <Now home={home.data} link={link.data ?? null} backups={backups.data ?? undefined} />
          )}
          {started && home.data && <Kpis home={home.data} trend={trend.data ?? null} />}
          {started || side ? (
            <div className="report-with-side">
              <div className="stack">
                {started ? (
                  <>
                    {trend.data && <SalesChart trend={trend.data} />}
                    {forecast.data && (
                      <TaxForecastPanel forecast={forecast.data} year={year.year} />
                    )}
                  </>
                ) : (
                  <Panel title={`${year.year}年の売上と経費`}>
                    <Empty
                      icon="pl"
                      title={`${year.year}年の仕訳を確定すると、ここに売上と経費・税金の見込みが出ます`}
                    />
                  </Panel>
                )}
              </div>
              <div className="stack on-paper">{side}</div>
            </div>
          ) : (
            <Empty
              icon="pl"
              title="仕訳を確定すると、ここに売上と経費・口座の残高・税金の見込みが出ます"
            />
          )}
        </div>
      )}
    </Page>
  )
}

function LoadErrors({ queries }: { queries: readonly Query<unknown>[] }) {
  return (
    <Callout
      kind="error"
      actions={
        <button className="btn btn-sm" onClick={() => queries.forEach((q) => q.reload())}>
          読み直す
        </button>
      }
    >
      読み込めなかったものがあります: {[...new Set(queries.map((q) => q.error))].join('／')}
    </Callout>
  )
}

/** はじめの設定（済むまで）と、やること。 */
function Now({
  home,
  link,
  backups,
}: {
  home: HomeSummary
  link: McpLinkStatus | null
  backups: BookBackups | undefined
}) {
  const { book, year, years } = useWorkspace()
  const [hidden, setHidden] = useStored<readonly string[]>(`kanean.home.hidden.${book.id}`, [])
  const setup = setupItems(home, link, years[0].year, inDesktop ? backups : undefined).filter(
    (s) => !s.skip || !hidden.includes(s.key),
  )
  const { due } = useDueInvoices()
  const todo = todoItems(home, due, year.year, backups)
  const settingUp = setup.some((s) => !s.done)
  const skip = async ({ key, title }: SetupItem) => {
    // 開始残高が要るかどうかは、決算や残高の確認にも関わるので、帳簿に覚えておく。
    const mark = (done: boolean) =>
      attempt(() => api.setClosingCheck('noOpening', done, years[0].year))
    if (key !== 'opening') setHidden([...hidden, key])
    else if (!(await mark(true))) return
    toast(`「${title}」を出さないようにしました`, {
      label: '元に戻す',
      onSelect: () => (key === 'opening' ? void mark(false) : setHidden(hidden)),
    })
  }
  return (
    <>
      {settingUp && <Setup items={setup} onSkip={(item) => void skip(item)} />}
      {(todo.length > 0 || !settingUp) && <Todo items={todo} lastCopy={backups?.lastAt ?? null} />}
    </>
  )
}

function Setup({
  items,
  onSkip,
}: {
  items: readonly SetupItem[]
  onSkip: (item: SetupItem) => void
}) {
  return (
    <Panel title="はじめの設定" note={`残り${items.filter((s) => !s.done).length}つ`} flush>
      <ul className="todo">
        {items.map((s) => (
          <li key={s.key} className={s.done ? 'done' : undefined}>
            <Icon name={s.done ? 'ok' : 'circle'} />
            <span className="grow">
              <b>{s.title}</b>
              {!s.done && <span className="muted">{s.detail}</span>}
            </span>
            {!s.done && s.skip && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`${s.skip}: ${s.title}`}
                onClick={() => onSkip(s)}
              >
                {s.skip}
              </button>
            )}
            {!s.done && (
              <a className="btn btn-sm" href={formatHash(s.route)}>
                {s.action}
              </a>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/** lastCopy は、帳簿の控えを最後に取った日時。 */
function Todo({ items, lastCopy }: { items: readonly TodoItem[]; lastCopy: string | null }) {
  const startNextYear = useStartNextYear()
  const [, setRawView] = useKept('raw', RAW_VIEW)
  const copied = lastCopy && (
    <a className="muted small" href={formatHash({ tab: 'settings', settingsSection: 'data' })}>
      帳簿の控え {dateTime(lastCopy)}
    </a>
  )
  if (items.length === 0) {
    return (
      <Panel title="やること" actions={copied} flush>
        <p className="todo-none">
          <Icon name="ok" />
          いま片づけることはありません
        </p>
      </Panel>
    )
  }
  return (
    <Panel title="やること" actions={copied} flush>
      <ul className="todo">
        {items.map((t) => (
          <li key={t.key} className={t.urgent ? 'urgent' : undefined}>
            <Icon name={t.icon} />
            <span className="grow">
              <b>{t.title}</b>
              {t.detail && <span className="muted">{t.detail}</span>}
            </span>
            {t.route ? (
              <a
                className="cover btn-link"
                href={formatHash(t.route)}
                onClick={
                  t.route.tab === 'raw'
                    ? () => setRawView({ ...RAW_VIEW, state: 'pending' })
                    : undefined
                }
              >
                {t.action}
                <Icon name="right" size={12} />
              </a>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void startNextYear()}
              >
                {t.action}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/** 主な数字。売上・経費・所得は損益計算書と同じ額。 */
function Kpis({ home, trend }: { home: HomeSummary; trend: MonthlyTrend | null }) {
  const { comparedWith, sales, costOfSales, expenses, income } = home.result
  const cost = {
    current: costOfSales.current + expenses.current,
    prior: costOfSales.prior + expenses.prior,
  }
  const cash = home.accounts.filter((a) => a.kind === 'cash')
  const cashIds = new Set(cash.map((a) => a.accountId))
  const cashNow = cash.reduce((s, a) => s + a.balance, 0)
  const cashStart =
    trend?.rows.filter((r) => cashIds.has(r.accountId)).reduce((s, r) => s + r.opening, 0) ?? 0
  const before = (v: { current: number; prior: number }) =>
    comparedWith && <Prior label={comparedWith === 'same_day' ? '前年同期' : '前年'} {...v} />
  return (
    <div className="kpis">
      <Kpi label="売上" value={sales.current} href={formatHash({ tab: 'pl' })}>
        {before(sales)}
      </Kpi>
      <Kpi
        label={costOfSales.current > 0 ? '売上原価と経費' : '経費'}
        value={cost.current}
        href={formatHash({ tab: 'pl' })}
      >
        {before(cost)}
      </Kpi>
      <Kpi label="所得" value={income.current} href={formatHash({ tab: 'pl' })}>
        {before(income)}
      </Kpi>
      <Kpi label="現金・預金" value={cashNow} href={formatHash({ tab: 'bs' })}>
        年初より {cashNow > cashStart ? '+' : ''}
        {yen(cashNow - cashStart)}
      </Kpi>
    </div>
  )
}

function Prior({ label, current, prior }: { label: string; current: number; prior: number }) {
  // 小数1桁に丸めた率をもう一度丸めると1ポイントずれることがあるので、元の額から出す。
  const pct =
    compareCell(current, prior).deltaPct === null
      ? null
      : Math.round(((current - prior) / prior) * 100)
  return (
    <>
      {label} {yen(prior)}
      {pct !== null && <b>{pct > 0 ? `+${pct}` : pct < 0 ? `△${-pct}` : '±0'}%</b>}
    </>
  )
}

function SalesChart({ trend }: { trend: MonthlyTrend }) {
  return (
    <Panel
      title="月ごとの売上と経費"
      actions={
        <a className="btn-link small" href={formatHash({ tab: 'trend' })}>
          推移表を見る
        </a>
      }
    >
      <MonthlyChart
        title="月ごとの売上・経費・所得"
        labels={trend.months.map((m) => `${Number(m.slice(5))}月`)}
        series={overviewSeries(trendPlLines(trend))}
        height={210}
      />
      <HouseholdNote trend={trend} />
    </Panel>
  )
}

function Accounts({ accounts }: { accounts: readonly HomeAccount[] }) {
  const cash = accounts.filter((a) => a.kind === 'cash')
  const cards = accounts.filter((a) => a.kind === 'card')
  if (accounts.length === 0) return null
  return (
    <Panel title="口座の残高" flush>
      <AccountRows rows={cash} total="現金・預金の合計" />
      {cards.length > 0 && <AccountRows rows={cards} head="カードの未払い" />}
    </Panel>
  )
}

function AccountRows({
  rows,
  head,
  total,
}: {
  rows: readonly HomeAccount[]
  head?: string
  total?: string
}) {
  return (
    <ul className="amounts">
      {head && <li className="head">{head}</li>}
      {rows.map((a) => (
        <li key={`${a.accountId}/${a.subAccountId}`}>
          <a className="cover plain ellipsis grow" href={formatHash(ledgerRoute('home', a))}>
            {a.name}
          </a>
          <Money v={a.balance} zero="0" />
        </li>
      ))}
      {total && rows.length > 1 && (
        <li className="total">
          <span className="grow">{total}</span>
          <Money v={rows.reduce((s, a) => s + a.balance, 0)} zero="0" />
        </li>
      )}
    </ul>
  )
}

const SHOWN = 5

function Receivables({ rows, today }: { rows: readonly HomeReceivable[]; today: string }) {
  const rest = rows.slice(SHOWN)
  return (
    <Panel
      title="入金の予定"
      actions={
        <a className="btn-link small" href={formatHash({ tab: 'invoices' })}>
          請求書を見る
        </a>
      }
      flush
    >
      <ul className="amounts">
        {rows.slice(0, SHOWN).map((r) => (
          <li key={r.documentId}>
            <span
              className={r.dueDate !== null && r.dueDate < today ? 'due error-text' : 'due muted'}
            >
              {r.dueDate ? monthDay(r.dueDate) : '—'}
            </span>
            <a
              className="plain cover ellipsis grow"
              href={formatHash({ tab: 'invoices', documentId: r.documentId })}
              title={r.counterpartyName ?? undefined}
            >
              {r.counterpartyName ?? r.docNo ?? '請求書'}
            </a>
            <Money v={r.amount} />
          </li>
        ))}
        {rest.length > 0 && (
          <li className="muted">
            <span className="grow">ほか{rest.length}件</span>
            <Money v={rest.reduce((s, r) => s + r.amount, 0)} />
          </li>
        )}
        <li className="total">
          <span className="grow">合計</span>
          <Money v={rows.reduce((s, r) => s + r.amount, 0)} />
        </li>
      </ul>
    </Panel>
  )
}
