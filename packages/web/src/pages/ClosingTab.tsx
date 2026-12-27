import { useState, type ReactNode } from 'react'
import { api, type BlueReturnSummary, type ClosingStatus, type StockItem } from '../api.js'
import {
  closingSteps,
  handoverSteps,
  isPending,
  prepaidNote,
  unbookedEntries,
  type ClosingStep,
  type StepKey,
  type StepState,
} from '../lib/closing.js'
import { deadlineText, todayIso } from '../lib/date.js'
import { yen } from '../lib/format.js'
import { settled, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { useReopenYear } from '../nav/reopenYear.js'
import { formatHash, ledgerRoute, navigate } from '../nav/route.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { Icon, type IconName } from '../ui/Icon.js'
import { MoneyInput } from '../ui/inputs.js'
import { Kpi } from '../ui/Kpi.js'
import { Callout, Loaded, Loading, Panel } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { ask, attempt, Dialog } from '../ui/overlay.js'

/** 決算の手順。帳簿を見て、済んだこと・残っていること・入れ直しが要ることを並べ、その場で決算の仕訳を入れる。 */
export function ClosingTab() {
  const { year } = useWorkspace()
  const status = useQuery('closingStatus', null, api.closingStatus)
  const results = useResults()
  return (
    <ScreenPage
      lead={
        year.filedElsewhere
          ? `${year.year}年分は、前の会計ソフトで申告ずみです`
          : `${year.year}年1月1日〜12月31日の決算`
      }
    >
      {!settled(status, ...results.queries) ? (
        <Loading />
      ) : (
        <Loaded query={status}>
          {(s) =>
            year.filedElsewhere ? (
              <Handover status={s} blue={results.blue} />
            ) : (
              <div className="stack">
                <Results {...results} status={s} />
                <Steps status={s} white={results.blue?.filingType === 'white'} />
              </div>
            )
          }
        </Loaded>
      )}
    </ScreenPage>
  )
}

function useResults() {
  const blue = useQuery('blueDeduction', null, api.blueDeduction)
  const consumption = useQuery('consumptionTaxReturn', null, api.consumptionTaxReturn)
  const income = useQuery('incomeTaxReturn', null, api.incomeTaxReturn)
  return {
    queries: [blue, consumption, income],
    blue: blue.data,
    consumption: consumption.data,
    income: income.data,
  }
}

const deductedNote = (name: string, amount: number): string =>
  amount > 0 ? `${name} ${yen(amount)}を引いた後` : `${name}なし`

/** いまの帳簿で計算した結果。決算の仕訳を入れるたびに動く。 */
function Results({
  blue,
  consumption,
  income,
  status,
}: ReturnType<typeof useResults> & { status: ClosingStatus }) {
  const calc = consumption?.calc
  const missing = unbookedEntries(status)
  return (
    <>
      <div className="kpis three">
        {blue && (
          <Kpi label="所得金額" value={blue.income} href={formatHash({ tab: 'statement' })}>
            {blue.filingType === 'white'
              ? deductedNote('事業専従者控除', blue.familyDeduction)
              : deductedNote('青色申告特別控除', blue.deduction)}
          </Kpi>
        )}
        {income && (
          <Kpi
            label={income.refund > 0 ? '戻ってくる所得税' : '納める所得税'}
            value={income.refund > 0 ? income.refund : income.payable}
            href={formatHash({ tab: 'incometax' })}
          >
            {prepaidNote(income) ?? '復興特別所得税を含む'}
          </Kpi>
        )}
        {calc && (
          <Kpi
            label={calc.payable < 0 ? '戻ってくる消費税' : '納める消費税'}
            value={Math.abs(calc.payable)}
            href={formatHash({ tab: 'tax' })}
          >
            {calc.method === 'simplified'
              ? '簡易課税'
              : calc.method === 'special20'
                ? '2割特例'
                : '3割特例'}
          </Kpi>
        )}
      </div>
      {missing && <p className="muted small">{missing}を入れる前の額です。</p>}
    </>
  )
}

const STATE_ICON: Record<StepState, IconName> = {
  done: 'ok',
  todo: 'circle',
  warn: 'warn',
  off: 'none',
  option: 'info',
  skipped: 'circle',
}

function Steps({ status, white }: { status: ClosingStatus; white: boolean }) {
  const { readOnly } = useWorkspace()
  const { books, entries } = closingSteps(status, readOnly)
  // 次にやる1つだけを目立たせる。
  const next = [...books, ...entries].find(isPending)
  const [counting, setCounting] = useState(false)
  // 計算して入れる仕訳のうち、入っていないか古いもの。1つなら行のボタンで足りる。
  const outdated = [
    status.stock.outdated ? () => api.postStock(countedStock(status.stock)) : null,
    // ほかに償却の仕訳があるときは、固定資産の画面でどうするかを選んでもらう。
    status.depreciation.upToDate || status.depreciation.outside.others.length > 0
      ? null
      : () => api.postDepreciation(),
    status.proration.upToDate ? null : api.postProration,
    status.allowance && !status.allowance.upToDate
      ? () => api.postAllowance(status.allowance!.provided !== null && status.allowance!.limit > 0)
      : null,
    status.consumptionTax &&
    status.consumptionTax.bookedAmount !== null &&
    !status.consumptionTax.upToDate
      ? () => api.accrueConsumptionTax(true)
      : null,
  ].filter((post) => post !== null)
  const postAll = () =>
    attempt(async () => {
      // 償却・按分のあとの帳簿から次を計算するので、順に入れる。
      for (const post of outdated) await post()
    }, '決算の仕訳を入れました')

  const actions = (step: ClosingStep): ReactNode =>
    stepActions(step, status, step === next, () => setCounting(true))
  const left = [...books, ...entries].filter(isPending).length
  return (
    <>
      <StepPanel title="1. 帳簿をそろえる" steps={books} actions={readOnly ? undefined : actions}>
        {{ openItems: <OpenItems status={status} /> }}
      </StepPanel>
      <StepPanel
        title="2. 決算の仕訳を入れる"
        note="12月31日の日付で入ります"
        steps={entries}
        actions={readOnly ? undefined : actions}
        button={
          !readOnly &&
          outdated.length > 1 && (
            <button type="button" className="btn btn-sm" onClick={postAll}>
              まとめて入れる
            </button>
          )
        }
      />
      <Finish status={status} left={left} white={white} />
      {counting && <StockDialog items={status.stock.items} onClose={() => setCounting(false)} />}
    </>
  )
}

function StepPanel({
  title,
  note,
  steps,
  actions,
  button,
  children,
}: {
  title: string
  note?: string
  steps: readonly ClosingStep[]
  actions?: (step: ClosingStep) => ReactNode
  button?: ReactNode
  /** 説明の下に足すもの。 */
  children?: Partial<Record<StepKey, ReactNode>>
}) {
  return (
    <Panel title={title} note={note} actions={button} flush>
      <ul className="steps">
        {steps.map((step) => (
          <StepRow
            key={`${step.key} ${step.title}`}
            state={step.state}
            title={step.title}
            detail={step.detail}
            actions={actions?.(step)}
          >
            {children?.[step.key]}
          </StepRow>
        ))}
      </ul>
    </Panel>
  )
}

function StepRow({
  state,
  title,
  detail,
  actions,
  children,
}: Omit<ClosingStep, 'key'> & { actions?: ReactNode; children?: ReactNode }) {
  return (
    <li className={state}>
      <Icon name={STATE_ICON[state]} size={18} />
      <div className="grow">
        <b>{title}</b>
        <p>{detail}</p>
        {children}
      </div>
      {actions && (
        <div className="row" role="group" aria-label={title}>
          {actions}
        </div>
      )}
    </li>
  )
}

/** 行の右に出す操作。main を付けた操作は、次にやる行（next）のときだけ主ボタンにする。 */
function stepActions(
  { key, state, ledger, documentId }: ClosingStep,
  status: ClosingStatus,
  next: boolean,
  count: () => void,
): ReactNode {
  const { year } = status.filing
  const button = (main: boolean): string => (main && next ? 'btn btn-sm btn-primary' : 'btn btn-sm')
  const go = (href: string, label: string, main = false) => (
    <a className={button(main)} href={href}>
      {label}
    </a>
  )
  const run = (label: string, work: () => Promise<unknown>, done?: string, main = true) => (
    <button type="button" className={button(main)} onClick={() => void attempt(work, done)}>
      {label}
    </button>
  )
  const undo = (label: string, work: () => Promise<unknown>) => (
    <button type="button" className="btn-link quiet muted small" onClick={() => void attempt(work)}>
      {label}
    </button>
  )
  const handlers: Partial<Record<StepKey, () => ReactNode>> = {
    entries: () => {
      const { confirmed, drafts, unbookedRows } = status.entries
      if (state !== 'todo') return null
      if (drafts > 0) return go(formatHash({ tab: 'services' }), '確認する', true)
      if (unbookedRows > 0) return go(formatHash({ tab: 'raw' }), '明細を見る', true)
      return confirmed === 0 && go(formatHash({ tab: 'services' }), '明細を取り込む', true)
    },
    suspense: () => ledger && go(formatHash(ledgerRoute('closing', ledger)), '元帳を見る', true),
    balances: () =>
      state === 'warn'
        ? go(formatHash({ tab: 'reconcile' }), '差を調べる', true)
        : state === 'todo'
          ? go(formatHash({ tab: 'services' }), '明細を取り込む', true)
          : state === 'off'
            ? go(formatHash({ tab: 'bs' }), '貸借対照表を見る')
            : go(formatHash({ tab: 'reconcile' }), '見る'),
    oddBalance: () => ledger && go(formatHash(ledgerRoute('closing', ledger)), '元帳を見る', true),
    invoiceGap: () =>
      go(
        formatHash({ tab: 'invoices', documentId: documentId ?? undefined }),
        '請求書を見る',
        true,
      ),
    openItems: () =>
      state === 'done' ? (
        undo('印を外す', () => api.setClosingCheck('openItems', false))
      ) : (
        <>
          {go(formatHash({ tab: 'entry' }), '仕訳を入力')}
          {run('確かめた', () => api.setClosingCheck('openItems', true))}
        </>
      ),
    stock: () =>
      status.stock.outdated
        ? run(
            '入れ直す',
            () => api.postStock(countedStock(status.stock)),
            '棚卸の仕訳を入れ直しました',
          )
        : !status.stock.manual && (
            <button type="button" className={button(state === 'todo')} onClick={count}>
              {state === 'done' ? '入れ直す' : '在庫の額を入れる'}
            </button>
          ),
    ownUse: () =>
      status.stock.ownUse === 0 &&
      (state === 'done' ? (
        undo('印を外す', () => api.setClosingCheck('ownUse', false))
      ) : (
        <>
          {run('ない', () => api.setClosingCheck('ownUse', true), undefined, false)}
          {go(formatHash({ tab: 'entry' }), '仕訳を入力', true)}
        </>
      )),
    opening: () =>
      state === 'off' ? (
        status.checks.includes('noOpening') &&
        undo('印を外す', () => api.setClosingCheck('noOpening', false))
      ) : (
        <>
          {state === 'todo' &&
            run(
              `${year}年に始めた`,
              () => api.setClosingCheck('noOpening', true),
              undefined,
              false,
            )}
          {go(
            formatHash({ tab: 'settings', settingsSection: 'opening' }),
            state === 'done' ? '見る' : '開始残高を入れる',
            true,
          )}
        </>
      ),
    compared: () => (
      <>
        {state === 'done' && undo('印を外す', () => api.setClosingCheck('compared', false))}
        {go(formatHash({ tab: 'trial' }), '試算表を見る')}
        {state !== 'done' && run('同じだった', () => api.setClosingCheck('compared', true))}
      </>
    ),
    assets: () => state !== 'off' && go(formatHash({ tab: 'assets' }), '固定資産を見る', true),
    depreciation: () => {
      const { upToDate, bookedAmount, outside } = status.depreciation
      const undecided = outside.others.length > 0
      return (
        <>
          {go(
            formatHash({ tab: 'assets' }),
            state === 'off' ? '固定資産を追加' : '固定資産を見る',
            undecided,
          )}
          {!upToDate &&
            !undecided &&
            run(
              bookedAmount === null ? '仕訳を入れる' : '入れ直す',
              () => api.postDepreciation(),
              '減価償却の仕訳を入れました',
            )}
        </>
      )
    },
    proration: () => {
      if (status.proration.count === 0 && status.proration.upToDate) {
        return state === 'done' ? (
          undo('印を外す', () => api.setClosingCheck('proration', false))
        ) : (
          <>
            {run('ない', () => api.setClosingCheck('proration', true), undefined, false)}
            {go(formatHash({ tab: 'proration' }), '割合を決める', true)}
          </>
        )
      }
      return (
        <>
          {go(formatHash({ tab: 'proration' }), '割合を見る')}
          {!status.proration.upToDate &&
            run(
              state === 'todo' ? '仕訳を入れる' : '入れ直す',
              api.postProration,
              '家事按分の仕訳を入れました',
            )}
        </>
      )
    },
    allowance: () => {
      const { limit, carried, provided, manual } = status.allowance!
      const provide = (label: string, main: boolean) =>
        run(label, () => api.postAllowance(true), `貸倒引当金を${year}年の経費に入れました`, main)
      if (manual) return null
      if (state === 'warn')
        return limit > 0
          ? provide('入れ直す', true)
          : run('入れ直す', () => api.postAllowance(false), '貸倒引当金の仕訳を入れ直しました')
      return (
        <>
          {provided !== null && undo('取り消す', () => api.postAllowance(false))}
          {state === 'todo' &&
            run(
              '戻すだけ',
              () => api.postAllowance(false),
              `${year - 1}年の${yen(carried)}を収入に戻しました`,
              limit === 0,
            )}
          {provided === null &&
            limit > 0 &&
            provide(
              state === 'todo' ? `${year}年の分も入れる` : `${year}年の経費にする`,
              state === 'todo',
            )}
        </>
      )
    },
    consumptionTax: () => (
      <>
        {state !== 'option' && undo('取り消す', () => api.accrueConsumptionTax(false))}
        {state !== 'done' &&
          (state === 'option' || status.consumptionTax!.amount > 0) &&
          run(
            state === 'option' ? `${year}年の経費にする` : '入れ直す',
            () => api.accrueConsumptionTax(true),
            '消費税を未払に計上しました',
          )}
      </>
    ),
  }
  return handlers[key]?.()
}

/** 期末に残っている売掛金・未払金などと、12月に見当たらない毎月の支払い。押すと元帳で確かめられる。 */
function OpenItems({ status: { openItems, missingPayments } }: { status: ClosingStatus }) {
  const link = (accountId: number, text: string) => (
    <a key={text} href={formatHash({ tab: 'closing', ledgerAccountId: accountId })}>
      {text}
    </a>
  )
  return (
    <>
      {openItems.length > 0 && (
        <p className="step-figures">
          いま残っている額:{openItems.map((i) => link(i.accountId, `${i.name} ${yen(i.balance)}`))}
        </p>
      )}
      {missingPayments.length > 0 && (
        <p className="step-figures">
          毎月あるのに、12月に無い支払い:
          {missingPayments.map((m) => link(m.accountId, `${m.name} ${yen(m.amount)}`))}
        </p>
      )}
    </>
  )
}

/** 入れてある期末の在庫。期首だけを直して、そのまま入れ直すときに使う。 */
const countedStock = ({ items }: ClosingStatus['stock']) =>
  items.map((i) => ({ accountId: i.accountId, amount: i.closing ?? 0 }))

/** 期末の在庫を入れる。使っていない科目（製品・材料など）は、開くまで隠す。 */
function StockDialog({ items, onClose }: { items: readonly StockItem[]; onClose: () => void }) {
  const [amounts, setAmounts] = useState<Record<number, number | null>>(() =>
    Object.fromEntries(items.map((i) => [i.accountId, i.closing])),
  )
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const shown = items.filter((i, at) => all || at === 0 || i.opening > 0 || (i.closing ?? 0) > 0)
  const save = async () => {
    setBusy(true)
    const ok = await attempt(
      () =>
        api.postStock(
          items.map((i) => ({ accountId: i.accountId, amount: amounts[i.accountId] ?? 0 })),
        ),
      '棚卸の仕訳を入れました',
    )
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <Dialog
      title="期末の在庫"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="stock" className="btn btn-primary" disabled={busy}>
            仕訳を入れる
          </button>
        </>
      }
    >
      <form
        id="stock"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <p className="sub">
          12月31日に残っていた数を数えて、仕入れた値段（税込）の合計を入れます。残っていなければ0のままにします。
        </p>
        <table className="plain-table stock">
          <thead>
            <tr>
              <th />
              <th className="num">期首</th>
              <th className="num">期末</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i, at) => (
              <tr key={i.accountId}>
                <th>{i.name}</th>
                <td className="num">
                  <Money v={i.opening} zero="0" />
                </td>
                <td className="num">
                  <MoneyInput
                    aria-label={`${i.name}の期末の額`}
                    data-autofocus={at === 0 || undefined}
                    placeholder="0"
                    value={amounts[i.accountId] ?? null}
                    onChange={(v) => setAmounts({ ...amounts, [i.accountId]: v })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length < items.length && (
          <button
            type="button"
            className="btn-link small"
            style={{ alignSelf: 'start' }}
            onClick={() => setAll(true)}
          >
            製品・材料・仕掛品を分けて入れる
          </button>
        )}
      </form>
    </Dialog>
  )
}

