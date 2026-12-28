import { useEffect, useRef, useState } from 'react'
import type { BalanceBreak } from '@kanean/shared'
import {
  api,
  ApiError,
  type AcquisitionJob,
  type CsvImportResult,
  type CsvLayout,
  type FiscalYearView,
  type LinkedService,
} from '../../api.js'
import { isRunning, type Acquisition } from '../../lib/acquisition.js'
import { monthDay, slashDate } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { notifyChanged, useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { navigate } from '../../nav/route.js'
import { YenCol } from '../../ui/cols.js'
import { FileDrop } from '../../ui/FileDrop.js'
import { Icon } from '../../ui/Icon.js'
import { Callout } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, Dialog } from '../../ui/overlay.js'
import { openingFix } from '../opening.js'
import { CSV_ACCEPT, FixCsvDialog, ReadCsvDialog } from './CsvDialogs.js'
import { ImportRuns } from './ImportRuns.js'

/** 1つの口座・サービスの明細を取り込む。アプリが取りに行く方法と、ファイルを渡す方法の2つがある。 */
export function ImportDialog({
  service,
  file: given,
  acquisition,
  onClose,
}: {
  service: LinkedService
  file?: File
  acquisition: Acquisition
  onClose: () => void
}) {
  const target = acquisition.targetOf(service.serviceKey)
  const job = acquisition.jobOf(service.serviceKey)
  const [csv, setCsv] = useState<Csv | undefined>(given && { file: given })
  /** 下の「これまでの取り込み」から取り消した回。上に出ている結果が同じ回なら、結果を下げる。 */
  const [undone, setUndone] = useState<number | null>(null)
  /** 読み方を直している CSV。直したら、そのまま取り込む。 */
  const [fixing, setFixing] = useState<File | null>(null)
  if (fixing) {
    const resume = (layout?: CsvLayout) => {
      setCsv({ file: fixing, layout })
      setFixing(null)
    }
    // 自分で登録した読み方は直して覚え、組込の読み方は変えずに、この1回だけ別の読み方をする。
    return service.serviceKey.startsWith('format:') ? (
      <FixCsvDialog
        service={service}
        file={fixing}
        onSaved={() => resume()}
        onClose={() => setFixing(null)}
      />
    ) : (
      <ReadCsvDialog
        service={service}
        file={fixing}
        onRead={resume}
        onClose={() => setFixing(null)}
      />
    )
  }
  const review = () => {
    onClose()
    navigate({ tab: 'services', serviceSubId: service.subAccountId })
  }
  return (
    <Dialog
      title={`${service.name}の明細を取り込む`}
      onClose={onClose}
      foot={
        <button type="button" className="btn" onClick={onClose}>
          閉じる
        </button>
      }
    >
      <div className="stack import-dialog">
        {target && (
          <section className="stack">
            <h3>アプリが明細を取りに行く</h3>
            {job && isRunning(job) ? (
              <Progress job={job} onAbort={() => void acquisition.abort(job)} />
            ) : (
              <>
                {job && <Outcome job={job} onReview={review} />}
                {job?.counts && <OpeningNotice service={service} />}
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-autofocus
                    onClick={() => void acquisition.start(service.serviceKey)}
                  >
                    <Icon name="download" />
                    {job?.state === 'failed' ? 'もう一度取り込む' : '取り込む'}
                  </button>
                  <span className="sub small">
                    {target.fetchSince
                      ? `${slashDate(target.fetchSince)}以降の明細が対象です`
                      : '開いている会計年度の明細が対象です'}
                  </span>
                </div>
                <p className="muted small">
                  開いた窓でログインすると、続きはアプリが読み取ります。ID・パスワード・確認コードはアプリに保存されません。
                </p>
              </>
            )}
          </section>
        )}
        {service.csv && (
          <CsvImport
            service={service}
            csv={csv}
            alone={!target}
            undone={undone}
            onFix={setFixing}
            onReview={review}
          />
        )}
        {!target && !service.csv && (
          <Callout kind="info">
            {service.name}の明細は、デスクトップ版の Kanean
            から取り込みます。ブラウザで開いているときは取り込めません。
          </Callout>
        )}
        <ImportRuns service={service} onUndone={setUndone} />
      </div>
    </Dialog>
  )
}

function Progress({ job, onAbort }: { job: AcquisitionJob; onAbort: () => void }) {
  return (
    <Callout
      kind="info"
      actions={
        <button type="button" className="btn btn-sm" onClick={onAbort}>
          中断する
        </button>
      }
    >
      {job.state === 'awaiting_login' ? (
        <>
          <b>{job.waitingFor ?? 'ログインを待っています'}</b>
          <br />
          開いた窓で進めてください。終わると、続きはアプリが読み取ります。
        </>
      ) : (
        <b className="working">
          {job.state === 'starting' ? '取込を始めています…' : '明細を読み取っています…'}
        </b>
      )}
      <div className="small sub">
        対象{'　'}
        {slashDate(job.range.since)} 〜 {slashDate(job.range.until)}
      </div>
    </Callout>
  )
}

