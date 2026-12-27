import { useEffect, useMemo, useRef, useState } from 'react'
import { inFoodRateCut, type DocumentTotals } from '@kanean/shared'
import { api, type DocumentCheck, type DocumentInput, type DocumentPrefill } from '../../api.js'
import { useAutosave } from '../../lib/autosave.js'
import { slashDate } from '../../lib/date.js'
import {
  DATE_NAMES,
  DOCUMENT_LABELS,
  isBlank,
  lineAmount,
  moveLine,
  moveMonths,
  newLine,
  toDraft,
  toInput,
  withIssueDate,
  withSaleDate,
  withSuggestion,
  withTermOf,
  type DocumentDraft,
  type DraftLine,
} from '../../lib/documents.js'
import { yenText } from '../../lib/format.js'
import { matcher, searchTarget } from '../../lib/kana.js'
import { findIn, useCounterpartyOptions, useMasters } from '../../lib/masters.js'
import { useQuery } from '../../lib/query.js'
import { formatHash, navigate } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'
import {
  Combo,
  DateInput,
  DecimalInput,
  isPlainEnter,
  MoneyInput,
  SuggestInput,
} from '../../ui/inputs.js'
import { Callout, Field, Page } from '../../ui/layout.js'
import { attempt, Menu, toast } from '../../ui/overlay.js'
import { CounterpartyDialog } from '../CounterpartyDialog.js'
import { focusNext } from '../EntryForm.js'
import { BackToList } from './BackToList.js'
import { Paper } from './Paper.js'

/**
 * 下書きの書類を書く。左に入力、右に送る紙面そのものを出し、打つたびに描き直す。
 * 保存は自動で行う。新しい書類は、件名か明細を書いたときに下書きとして保存する（取引先を選んだだけの白紙で、番号を使わない）。
 */