const dueText = (iso: string): string => {
  const date = deadlineText(iso)
  return iso < todayIso()
    ? `期限の${date}を過ぎています。提出が済んでいれば、確定申告の画面で記録を残せます`
    : `${date}まで`
}

/** 前の会計ソフトで申告した年度。決算はやり直さず、移した数字が合っているかだけを確かめて締める。 */
function Handover({
  status,
  blue,
}: {
  status: ClosingStatus
  blue: BlueReturnSummary | null | undefined
}) {
  const { year, readOnly, reloadYears } = useWorkspace()
  const steps = handoverSteps(status, readOnly)
  const next = steps.find(isPending)
  const closing: ClosingStep = {
    key: 'close',
    state: readOnly ? 'done' : 'todo',
    title: `${year.year}年度を締める`,
    detail: readOnly
      ? `締めてあります。${year.year}年度の仕訳は変更できません`
      : `${year.year}年度の仕訳を変更できないようにして、${year.year + 1}年度の開始残高を確定します`,
  }
  const fileHere = () =>
    attempt(async () => {
      await api.setClosingCheck('elsewhere', false)
      await reloadYears()
    })
  return (
    <div className="stack">
      <StepPanel
        title="前の会計ソフトからの引き継ぎ"
        steps={[...steps, closing]}
        actions={(step) => {
          if (step.key === 'close')
            return (
              <CloseYear
                left={steps.filter(isPending).length}
                filed
                drafts={status.entries.drafts}
                main={next === undefined}
              />
            )
          return !readOnly && stepActions(step, status, step === next, () => {})
        }}
      >
        {{
          compared: blue && (
            <p className="step-figures">
              この帳簿の数字:
              <a href={formatHash({ tab: 'pl' })}>
                {blue.filingType === 'white' ? '専従者控除' : '特別控除'}の前の所得{' '}
                {yen(blue.incomeBeforeDeduction)}
              </a>
              <a href={formatHash({ tab: 'bs' })}>貸借対照表</a>
            </p>
          ),
        }}
      </StepPanel>
      {!readOnly && (
        <p className="muted small">
          まだ申告していないときは、
          <button type="button" className="btn-link" onClick={() => void fileHere()}>
            この帳簿で申告する
          </button>
          に切り替えます。
        </p>
      )}
    </div>
  )
}

