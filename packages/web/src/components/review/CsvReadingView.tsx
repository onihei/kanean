import { useCallback, useEffect, useRef, useState } from 'react'
import {
  api,
  type ColumnRole,
  type CsvLayout,
  type CsvReading,
  type CsvReadingResult,
} from '../../api.js'
import { slashDate } from '../../lib/date.js'
import { YenCol } from '../../ui/cols.js'
import { Icon } from '../../ui/Icon.js'
import { Callout } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { columnsOf, ColumnTable } from '../ColumnTable.js'

/** はじめて見る CSV の読み方を確かめ、列の意味を選び直すところ。 */

type Kind = CsvReading['kind']
const WAYS = { bank: { out: '出金', in: '入金' }, card: { out: '利用', in: '返金' } } as const

/** 列の意味の選択肢。 */
const rolesFor = (kind: Kind): readonly { role: ColumnRole; label: string }[] => [
  { role: 'date', label: '取引日' },
  { role: 'text', label: '摘要' },
  { role: 'out', label: `${WAYS[kind].out}額` },
  { role: 'in', label: `${WAYS[kind].in}額` },
  { role: 'signed', label: '入出金（±）' },
  { role: 'amount', label: '金額' },
  { role: 'direction', label: '入出金の区分' },
  { role: 'balance', label: '残高' },
  { role: 'year', label: '取引日の年' },
  { role: 'month', label: '取引日の月' },
  { role: 'day', label: '取引日の日' },
]
/** 摘要と金額は、いくつかの列に分かれていることがある。ほかは1列だけなので、別の列で選んだら前の列から外す。 */
const REPEATABLE: readonly ColumnRole[] = ['text', 'out', 'in']

/** CSV を読んで、列の意味を推測する。選び直すたびに読み直す。 */
export function useCsvReading(file: File) {
  const [reading, setReading] = useState<CsvReading | null>(null)
  const [error, setError] = useState('')
  const turn = useRef(0)
  const read = useCallback(
    async (layout?: CsvLayout) => {
      const mine = ++turn.current
      try {
        const next = await api.readCsv(file, layout)
        // もとの表は、最初に読んだ行のまま動かさない。
        if (mine === turn.current)
          setReading((r) => ({ ...next, sample: r?.sample ?? next.sample }))
      } catch (e) {
        if (mine === turn.current) setError(e instanceof Error ? e.message : String(e))
      }
    },
    [file],
  )
  useEffect(() => void read(), [read])
  const change = (patch: Partial<CsvLayout>) => {
    if (!reading) return
    const layout = { ...reading.layout, ...patch }
    setReading({ ...reading, layout })
    void read(layout)
  }
  return { reading, error, change }
}

export function CsvReadingView({
  reading,
  kind,
  onChange,
}: {
  reading: CsvReading
  kind: Kind
  onChange: (patch: Partial<CsvLayout>) => void
}) {
  const { layout, sample, directions, lacking, result } = reading
  const { header, roles, outValues } = layout
  const columns = columnsOf(header, sample)
  const setRole = (at: number, role: ColumnRole | null) => {
    const others = (c: number) =>
      role && !REPEATABLE.includes(role) && roles[c] === role ? null : (roles[c] ?? null)
    onChange({
      roles: columns.map((c) => (c === at ? role : others(c))),
      outValues: role === 'direction' ? [] : outValues,
    })
  }
  if (columns.length === 0)
    return <Callout kind="error">このファイルには、読み取れる行がありません。</Callout>
  return (
    <>
      <section>
        <h3>選んだ CSV</h3>
        <p className="muted small">列の意味が違っていたら、列の上で選び直してください。</p>
        <ColumnTable
          header={header}
          roles={roles}
          rows={sample}
          groups={[{ roles: rolesFor(kind) }]}
          onRole={setRole}
        />
        {directions.length > 0 && (
          <div className="row wrap csv-directions">
            <span className="sub">
              「{header?.[roles.indexOf('direction')] ?? '区分'}」のうち、出金を表すもの
            </span>
            {directions.map((v) => (
              <label key={v} className="check">
                <input
                  type="checkbox"
                  checked={outValues.includes(v)}
                  onChange={(e) =>
                    onChange({
                      outValues: e.target.checked
                        ? [...outValues, v]
                        : outValues.filter((o) => o !== v),
                    })
                  }
                />
                {v}
              </label>
            ))}
          </div>
        )}
      </section>
      <section className="csv-result">
        <h3>読み取った明細</h3>
        {result ? (
          <Result result={result} ways={WAYS[kind]} />
        ) : (
          <Callout kind="warn">
            {columns.length === 1
              ? '列が1つしかありません。明細の CSV を選んだか、確かめてください。'
              : `${lacking.join('と')}の列を選んでください。`}
          </Callout>
        )}
      </section>
    </>
  )
}

function Result({ result: r, ways }: { result: CsvReadingResult; ways: (typeof WAYS)[Kind] }) {
  if (r.count === 0)
    return <Callout kind="warn">この読み方では、取引を1件も読み取れませんでした。</Callout>
  const withBalance = r.balanceLinked !== null
  return (
    <>
      <p className="row wrap csv-summary">
        <b>{r.count}件</b>
        <span className="sub">
          {slashDate(r.from)}
          {r.to !== r.from && ` 〜 ${slashDate(r.to)}`}
        </span>
        <span className="sub">
          {ways.out} <Money v={r.totalOut} unit />
        </span>
        <span className="sub">
          {ways.in} <Money v={r.totalIn} unit />
        </span>
        {r.balanceLinked && r.count > 1 && (
          <span className="ok-text small row">
            <Icon name="ok" />
            残高のつながりも合っています
          </span>
        )}
      </p>
      {r.balanceLinked === false && (
        <Callout kind="warn">
          残高がつながらない行があります。入金と出金の列が合っているか、確かめてください。
        </Callout>
      )}
      {r.errorCount > 0 && (
        <Callout kind="warn">
          読み取れない行が{r.errorCount}件あります。{r.errors[0].rowNo}行目{'　'}
          {r.errors[0].message}
        </Callout>
      )}
      <div className="tbl-wrap">
        <table className="tbl fixed">
          <colgroup>
            <col style={{ width: 100 }} />
            <col />
            <YenCol least="120px" values={r.rows.map((t) => t.amount)} />
            <YenCol least="120px" values={r.rows.map((t) => t.amount)} />
            {withBalance && <YenCol least="130px" values={r.rows.map((t) => t.balance)} />}
          </colgroup>
          <thead>
            <tr>
              <th>取引日</th>
              <th>摘要</th>
              <th className="num">{ways.out}</th>
              <th className="num">{ways.in}</th>
              {withBalance && <th className="num">残高</th>}
            </tr>
          </thead>
          <tbody>
            {r.rows.map((t, i) => (
              <tr key={i}>
                <td>{slashDate(t.txnDate)}</td>
                <td title={t.description}>
                  {t.description || <span className="muted">（空）</span>}
                </td>
                <td className="num">{t.direction === 'out' && <Money v={t.amount} />}</td>
                <td className="num">{t.direction === 'in' && <Money v={t.amount} />}</td>
                {withBalance && (
                  <td className="num">{t.balance !== null && <Money v={t.balance} />}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.count > r.rows.length && <p className="muted small">ほか {r.count - r.rows.length}件</p>}
    </>
  )
}