export function DocumentEditor({
  slot,
  id,
  initial,
  initialCheck,
  copiedFrom = null,
  onCreated,
}: {
  slot: string
  /** まだ保存していない書類なら null。 */
  id: number | null
  initial: DocumentInput
  initialCheck: DocumentCheck | null
  copiedFrom?: DocumentPrefill['copiedFrom']
  onCreated: (id: number) => void
}) {
  const { docType } = initial
  const label = DOCUMENT_LABELS[docType]
  const [draft, setDraft] = useState(() => toDraft(initial))
  const [copied, setCopied] = useState(copiedFrom)
  /** 前回から写したときの内容と、いままでの請求日。日付を変えたら、写した文字の「○月分」も動かす。 */
  const written = useRef(
    copiedFrom && draft.issueDate ? { base: draft, date: draft.issueDate } : null,
  )
  const [busy, setBusy] = useState(false)
  const masters = useMasters()
  const [customer, setCustomer] = useState<CustomerDialog | null>(null)
  const current = useRef(draft)
  /** 支払期限を自分で決めたか（前に保存した下書きの期限も、決めたものとみる）。決めていなければ、選んだ取引先の支払条件にする。 */
  const dueChosen = useRef(id !== null)
  const savedId = useRef(id)
  const autosave = useAutosave(async (input: DocumentInput) => {
    if (savedId.current !== null) return void (await api.updateDocument(savedId.current, input))
    if (isBlank(current.current)) return
    savedId.current = await api.createDocument(input)
    onCreated(savedId.current)
  })
  const change = (update: (d: DocumentDraft) => DocumentDraft) => {
    current.current = update(current.current)
    setDraft(current.current)
    autosave.queue(toInput(current.current))
  }
  const patch = (p: Partial<DocumentDraft>) => change((d) => ({ ...d, ...p }))

  // 紙面と確認
  const live = useQuery(
    null,
    null,
    async () => {
      const input = toInput(current.current)
      const [check, bytes] = await Promise.all([
        api.checkDocument(savedId.current, input),
        api.previewDocument(input),
      ])
      return { check, bytes }
    },
    true,
  )
  const drawnFor = useRef(draft)
  const { reload } = live
  useEffect(() => {
    if (drawnFor.current === draft) return
    drawnFor.current = draft
    const timer = setTimeout(reload, 100)
    return () => clearTimeout(timer)
  }, [draft, reload])
  const check = live.data?.check ?? initialCheck

  const issue = async () => {
    setBusy(true)
    autosave.queue(toInput(current.current))
    const ok =
      (await autosave.flush()) && (await attempt(() => api.issueDocument(savedId.current!)))
    setBusy(false)
    const issued = savedId.current
    if (ok && issued)
      toast(`${label}${draft.docNo ? ` ${draft.docNo} ` : ''}を発行しました`, {
        label: '元に戻す',
        onSelect: () => void attempt(() => api.reopenDocument(issued), '下書きに戻しました'),
      })
  }
  const remove = async () => {
    await autosave.flush()
    const removed = savedId.current
    if (removed !== null && !(await attempt(() => api.voidDocument(removed)))) return
    navigate({ tab: 'invoices', documentType: docType })
    if (removed !== null)
      toast('下書きを削除しました', {
        label: '元に戻す',
        onSelect: () => void attempt(() => api.restoreDocument(removed)),
      })
  }

  // 白紙のうちに取引先を選ぶと、その取引先に出した前回の書類を写す。
  const choose = async (counterpartyId: number | null) => {
    const blank = isBlank(current.current)
    const chosen = findIn(masters, 'counterparties', counterpartyId)
    change((d) => ({ ...d, counterpartyId, honorific: chosen?.honorific ?? d.honorific }))
    if (counterpartyId === null || (!blank && dueChosen.current)) return
    const { document, copiedFrom: from } = await api.prefillDocument(docType, { counterpartyId })
    if (!blank) {
      change((d) =>
        d.counterpartyId === counterpartyId && !dueChosen.current ? withTermOf(d, document) : d,
      )
      return
    }
    change((d) =>
      d.counterpartyId !== counterpartyId || !isBlank(d)
        ? d
        : from
          ? { ...toDraft(document), convertedFromId: d.convertedFromId }
          : { ...d, dueDate: document.dueDate, honorific: document.honorific },
    )
    setCopied(from)
    written.current =
      from && current.current.issueDate
        ? { base: current.current, date: current.current.issueDate }
        : null
  }

  // 年をまたいだら、番号も「2027-001」のようにその年のものにする。
  const moveTo = async (date: string | null) => {
    change((d) => withIssueDate(d, date))
    if (written.current && date) {
      const { base, date: from } = written.current
      change((d) => moveMonths(d, base, from, date))
      written.current = { base, date }
    }
    const { docNo } = current.current
    if (!docNo || !date) return
    const next = await api.documentNumber(docType, docNo, date).catch(() => docNo)
    if (next !== docNo && current.current.issueDate === date && current.current.docNo === docNo)
      patch({ docNo: next })
  }

  const problems = check?.problems ?? []
  return (
    <>
      <BackToList docType={docType} id={id} />
      <Page
        title={
          <>
            {label} {draft.docNo} <span className="badge warn">下書き</span>
          </>
        }
        lead={
          !check ? (
            '\u00a0'
          ) : problems.length === 0 ? (
            docType === 'invoice' ? (
              '発行すると、売上と売掛金を計上し、PDF の控えを残します。'
            ) : (
              '発行すると、PDF の控えを残します。'
            )
          ) : (
            <span className="ellipsis todo-line" title={problems.map((p) => p.text).join('\n')}>
              発行まで、あと{problems.length}つ: {problems.map((p) => p.text).join('／')}
              {problems.some((p) => p.settings) && (
                <a href={formatHash({ tab: 'settings', settingsSection: 'business' })}>
                  設定を開く
                </a>
              )}
            </span>
          )
        }
        actions={
          <>
            {autosave.status.kind === 'saved' && savedId.current !== null && (
              <span className="muted small">自動で保存しています</span>
            )}
            {autosave.status.kind === 'failed' && (
              <span className="error-text small">
                保存できませんでした（{autosave.status.message}）
              </span>
            )}
            <Menu
              className="btn btn-icon"
              label="この書類の操作"
              align="right"
              button={<Icon name="more" />}
              items={[
                {
                  label: '下書きを削除',
                  icon: 'trash',
                  danger: true,
                  onSelect: () => void remove(),
                },
              ]}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || problems.length > 0 || !check}
              onClick={() => void issue()}
            >
              発行する
            </button>
          </>
        }
      >
        <div className="doc">
          <form
            className="panel doc-form"
            onSubmit={(e) => e.preventDefault()}
            onBlur={() => void autosave.flush()}
            onKeyDown={(e) => {
              const el = e.target as HTMLElement
              if (
                !isPlainEnter(e) ||
                e.defaultPrevented ||
                el.tagName === 'BUTTON' ||
                el.tagName === 'TEXTAREA'
              )
                return
              e.preventDefault()
              focusNext(el)
            }}
          >
            <Recipient
              draft={draft}
              onChoose={(counterpartyId) => void choose(counterpartyId)}
              onChange={change}
              onDialog={setCustomer}
            />
            <section>
              <div className="subject">
                <Field
                  label={docType === 'receipt' ? '但し書き' : '件名'}
                  hint={docType === 'receipt' ? '「として」は自動で付きます' : undefined}
                >
                  <input
                    value={draft.subject ?? ''}
                    onChange={(e) => patch({ subject: e.target.value })}
                  />
                </Field>
                {copied && (
                  <p className="small muted copied">
                    前回{copied.issueDate && `（${slashDate(copied.issueDate)}）`}の内容を写しました
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => {
                        setCopied(null)
                        patch({ subject: null, remarks: null, lines: [newLine()] })
                      }}
                    >
                      白紙にする
                    </button>
                  </p>
                )}
              </div>
              <Dates
                draft={draft}
                onChange={change}
                onIssueDate={(date) => void moveTo(date)}
                onDueDate={(dueDate) => {
                  dueChosen.current = true
                  patch({ dueDate })
                }}
              />
            </section>
            <Lines draft={draft} onChange={change} totals={check?.totals} />
            <section>
              {docType === 'invoice' && (
                <Field label="振込先">
                  <textarea
                    rows={2}
                    value={draft.paymentInfo ?? ''}
                    placeholder="例 青葉銀行 本店 普通 1234567"
                    onChange={(e) => patch({ paymentInfo: e.target.value })}
                  />
                </Field>
              )}
              <Field label="備考">
                <textarea
                  rows={2}
                  value={draft.remarks ?? ''}
                  onChange={(e) => patch({ remarks: e.target.value })}
                />
              </Field>
              <Field label="メモ（書類には載りません）">
                <input value={draft.memo ?? ''} onChange={(e) => patch({ memo: e.target.value })} />
              </Field>
            </section>
          </form>
          <div className="doc-paper">
            {check?.notes.map((n) => (
              <Callout
                key={n.text}
                kind="warn"
                actions={
                  n.settings && (
                    <a href={formatHash({ tab: 'settings', settingsSection: 'business' })}>
                      設定を開く
                    </a>
                  )
                }
              >
                {n.text}
              </Callout>
            ))}
            <Paper
              slot={slot}
              bytes={live.data?.bytes}
              error={live.error}
              name={`${label} ${draft.docNo ?? ''}`}
            />
          </div>
        </div>
      </Page>
      {/* 取引先の窓にも入力欄があるので、書類の入力欄の外に出す（中に置くと、Enter や保存が書類のほうへ届く） */}
      {customer && (
        <CounterpartyDialog
          counterparty={findIn(masters, 'counterparties', customer.id)}
          name={customer.name}
          onSaved={(saved) => customer.id === undefined && void choose(saved)}
          onClose={() => setCustomer(null)}
        />
      )}
    </>
  )
}

