import type {
  JournalColumn,
  JournalImportEntry,
  JournalImportPlan,
  JournalImportReading,
  JournalImportYear,
  JournalItem,
  JournalLayout,
} from '@kanean/shared'
import { useRef, useState } from 'react'
import type { EntryView } from '../../api.js'
import { slashDate } from '../../lib/date.js'
import { useMasters } from '../../lib/masters.js'
import { Callout } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { columnsOf, ColumnTable } from '../ColumnTable.js'
import { JournalTable } from '../JournalTable.js'
import { TaxCategorySelect } from '../TaxCategorySelect.js'
import { AccountTargets } from './AccountTargets.js'
import type { Targets } from './useJournalReading.js'

/** 読み取った仕訳と、その入れ方。 */
export function ReadingView({
  file,
  reading: r,
  plan,
  targets,
  onTarget,
  onChange,
}: {
  file: File
  reading: JournalImportReading
  plan: JournalImportPlan
  targets: Targets
  onTarget: Parameters<typeof AccountTargets>[0]['onChoose']
  onChange: (patch: Omit<JournalImportPlan, 'accounts'>) => void
}) {
  // 選んだとたんに行がほかの表へ移らないよう、はじめに見せた分け方のままにする。
  const asked = useRef(new Map<string, boolean>())
  for (const a of r.accounts)
    if (!asked.current.has(a.name)) asked.current.set(a.name, a.by !== 'same')
  const [differing, matching] = [
    r.accounts.filter((a) => asked.current.get(a.name)),
    r.accounts.filter((a) => !asked.current.get(a.name)),
  ]
  if (r.total === 0)
    return (
      <Callout kind="warn">
        この読み方では、仕訳を1件も読み取れませんでした。
        {r.errorCount > 0 && `${r.errors[0].rowNo}行目　${r.errors[0].message}`}
      </Callout>
    )
  return (
    <>
      <p className="row wrap csv-summary">
        <span className="ellipsis">{file.name}</span>
        <b>{r.total.toLocaleString()}件</b>
        <span className="sub">
          {slashDate(r.from)}
          {r.to !== r.from && ` 〜 ${slashDate(r.to)}`}
        </span>
        {r.count > 0 && (
          <span className="sub">
            取り込む金額の合計 <Money v={r.amount} unit />
          </span>
        )}
      </p>
      <Notices reading={r} plan={plan} onChange={onChange} />
      <Years years={r.years} plan={plan} onChange={onChange} />
      {differing.length > 0 && (
        <section>
          <h3>名前の違う科目</h3>
          <p className="muted small">
            帳簿に同じ名前の科目がありません。入れ先を確かめてください。
          </p>
          <AccountTargets accounts={differing} targets={targets} onChoose={onTarget} />
        </section>
      )}
      {matching.length > 0 && (
        <details>
          <summary>同じ名前の科目に入れるもの（{matching.length}）</summary>
          <AccountTargets accounts={matching} targets={targets} onChoose={onTarget} />
        </details>
      )}
      <Subs reading={r} chosen={plan.subs} onChange={(subs) => onChange({ subs })} />
      <Taxes reading={r} chosen={plan.taxes} onChange={(taxes) => onChange({ taxes })} />
      <Names label="新しく追加する取引先" names={r.partners} />
      <Names label="新しく作る部門" names={r.departments} />
      {r.entries.length > 0 && (
        <section>
          <h3>取り込んだあとの仕訳帳</h3>
          <p className="muted small">はじめの{r.entries.length}件です。</p>
          <JournalTable entries={r.entries.map(toView)} />
        </section>
      )}
    </>
  )
}