/** 申告書を確かめて出し、年度を締める。 */
function Finish({ status, left, white }: { status: ClosingStatus; left: number; white: boolean }) {
  const { year, years, readOnly, reloadYears } = useWorkspace()
  const { incomeTax, consumption } = status.filing
  const filings = [
    {
      key: 'incomeTaxFiling' as const,
      title: '所得税の申告書を確かめる',
      tab: 'incometax' as const,
      state: incomeTax,
    },
    {
      key: 'consumptionFiling' as const,
      title: '消費税の申告書を確かめる',
      tab: 'tax' as const,
      state: consumption,
    },
  ].flatMap((f) => (f.state ? [{ ...f, ...f.state }] : []))
  const see = (tab: 'statement' | 'tax' | 'incometax' | 'filing', label = '見る') => (
    <a className="btn btn-sm" href={formatHash({ tab })}>
      {label}
    </a>
  )
  const filed = filings.every((f) => f.filed)
  // 乗り換えた人の、いちばん古い年度。申告は前の会計ソフトで済ませているかもしれない。
  const maybeElsewhere =
    !readOnly &&
    filings.every((f) => !f.filed) &&
    todayIso() > year.endDate &&
    years.every((y) => y.year >= year.year || y.filedElsewhere)
  const markElsewhere = () =>
    attempt(async () => {
      await api.setClosingCheck('elsewhere', true)
      await reloadYears()
    })
  /** これからやること。締めた年度では、もう急がせない。 */
  const ahead: StepState = readOnly ? 'off' : 'todo'
  return (
    <Panel title="3. 申告して、年度を締める" flush>
      <ul className="steps">
        <StepRow
          state={status.balanced ? (left > 0 ? ahead : 'done') : 'warn'}
          title={white ? '収支内訳書に書く金額を確かめる' : '青色申告決算書を確かめる'}
          detail={
            status.balanced
              ? left > 0
                ? `上の残り${left}つが済むと、金額が固まります`
                : '貸借対照表の左右の合計は一致しています'
              : '貸借対照表の左右の合計が一致していません。開始残高を確かめてください'
          }
          actions={see('statement')}
        />
        {filings.map((f) => (
          <StepRow
            key={f.key}
            state={f.difference ? 'warn' : f.filed ? 'done' : ahead}
            title={f.title}
            detail={
              f.difference
                ? `提出したときは${yen(f.difference.filed)}、いまの帳簿では${yen(f.difference.now)}です`
                : f.filed
                  ? '提出の記録があります'
                  : dueText(f.due)
            }
            actions={see(f.tab)}
          />
        ))}
        <StepRow
          state={filed ? 'done' : ahead}
          title="提出する"
          detail={
            filed
              ? '提出の記録があります'
              : readOnly
                ? '提出の記録がありません。出していれば、日付と受付番号を残せます'
                : '確定申告書等作成コーナーへの入力を順に案内し、提出した日と受付番号を残します'
          }
          actions={
            <>
              {maybeElsewhere && (
                <button
                  type="button"
                  className="btn-link quiet muted small"
                  onClick={() => void markElsewhere()}
                >
                  前の会計ソフトで申告した
                </button>
              )}
              {see('filing', '確定申告へ')}
            </>
          }
        />
        <StepRow
          state={readOnly ? 'done' : 'todo'}
          title={`${year.year}年度を締める`}
          detail={
            readOnly
              ? `締めてあります。${year.year}年度の仕訳は変更できません`
              : `${year.year}年度の仕訳を変更できないようにして、${year.year + 1}年度の開始残高を確定します。提出したあとに行います`
          }
          actions={<CloseYear left={left} filed={filed} drafts={status.entries.drafts} />}
        />
      </ul>
    </Panel>
  )
}