type Change = (update: (d: DocumentDraft) => DocumentDraft) => void
/** 取引先の窓。id なら直す、name ならその名前で登録する。 */
type CustomerDialog = { id?: number; name?: string }

/** 宛先。 */
function Recipient({
  draft,
  onChoose,
  onChange,
  onDialog,
}: {
  draft: DocumentDraft
  onChoose: (counterpartyId: number | null) => void
  onChange: Change
  onDialog: (dialog: CustomerDialog) => void
}) {
  const masters = useMasters()
  const options = useCounterpartyOptions()
  const customer = findIn(masters, 'counterparties', draft.counterpartyId)
  const honorific = useRef<HTMLSelectElement>(null)

  return (
    <section>
      <div className="row recipient">
        <Field label="宛先" style={{ flex: 1 }}>
          <Combo
            autoFocus={draft.counterpartyId == null}
            placeholder="取引先を選ぶ"
            value={draft.counterpartyId == null ? null : String(draft.counterpartyId)}
            options={options}
            onChange={(id) => onChoose(id ? Number(id) : null)}
            // 敬称は取引先から決まるので、とばして件名へ進む
            onEnter={() => honorific.current && focusNext(honorific.current)}
            create={{ label: '取引先に追加', onSelect: (name) => onDialog({ name }) }}
          />
        </Field>
        <Field label="敬称" style={{ width: 84 }}>
          <select
            ref={honorific}
            value={draft.honorific ?? ''}
            disabled={!!customer?.contactName}
            onChange={(e) => onChange((d) => ({ ...d, honorific: e.target.value || null }))}
          >
            {customer?.contactName ? (
              <option value={draft.honorific ?? ''}>様</option>
            ) : (
              <>
                <option>御中</option>
                <option>様</option>
                <option value="">なし</option>
              </>
            )}
          </select>
        </Field>
      </div>
      {customer ? (
        <p className="small muted row">
          <span className="ellipsis">
            {[
              customer.zip && `〒${customer.zip}`,
              `${customer.prefecture ?? ''}${customer.address1 ?? ''}`,
              customer.address2,
              customer.contactName && `${customer.contactName} 様`,
            ]
              .filter(Boolean)
              .join(' ') || '住所は登録されていません'}
          </span>
          <button
            type="button"
            className="btn-link nowrap"
            onClick={() => onDialog({ id: customer.id })}
          >
            取引先を直す
          </button>
        </p>
      ) : (
        <p className="small muted">
          取引先を選ぶと、前回の{DOCUMENT_LABELS[draft.docType]}の内容を写します
        </p>
      )}
    </section>
  )
}