/** 見本の仕訳を、仕訳帳の表に出せる形にする。 */
const toView = (e: JournalImportEntry): EntryView => ({
  id: e.rowNo,
  fiscalYearId: 0,
  entryDate: e.date,
  description: e.description,
  memo: null,
  slipNo: e.slipNo || null,
  source: 'journal_csv',
  status: 'confirmed',
  createdAt: '',
  updatedAt: '',
  debitTotal: 0,
  creditTotal: 0,
  attachmentCount: 0,
  payment: false,
  lines: e.lines.map((l, i) => ({
    id: i,
    lineNo: i + 1,
    side: l.side,
    accountId: 0,
    accountName: l.account,
    subAccountId: null,
    subAccountName: l.sub,
    counterpartyId: null,
    counterpartyName: l.partner,
    departmentId: null,
    departmentName: null,
    taxCategoryId: null,
    taxCategoryLabel: l.tax,
    taxAmount: null,
    amount: l.amount,
    description: null,
  })),
})

/** 取り込む前に知っておいてほしいこと。 */
function Notices({
  reading: r,
  plan,
  onChange,
}: {
  reading: JournalImportReading
  plan: JournalImportPlan
  onChange: (patch: Omit<JournalImportPlan, 'accounts'>) => void
}) {
  return (
    <>
      {r.known > 0 && (
        <Callout kind="info">
          {r.count > 0 || r.same > 0
            ? `前に取り込んだ仕訳が${r.known.toLocaleString()}件あります。それは飛ばして、続きだけを取り込みます。`
            : `${r.known === r.total ? 'このファイル' : 'この年度'}の仕訳は、すべて取り込んであります。`}
        </Callout>
      )}
      {r.same > 0 && (
        <Callout
          kind="warn"
          actions={
            <label className="check">
              <input
                type="checkbox"
                checked={plan.keepSame ?? false}
                onChange={(e) => onChange({ keepSame: e.target.checked })}
              />
              それでも取り込む
            </label>
          }
        >
          日付・科目・金額の同じ仕訳が、帳簿に{r.same.toLocaleString()}件あります。
          {plan.keepSame ? '重ねて取り込みます。' : '重ならないように、飛ばします。'}
        </Callout>
      )}
      {r.existing > 0 && (
        <Callout kind="warn">
          同じ期間に、ほかの仕訳が帳簿に{r.existing.toLocaleString()}
          件あります。銀行やカードの明細から作った仕訳なら、同じ取引が2つになることがあります。取り込んだあとに、口座の残高を確かめてください。
        </Callout>
      )}
      {r.taxExcluded && (
        <Callout kind="warn">
          消費税を分けて記帳した仕訳帳（税抜経理）です。仕訳はそのまま取り込み、所得の計算に使えます。ただし
          Kanean は税込の金額から消費税を計算するので、この年度の消費税の申告書は正しく作れません。
        </Callout>
      )}
      {r.errorCount > 0 && (
        <Callout kind="warn">
          <details>
            <summary>
              読み取れない行が{r.errorCount.toLocaleString()}
              件あります。その行の仕訳は取り込みません
            </summary>
            <ul className="small import-errors">
              {r.errors.map((e) => (
                <li key={e.rowNo}>
                  {e.rowNo}行目{'　'}
                  {e.message}
                </li>
              ))}
              {r.errorCount > r.errors.length && (
                <li>ほか {(r.errorCount - r.errors.length).toLocaleString()}件</li>
              )}
            </ul>
          </details>
        </Callout>
      )}
    </>
  )
}

const REASONS: Record<JournalImportYear['state'], string> = {
  open: 'この帳簿にある年度です',
  new: '年度を新しく作ります',
  closed: '締めた年度です。締めを取り消すと取り込めます',
  before: 'あとの年度を締めてあるので、足せません',
  opening: 'あとの年度に開始残高を入れてあるので、足せません',
  gap: '選んだ年とつながっていないので、足せません',
  future: 'まだ来ていない年です。日付を確かめてください',
}