/** 終わった取込の結果。 */
function Outcome({ job, onReview }: { job: AcquisitionJob; onReview: () => void }) {
  if (job.state === 'aborted')
    return <Callout>{job.message ?? '中断しました。明細は取り込んでいません。'}</Callout>
  if (job.state === 'failed') {
    return (
      <Callout kind="error">
        {job.failedStep && `「${job.failedStep}」のところで止まりました。`}
        {job.message}
        <div className="small">
          明細は取り込んでいません。もう一度始めると、最初からやり直します。
        </div>
      </Callout>
    )
  }
  const c = job.counts
  if (!c) return null
  return (
    <Callout
      kind={c.failed > 0 || c.warnings.length > 0 ? 'warn' : 'ok'}
      actions={c.accepted > 0 && <ReviewButton onClick={onReview} />}
    >
      <b>{c.accepted > 0 ? `${c.accepted}件を取り込みました` : '新しい明細はありませんでした'}</b>
      <Breakdown
        parts={[
          [c.unresolved, '科目を選ぶ必要あり'],
          [c.duplicated, '取込済み'],
          [c.outOfPeriod, '会計年度の外'],
          [c.failed, '取得できず'],
        ]}
      />
      {c.failed > 0 && (
        <p className="small">もう一度取り込むと、取得できなかった分だけを取り直します。</p>
      )}
      {c.warnings.length > 0 && (
        <ul className="small">
          {c.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </Callout>
  )
}

const ReviewButton = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="btn btn-sm btn-primary" onClick={onClick}>
    確認する
  </button>
)

function Breakdown({ parts }: { parts: readonly (readonly [number, string])[] }) {
  const shown = parts.filter(([n]) => n > 0)
  return (
    shown.length > 0 && (
      <div className="small sub">{shown.map(([n, label]) => `${label} ${n}件`).join('　')}</div>
    )
  )
}

/** 取り込む CSV と、組込の読み取りの代わりに使う読み方。 */
interface Csv {
  file: File
  layout?: CsvLayout
}

function CsvImport({
  service,
  csv: given,
  alone,
  undone,
  onFix,
  onReview,
}: {
  service: LinkedService
  csv?: Csv
  alone: boolean
  undone: number | null
  onFix: (file: File) => void
  onReview: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ file: File; reason: string } | null>(null)
  /** 残高が取込済みの明細とつながらず、取り込んでよいかを尋ねている CSV。 */
  const [asking, setAsking] = useState<(Csv & { broken: BalanceBreak }) | null>(null)
  const [last, setResult] = useState<CsvImportResult | null>(null)
  const result = last?.import.batchId === undone ? null : last
  const started = useRef<Csv>(undefined)

  const take = async (csv: Csv, anyway = false) => {
    setBusy(true)
    setFailed(null)
    setAsking(null)
    setResult(null)
    try {
      setResult(await api.importCsv(service, csv.file, { layout: csv.layout, anyway }))
      notifyChanged()
    } catch (e) {
      if (e instanceof ApiError && e.broken) setAsking({ ...csv, broken: e.broken })
      else setFailed({ file: csv.file, reason: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }
  // カードに直接置かれたファイルは、開いたらすぐ取り込む（同じファイルを2度送らない）。
  useEffect(() => {
    if (!given || started.current === given) return
    started.current = given
    void take(given)
  })
  const undo = async (batchId: number) => {
    if (await attempt(() => api.undoImport(batchId), '取り込みを取り消しました')) setResult(null)
  }

  return (
    <section className="stack">
      {!alone && <h3>ファイルから取り込む</h3>}
      <FileDrop
        kinds="CSV ファイル"
        className="tall"
        icon="upload"
        accept={CSV_ACCEPT}
        multiple={false}
        label="CSV ファイルを選ぶか、ここに置く"
        busyLabel="取り込んでいます…"
        busy={busy}
        onFiles={([f]) => void take({ file: f })}
      />
      {!result && !failed && !asking && (
        <p className="muted small">
          {service.label ?? service.name}のサイトからダウンロードした明細の CSV
          を、そのまま渡せます。取り込んだ分は重複しません。
        </p>
      )}
      {failed && (
        <Callout
          kind="error"
          actions={
            <button type="button" className="btn btn-sm" onClick={() => onFix(failed.file)}>
              {service.serviceKey.startsWith('format:') ? '読み方を直す' : '列を選んで読む'}
            </button>
          }
        >
          <b className="break-anywhere">「{failed.file.name}」を読み取れませんでした</b>
          <br />
          {failed.reason}
        </Callout>
      )}
      {asking && (
        <Callout
          kind="warn"
          actions={
            <>
              <button type="button" className="btn btn-sm" onClick={() => setAsking(null)}>
                取り込まない
              </button>
              <button type="button" className="btn btn-sm" onClick={() => void take(asking, true)}>
                このまま取り込む
              </button>
            </>
          }
        >
          <b>残高が、取込済みの明細とつながりません</b>
          <br />
          {monthDay(asking.broken.date)} の残高は{yen(asking.broken.balance)}ですが、次の{' '}
          {monthDay(asking.broken.nextDate)} の取引の前は{yen(asking.broken.nextBalance)}
          です。別の口座の明細か、間の明細が抜けていないかを確かめてください。
        </Callout>
      )}
      {result && (
        <CsvOutcome
          result={result}
          onReview={onReview}
          onUndo={() => void undo(result.import.batchId)}
        />
      )}
      {result && <OpeningNotice service={service} />}
    </section>
  )
}

/** 取り込んだ明細からさかのぼった残高が、帳簿の開始残高と合わないとき。口座を足したすぐあとに気づけるように、ここでも言う。 */
function OpeningNotice({ service }: { service: LinkedService }) {
  const report = useQuery('reconciliation', null, api.reconciliation)
  const account = report.data?.accounts.find((a) => a.subAccountId === service.subAccountId)
  const fix = account && openingFix(account)
  return (
    fix && (
      <Callout
        kind="warn"
        actions={
          <button type="button" className="btn btn-sm" onClick={() => void fix.apply()}>
            {fix.action}
          </button>
        }
      >
        {fix.text}。
      </Callout>
    )
  )
}

/** 開いている年度に入らず、取り込まなかった明細の断り。 */
function outsideText(
  count: number,
  outside: readonly number[],
  years: readonly FiscalYearView[],
): string {
  const why = outside.map(
    (y) =>
      `${y}年度は${years.some((f) => f.year === y) ? '締めてあります' : y > years[years.length - 1].year ? 'まだ始めていません' : 'この帳簿にありません'}`,
  )
  return `${count}件は取り込んでいません（${why.join('。')}）`
}

function CsvOutcome({
  result: { import: r },
  onReview,
  onUndo,
}: {
  result: CsvImportResult
  onReview: () => void
  onUndo: () => void
}) {
  const { years } = useWorkspace()
  const nothing =
    r.inserted === 0 && (r.errorCount > 0 || (r.skippedOutOfPeriod > 0 && r.skippedDup === 0))
  return (
    <>
      <Callout
        kind={r.errorCount > 0 || nothing ? 'warn' : 'ok'}
        actions={
          r.inserted > 0 && (
            <>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onUndo}>
                取り消す
              </button>
              <ReviewButton onClick={onReview} />
            </>
          )
        }
      >
        <b>
          {r.inserted > 0
            ? `${r.inserted}件を取り込みました`
            : nothing
              ? '取り込める明細がありませんでした'
              : '新しい明細はありませんでした'}
        </b>
        <Breakdown
          parts={[
            [r.skippedDup, '取込済み'],
            [r.errorCount, '読み取れない行'],
          ]}
        />
        {r.skippedOutOfPeriod > 0 && (
          <div className="small sub">
            {outsideText(r.skippedOutOfPeriod, r.outsideYears, years)}
          </div>
        )}
      </Callout>
      {r.errorCount > 0 && (
        <details open>
          <summary>読み取れなかった行</summary>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th className="num">行</th>
                  <th style={{ width: '100%' }}>理由と元の内容</th>
                </tr>
              </thead>
              <tbody>
                {r.errors.map((e) => (
                  <tr key={`${e.rowNo} ${e.raw}`}>
                    <td className="num">{e.rowNo > 0 ? e.rowNo : ''}</td>
                    <td className="wrap">
                      {e.message}
                      <div className="muted small">{e.raw}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More shown={r.errors.length} total={r.errorCount} />
        </details>
      )}
      {r.skippedDup > 0 && (
        <details>
          <summary>取込済みとして飛ばした明細</summary>
          <p className="muted small">
            同じ日・同じ額・同じ摘要の取引が本当に2回あった場合は、仕訳入力で追加してください。
          </p>
          <div className="tbl-wrap">
            <table className="tbl fixed">
              <colgroup>
                <col style={{ width: 96 }} />
                <col />
                <YenCol least="110px" values={r.duplicates.map((d) => d.amount)} />
              </colgroup>
              <tbody>
                {r.duplicates.map((d, i) => (
                  <tr key={i}>
                    <td className="sub">{slashDate(d.txnDate)}</td>
                    <td title={d.description}>{d.description}</td>
                    <td className="num">
                      {d.direction === 'in' && '+'}
                      <Money v={d.amount} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More shown={r.duplicates.length} total={r.skippedDup} />
        </details>
      )}
    </>
  )
}

const More = ({ shown, total }: { shown: number; total: number }) =>
  total > shown && <p className="muted small">ほか {total - shown}件</p>