function Dates({
  draft,
  onChange,
  onIssueDate,
  onDueDate,
}: {
  draft: DocumentDraft
  onChange: Change
  onIssueDate: (date: string | null) => void
  onDueDate: (date: string | null) => void
}) {
  const names = DATE_NAMES[draft.docType]
  const [split, setSplit] = useState(
    draft.docType === 'invoice' && draft.revenueRecognitionDate !== draft.issueDate,
  )
  return (
    <>
      <div className="doc-dates">
        <Field label="番号">
          <input
            value={draft.docNo ?? ''}
            onChange={(e) => onChange((d) => ({ ...d, docNo: e.target.value }))}
          />
        </Field>
        <Field label={names.date}>
          <DateInput value={draft.issueDate ?? ''} onChange={(date) => onIssueDate(date || null)} />
        </Field>
        {names.due && (
          <Field label={names.due}>
            <DateInput
              value={draft.dueDate ?? ''}
              base={draft.issueDate ?? undefined}
              onChange={(date) => onDueDate(date || null)}
            />
          </Field>
        )}
      </div>
      {draft.docType === 'invoice' &&
        (split ? (
          <div className="doc-dates">
            <Field label="取引日">
              <DateInput
                value={draft.revenueRecognitionDate ?? ''}
                base={draft.issueDate ?? undefined}
                onChange={(date) => onChange((d) => withSaleDate(d, date || d.issueDate || null))}
              />
            </Field>
            <p className="small muted sale-date">
              納品やサービスの提供を終えた日です。売上はこの日で計上します。
            </p>
          </div>
        ) : (
          <p className="small muted">
            取引日（売上を計上する日）は、請求日と同じです。
            <button type="button" className="btn-link" onClick={() => setSplit(true)}>
              変える
            </button>
          </p>
        ))}
    </>
  )
}