function Years({
  years,
  plan,
  onChange,
}: {
  years: readonly JournalImportYear[]
  plan: JournalImportPlan
  onChange: (patch: Omit<JournalImportPlan, 'accounts'>) => void
}) {
  const usable = years.filter((y) => y.state === 'open' || y.state === 'new')
  const picked = new Set(plan.years ?? usable.map((y) => y.year))
  const filed = new Set(plan.filed ?? years.filter((y) => y.filed).map((y) => y.year))
  return (
    <section>
      <h3>取り込む年度</h3>
      <ul className="import-years">
        {years.map((y) => {
          const ok = usable.includes(y)
          return (
            <li key={y.year}>
              <label className="check">
                <input
                  type="checkbox"
                  disabled={!ok}
                  checked={ok && picked.has(y.year)}
                  onChange={(e) =>
                    onChange({
                      years: usable
                        .map((u) => u.year)
                        .filter((u) => (u === y.year ? e.target.checked : picked.has(u))),
                    })
                  }
                />
                {y.year}年度
              </label>
              <span className="num">{y.count.toLocaleString()}件</span>
              <span className={ok ? 'muted small' : 'warn-text small'}>{REASONS[y.state]}</span>
              {ok && picked.has(y.year) && y.filed !== null && (
                <label
                  className="check"
                  title="申告し直さず、数字が合っていることを確かめて締めます"
                >
                  <input
                    type="checkbox"
                    checked={filed.has(y.year)}
                    onChange={(e) =>
                      onChange({
                        filed: usable
                          .map((u) => u.year)
                          .filter((u) => (u === y.year ? e.target.checked : filed.has(u))),
                      })
                    }
                  />
                  前の会計ソフトで申告ずみ
                </label>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** 新しく作る補助科目。もうある補助科目に入れることもできる。 */
function Subs({
  reading: { subs },
  chosen,
  onChange,
}: {
  reading: JournalImportReading
  chosen: JournalImportPlan['subs']
  onChange: (subs: NonNullable<JournalImportPlan['subs']>) => void
}) {
  const { subAccounts } = useMasters()
  if (subs.length === 0) return null
  const choices = subs.map((s) => ({
    ...s,
    own: subAccounts.filter((o) => o.accountId === s.accountId),
    value: chosen?.[s.account]?.[s.name] !== undefined ? chosen[s.account][s.name] : s.subAccountId,
  }))
  return (
    <details>
      <summary>帳簿に無い補助科目（{subs.length}）</summary>
      <div className="tbl-wrap">
        <table className="tbl fixed targets">
          <colgroup>
            <col style={{ width: 200 }} />
            <col />
            <col style={{ width: 58 }} />
            <col style={{ width: 286 }} />
          </colgroup>
          <thead>
            <tr>
              <th>ファイルの科目</th>
              <th>補助科目</th>
              <th className="num">行</th>
              <th>帳簿の補助科目</th>
            </tr>
          </thead>
          <tbody>
            {choices.map((s) => (
              <tr key={`${s.account}/${s.name}`}>
                <td>{s.account}</td>
                <td title={s.name}>{s.name}</td>
                <td className="num sub">{s.count.toLocaleString()}</td>
                <td>
                  {s.own.length === 0 ? (
                    <span className="sub">同じ名前で作る</span>
                  ) : (
                    <select
                      value={s.value ?? ''}
                      aria-label={`「${s.name}」の入れ先`}
                      onChange={(e) =>
                        onChange({
                          ...chosen,
                          [s.account]: {
                            ...chosen?.[s.account],
                            [s.name]: e.target.value ? Number(e.target.value) : null,
                          },
                        })
                      }
                    >
                      <option value="">同じ名前で作る</option>
                      {s.own.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function Taxes({
  reading: { taxes, to },
  chosen,
  onChange,
}: {
  reading: JournalImportReading
  chosen: JournalImportPlan['taxes']
  onChange: (taxes: NonNullable<JournalImportPlan['taxes']>) => void
}) {
  if (taxes.length === 0) return null
  const unknown = taxes.filter((t) => t.unknown).length
  return (
    <details open={unknown > 0 || undefined}>
      <summary>
        税区分（{taxes.length}）
        {unknown > 0 && (
          <span className="warn-text small">読み取れない名前が{unknown}つあります</span>
        )}
      </summary>
      <div className="tbl-wrap">
        <table className="tbl fixed targets">
          <colgroup>
            <col />
            <col style={{ width: 58 }} />
            <col style={{ width: 286 }} />
          </colgroup>
          <thead>
            <tr>
              <th>ファイルの税区分</th>
              <th className="num">行</th>
              <th>帳簿の税区分</th>
            </tr>
          </thead>
          <tbody>
            {[...taxes]
              .sort((a, b) => Number(b.unknown) - Number(a.unknown))
              .map((t) => (
                <tr key={t.name}>
                  <td title={t.name}>{t.name}</td>
                  <td className="num sub">{t.count.toLocaleString()}</td>
                  <td>
                    <TaxCategorySelect
                      date={to}
                      aria-label={`「${t.name}」に当たる税区分`}
                      emptyLabel="科目ごとの既定にする"
                      value={chosen?.[t.name] !== undefined ? chosen[t.name] : t.taxCategoryId}
                      onChange={(id) => onChange({ ...chosen, [t.name]: id })}
                    />
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function Names({ label, names }: { label: string; names: readonly string[] }) {
  if (names.length === 0) return null
  return (
    <details>
      <summary>
        {label}（{names.length.toLocaleString()}）
      </summary>
      <p className="small sub import-names">{names.join('、')}</p>
    </details>
  )
}

const ITEMS: readonly { item: JournalItem; label: string }[] = [
  { item: 'account', label: '科目' },
  { item: 'sub', label: '補助科目' },
  { item: 'amount', label: '金額' },
  { item: 'tax', label: '税区分' },
  { item: 'partner', label: '取引先' },
  { item: 'department', label: '部門' },
]
const COLUMN_GROUPS: readonly {
  label: string
  roles: readonly { role: JournalColumn; label: string }[]
}[] = [
  {
    label: '取引',
    roles: [
      { role: 'date', label: '取引日' },
      { role: 'slip', label: '取引番号・伝票番号' },
      { role: 'text', label: '摘要' },
      { role: 'memo', label: 'メモ' },
      { role: 'item', label: '品目（摘要が無いときに使う）' },
    ],
  },
  {
    label: '借方',
    roles: ITEMS.map(({ item, label }) => ({
      role: `debit.${item}` as const,
      label: `借方の${label}`,
    })),
  },
  {
    label: '貸方',
    roles: ITEMS.map(({ item, label }) => ({
      role: `credit.${item}` as const,
      label: `貸方の${label}`,
    })),
  },
  {
    label: '借方と貸方に分かれていない列',
    roles: [
      ...ITEMS.map(({ item, label }) => ({ role: item, label })),
      { role: 'side', label: '借方か貸方か' },
    ],
  },
  { label: '見出しの無い表', roles: [{ role: 'flag', label: '行の種類（2000 など）' }] },
]

/** 列の読み方。読み取れているあいだは、閉じておく。 */
export function Columns({
  layout,
  sample,
  lacking,
  onChange,
}: {
  layout: JournalLayout
  sample: readonly string[][]
  lacking: readonly string[]
  onChange: (layout: JournalLayout) => void
}) {
  const [opened] = useState(lacking.length > 0)
  const { header, roles } = layout
  const setRole = (at: number, role: JournalColumn | null) =>
    onChange({
      header,
      roles: columnsOf(header, sample).map((c) =>
        c === at ? role : role !== null && roles[c] === role ? null : (roles[c] ?? null),
      ),
    })
  if (columnsOf(header, sample).length === 0)
    return <Callout kind="error">このファイルには、読み取れる行がありません。</Callout>
  return (
    <details open={opened}>
      <summary>列の読み方</summary>
      <div className="stack">
        {lacking.length > 0 && (
          <Callout kind="warn">
            {lacking.join('・')}の列が分かりません。列の上で選んでください。
            {lacking.some((l) => l.includes('科目')) &&
              '銀行やカードの明細は仕訳帳ではないので、「取込と確認」から取り込みます。'}
          </Callout>
        )}
        <ColumnTable
          header={header}
          roles={roles}
          rows={sample}
          groups={COLUMN_GROUPS}
          onRole={setRole}
        />
      </div>
    </details>
  )
}