function CloseYear({
  left,
  filed,
  drafts,
  main = false,
}: {
  left: number
  filed: boolean
  drafts: number
  main?: boolean
}) {
  const { year, readOnly, reloadYears } = useWorkspace()
  const reopen = useReopenYear()
  const close = async () => {
    const [precheck, transfer] = await Promise.all([
      api.rolloverPrecheck(),
      api.capitalTransferPreview(),
    ])
    const { pending, ignored } = precheck.unprocessedRaw
    const warnings = [
      todayIso() <= year.endDate &&
        `${year.year}年はまだ終わっていません。12月31日までの残りの取引を入れられなくなります`,
      left > 0 && `${year.filedElsewhere ? '引き継ぎ' : '決算'}の手順が${left}つ残っています`,
      !filed && '提出の記録がまだありません',
      drafts > 0 && `確認待ちの仕訳が${drafts}件残っています。確定も変更もできなくなります`,
    ].filter((w) => w !== false)
    const { ok } = await ask({
      title: `${year.year}年度を締めますか？`,
      body: (
        <div className="stack">
          {warnings.length > 0 && (
            <Callout kind="warn">
              {warnings.length === 1 ? (
                `${warnings[0]}。`
              ) : (
                <ul className="bullets">
                  {warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </Callout>
          )}
          {pending + ignored > 0 && (
            <p>
              仕訳にしていない取込明細が{pending + ignored}件あります（未処理 {pending}件・除外{' '}
              {ignored}件）。締めると、仕訳にできなくなります。
            </p>
          )}
          <table className="plain-table">
            <tbody>
              {[
                { label: 'いまの元入金', amount: transfer.priorMotoire },
                {
                  label: `${year.year}年の所得（特別控除の前）`,
                  amount: transfer.incomeBeforeDeduction,
                },
                { label: '事業主借', amount: transfer.ownerLoan },
                { label: '事業主貸', amount: transfer.ownerDraw, less: true },
              ].map(({ label, amount, less }) => (
                <tr key={label}>
                  <th>{label}</th>
                  <td className="num">
                    <Money v={amount} less={less} zero="0" />
                  </td>
                </tr>
              ))}
              <tr>
                <th className="strong">{year.year + 1}年度の元入金</th>
                <td className="num strong">
                  <Money v={transfer.nextMotoire} zero="0" />
                </td>
              </tr>
            </tbody>
          </table>
          <p className="muted small">あとから直すことがあれば、締めを取り消せます。</p>
        </div>
      ),
      okLabel: warnings.length > 0 ? 'このまま締める' : '締める',
      careful: warnings.length > 0,
    })
    if (!ok) return
    if (await attempt(api.executeRollover, `${year.year}年度を締めました`)) {
      await reloadYears()
      navigate({ tab: 'closing', year: year.year })
    }
  }
  if (readOnly) {
    return (
      reopen && (
        <button type="button" className="btn btn-sm" onClick={() => void reopen()}>
          締めを取り消す
        </button>
      )
    )
  }
  return (
    <button
      type="button"
      className={main ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
      onClick={() => void attempt(close)}
    >
      締める
    </button>
  )
}