function Lines({
  draft,
  onChange,
  totals,
}: {
  draft: DocumentDraft
  onChange: Change
  totals: DocumentTotals | undefined
}) {
  const list = useRef<HTMLOListElement>(null)
  const suggestions = useQuery(
    'documentLines',
    draft.counterpartyId,
    () => api.documentLineSuggestions(draft.counterpartyId ?? null),
    true,
  )
  const known = useMemo(
    () => (suggestions.data ?? []).map((s) => ({ ...s, search: searchTarget(s.description) })),
    [suggestions.data],
  )
  const find = async (text: string) =>
    text.trim() === ''
      ? known.slice(0, 5)
      : known.filter((s) => matcher(text)(s.search)).slice(0, 8)

  const { lines } = draft
  const saleDate = draft.revenueRecognitionDate ?? draft.issueDate
  const withheld = lines.some((l) => l.withholding)
  const setLines = (update: (lines: readonly DraftLine[]) => DraftLine[]) =>
    onChange((d) => ({ ...d, lines: update(d.lines) }))
  const setLine = (key: number, update: (l: DraftLine) => DraftLine) =>
    setLines((all) => all.map((l) => (l.key === key ? update(l) : l)))
  const focusLine = (index: number) =>
    requestAnimationFrame(() => list.current?.children[index]?.querySelector('input')?.focus())
  const addAfter = (index: number, line: DraftLine) => {
    setLines((all) => [...all.slice(0, index + 1), line, ...all.slice(index + 1)])
    focusLine(index + 1)
  }
  const fresh = () => newLine({ withholding: withheld })

  return (
    <section>
      <h3>明細</h3>
      <ol ref={list} className="doc-lines">
        {lines.map((line, i) => {
          const at = `${i + 1}行目の`
          const patch = (p: Partial<DraftLine>) => setLine(line.key, (l) => ({ ...l, ...p }))
          return (
            <li key={line.key}>
              <div className="row">
                <SuggestInput
                  aria-label={`${at}内容`}
                  placeholder="内容"
                  value={line.description ?? ''}
                  onChange={(description) => patch({ description, itemId: null })}
                  whenEmpty
                  find={find}
                  describe={(s) => ({
                    key: s.description,
                    label: s.description,
                    hint:
                      s.unitPrice == null
                        ? undefined
                        : `${yenText(s.unitPrice)}${s.unit ? ` / ${s.unit}` : ''}`,
                  })}
                  onChoose={(s) => setLine(line.key, (l) => withSuggestion(l, s, saleDate))}
                />
                {withheld && (
                  <label className="check small nowrap">
                    <input
                      type="checkbox"
                      checked={!!line.withholding}
                      onChange={(e) => patch({ withholding: e.target.checked })}
                    />
                    源泉
                  </label>
                )}
                <Menu
                  className="btn btn-icon btn-sm btn-ghost"
                  label={`${i + 1}行目の操作`}
                  align="right"
                  button={<Icon name="more" size={14} />}
                  items={[
                    {
                      label: '上へ動かす',
                      icon: 'up',
                      disabled: i === 0,
                      onSelect: () => setLines((all) => moveLine(all, i, -1)),
                    },
                    {
                      label: '下へ動かす',
                      icon: 'down',
                      disabled: i === lines.length - 1,
                      onSelect: () => setLines((all) => moveLine(all, i, 1)),
                    },
                    { label: '複製', icon: 'copy', onSelect: () => addAfter(i, newLine(line)) },
                    {
                      label: '削除',
                      icon: 'trash',
                      danger: true,
                      separated: true,
                      onSelect: () =>
                        setLines((all) =>
                          all.length > 1 ? all.filter((l) => l.key !== line.key) : [fresh()],
                        ),
                    },
                  ]}
                />
              </div>
              <div className="row">
                <DecimalInput
                  className="qty"
                  aria-label={`${at}数量`}
                  digits={3}
                  value={line.quantity ?? null}
                  onChange={(quantity) => patch({ quantity })}
                />
                <input
                  className="unit"
                  aria-label={`${at}単位`}
                  placeholder="単位"
                  value={line.unit ?? ''}
                  onChange={(e) => patch({ unit: e.target.value || null })}
                />
                <span className="muted">×</span>
                <MoneyInput
                  className="price"
                  aria-label={`${at}単価`}
                  placeholder="単価"
                  negative
                  value={line.unitPrice ?? null}
                  onChange={(unitPrice) => patch({ unitPrice })}
                  onKeyDown={(e) => {
                    if (!isPlainEnter(e)) return
                    e.preventDefault()
                    if (i < lines.length - 1) focusLine(i + 1)
                    else if (line.unitPrice != null) addAfter(i, fresh())
                  }}
                />
                <select
                  className="rate"
                  aria-label={`${at}税率`}
                  value={line.taxRate ?? ''}
                  onChange={(e) =>
                    patch({ taxRate: e.target.value === '' ? null : Number(e.target.value) })
                  }
                >
                  <option value={10}>10%</option>
                  {(line.taxRate === 1 || (saleDate && inFoodRateCut(saleDate))) && (
                    <option value={1}>1% 飲食</option>
                  )}
                  <option value={8}>8% 軽減</option>
                  <option value={0}>輸出免税</option>
                  <option value="">対象外</option>
                </select>
                <span className="num grow line-amount">{yenText(lineAmount(line) ?? 0)}</span>
              </div>
            </li>
          )
        })}
      </ol>
      <div className="row between lines-foot">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => addAfter(lines.length - 1, fresh())}
        >
          <Icon name="plus" size={13} />
          行を追加
        </button>
        <label className="check small">
          <input
            type="checkbox"
            checked={withheld}
            onChange={(e) =>
              setLines((all) => all.map((l) => ({ ...l, withholding: e.target.checked })))
            }
          />
          源泉徴収税を差し引く
        </label>
      </div>
      <Totals totals={totals} docType={draft.docType} />
    </section>
  )
}

function Totals({
  totals,
  docType,
}: {
  totals: DocumentTotals | undefined
  docType: DocumentDraft['docType']
}) {
  const taxes = (totals?.rates ?? [])
    .filter((r) => r.rate)
    .map((r): [string, number] => [`消費税 ${r.rate}%`, r.tax])
  const rows: [string, number][] = [
    ['小計（税抜）', totals?.subtotal ?? 0],
    // 書き始めたときに下がずれないように、消費税の行は初めから出しておく
    ...(taxes.length > 0 ? taxes : ([['消費税', 0]] satisfies [string, number][])),
    ...(totals && totals.withholdingTotal > 0
      ? ([['源泉徴収税額', -totals.withholdingTotal]] satisfies [string, number][])
      : []),
  ]
  return (
    <dl className="doc-totals">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          {/* 隣の紙面と同じ書き方にする（取引先に渡す書類では △ を使わない） */}
          <dd className="num">{value < 0 ? `−${yenText(-value)}` : yenText(value)}</dd>
        </div>
      ))}
      <div className="sum">
        <dt>
          {docType === 'invoice'
            ? '請求額'
            : docType === 'receipt'
              ? '領収金額'
              : totals && totals.withholdingTotal > 0
                ? 'お支払額'
                : '合計（税込）'}
        </dt>
        <dd className="num">{yenText(totals?.receivable ?? 0)}</dd>
      </div>
    </dl>
  )
}
