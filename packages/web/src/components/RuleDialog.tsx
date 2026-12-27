import { useState } from 'react'
import { api, type Rule, type RuleInput, type RulePreview } from '../api.js'
import { slashDate, todayIso } from '../lib/date.js'
import { accountKey, defaultTaxCategory, parseAccountKey, useMasters } from '../lib/masters.js'
import { usePaused, useQuery } from '../lib/query.js'
import { SUSPENSE } from '../lib/review.js'
import { hasCondition } from '../lib/rules.js'
import { Combo, isPlainEnter, MoneyInput } from '../ui/inputs.js'
import { Field, Seg } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt, Dialog, toast } from '../ui/overlay.js'
import { useProblems } from '../ui/problems.js'
import { AccountName } from './JournalTable.js'
import { useFlowAccounts } from './review/ReviewTable.js'
import { TaxCategorySelect } from './TaxCategorySelect.js'

/** 書きかけのルール。科目はまだ選んでいなくてよい。 */
export type RuleDraft = Omit<RuleInput, 'resultAccountId'> & { resultAccountId: number | null }

const BLANK: RuleDraft = {
  matchOp: 'contains',
  matchValue: '',
  direction: 'any',
  amountMin: null,
  amountMax: null,
  accountRef: null,
  resultAccountId: null,
  resultSubAccountId: null,
  resultTaxCategoryId: null,
  memo: null,
}

/** 自動仕訳ルールを作る・直す。条件を書くそばから、これまでの明細のどれに当たるかを見せる。 */
export function RuleDialog({
  rule,
  initial,
  onClose,
}: {
  rule?: Rule
  /** 明細から作るときの、最初の条件。 */ initial?: Partial<RuleDraft>
  onClose: () => void
}) {
  const masters = useMasters()
  const accounts = useFlowAccounts()
  const [form, setForm] = useState<RuleDraft>(() => {
    if (!rule) return { ...BLANK, ...initial }
    const { id: _, isActive: __, hits: ___, ...input } = rule
    return input
  })
  const [apply, setApply] = useState(true)
  const [busy, setBusy] = useState(false)
  const patch = (p: Partial<RuleDraft>) => setForm((f) => ({ ...f, ...p }))

  const { memo: _, ...condition } = form
  const tried = usePaused(condition)
  const preview = useQuery(
    'rulePreview',
    { id: rule?.id ?? null, ...tried },
    () =>
      hasCondition(tried)
        ? api.previewRule({ id: rule?.id ?? null, ...tried })
        : Promise.resolve(null),
    true,
  )
  const waiting = preview.data?.waiting ?? 0

  const account =
    form.resultAccountId === null
      ? null
      : { accountId: form.resultAccountId, subAccountId: form.resultSubAccountId }
  const usualTax =
    account &&
    masters.taxCategories.find((t) => t.id === defaultTaxCategory(masters, account, todayIso()))
      ?.label
  const sources = masters.subAccounts.filter((s) => s.linkedAccountRef)
  const problems = useProblems({
    condition:
      !hasCondition(form) && '摘要・金額・口座のどれかを入れて、当てはめる明細を絞ってください',
    account: form.resultAccountId === null && '科目を選んでください',
  })

  const save = async () => {
    const { resultAccountId } = form
    if (busy || problems.stop() || resultAccountId === null) return
    setBusy(true)
    const input = { ...form, resultAccountId }
    let applied = 0
    const ok = await attempt(async () => {
      const id = rule?.id ?? (await api.createRule(input)).id
      if (rule) await api.updateRule(id, input)
      if (apply && waiting > 0) applied = (await api.applyRule(id)).applied
    })
    setBusy(false)
    if (!ok) return
    toast(
      `ルールを${rule ? '直しました' : '作りました'}${applied > 0 ? `。確認待ちの${applied}件に当てはめました` : ''}`,
    )
    onClose()
  }

  return (
    <Dialog
      title={rule ? '自動仕訳ルールを直す' : '自動仕訳ルールを作る'}
      variant="modal wide"
      onClose={onClose}
      foot={
        <>
          {waiting > 0 && form.resultAccountId !== null && (
            <label className="check">
              <input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} />
              確認待ちの{waiting}件にも、いま当てはめる
            </label>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="rule" className="btn btn-primary" disabled={busy}>
            {rule ? '保存' : 'ルールを作る'}
          </button>
        </>
      }
    >
      <div className="form-with-result">
        <form
          ref={problems.form}
          id="rule"
          className="stack tight"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <h3>この条件にすべて合う明細を</h3>
          <Field
            label="摘要"
            error={problems.of('condition')}
            hint="大文字と小文字、全角と半角の違いは区別しません"
          >
            <span className="with-suffix">
              <input
                data-autofocus
                value={form.matchValue}
                placeholder="例 ソラノワ"
                onChange={(e) => patch({ matchValue: e.target.value })}
              />
              <select
                aria-label="摘要の比べ方"
                aria-invalid={false}
                style={{ width: 160 }}
                value={form.matchOp}
                onChange={(e) => patch({ matchOp: e.target.value as RuleDraft['matchOp'] })}
              >
                <option value="contains">を含む</option>
                <option value="equals">と同じ</option>
                <option value="regex">に合う（正規表現）</option>
              </select>
            </span>
          </Field>
          <div className="field">
            <span>入金・出金</span>
            <Seg
              label="入金・出金"
              value={form.direction}
              onChange={(direction) => patch({ direction })}
              options={[
                { value: 'any', label: 'どちらも' },
                { value: 'out', label: '出金' },
                { value: 'in', label: '入金' },
              ]}
            />
          </div>
          <div className="field">
            <span>金額</span>
            <span className="with-suffix">
              <MoneyInput
                aria-label="金額の下限"
                value={form.amountMin}
                onChange={(amountMin) => patch({ amountMin })}
              />
              円から
              <MoneyInput
                aria-label="金額の上限"
                value={form.amountMax}
                onChange={(amountMax) => patch({ amountMax })}
              />
              円まで
            </span>
          </div>
          <Field label="口座・カード">
            <select
              value={form.accountRef ?? ''}
              onChange={(e) => patch({ accountRef: e.target.value || null })}
            >
              <option value="">すべて</option>
              {sources.map((s) => (
                <option key={s.id} value={s.linkedAccountRef!}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>

          <h3>こう記帳する</h3>
          <Field label="科目" error={problems.of('account')}>
            <Combo
              value={account && accountKey(account)}
              {...accounts[form.direction === 'in' ? 'in' : 'out']}
              placeholder="名前・読み・ローマ字で探せます"
              onChange={(key) => {
                const ref =
                  key === null ? { accountId: null, subAccountId: null } : parseAccountKey(key)
                patch({
                  resultAccountId: ref.accountId,
                  resultSubAccountId: ref.subAccountId,
                  resultTaxCategoryId: null,
                })
              }}
            />
          </Field>
          <Field label="税区分">
            <TaxCategorySelect
              date={todayIso()}
              account={account}
              value={form.resultTaxCategoryId}
              emptyLabel={usualTax ? `ふだんの税区分（${usualTax}）` : 'ふだんの税区分'}
              onChange={(resultTaxCategoryId) => patch({ resultTaxCategoryId })}
            />
          </Field>
          <Field label="メモ">
            <input
              value={form.memo ?? ''}
              placeholder="なぜこの科目にするか（省略できます）"
              onChange={(e) => patch({ memo: e.target.value || null })}
              onKeyDown={(e) => isPlainEnter(e) && e.preventDefault()}
            />
          </Field>
        </form>
        <Tried preview={preview.data} error={preview.error} />
      </div>
    </Dialog>
  )
}

/** これまでの明細に当ててみた結果。 */
function Tried({ preview, error }: { preview: RulePreview | null | undefined; error: string }) {
  return (
    <section className="live-preview rule-preview" aria-live="polite">
      <h3>これまでの明細で試すと</h3>
      {error ? (
        <p className="error-text">{error}</p>
      ) : !preview ? (
        <p className="sub">左の条件を入れると、どの明細に当たるかがここに出ます。</p>
      ) : preview.count === 0 ? (
        <p className="sub">当たる明細はまだありません。これから取り込む明細には当てはめます。</p>
      ) : (
        <>
          <p>
            <b className="num">{preview.count.toLocaleString()}件</b>に当たります。
            {preview.takenByOthers > 0 && (
              <span className="warn-text">
                うち{preview.takenByOthers.toLocaleString()}
                件は、上にある別のルールの科目になります。
              </span>
            )}
          </p>
          <table className="tbl fixed dense">
            <colgroup>
              <col style={{ width: 80 }} />
              <col />
              <col style={{ width: 88 }} />
              <col style={{ width: 128 }} />
            </colgroup>
            <thead>
              <tr>
                <th>日付</th>
                <th>摘要</th>
                <th className="num">金額</th>
                <th>いまの科目</th>
              </tr>
            </thead>
            <tbody>
              {preview.examples.map((r) => (
                <tr key={r.id}>
                  <td className="sub">{slashDate(r.txnDate)}</td>
                  <td title={[r.description, r.accountLabel].filter(Boolean).join('\n')}>
                    {r.description}
                  </td>
                  <td className="num">
                    {r.direction === 'in' && '+'}
                    <Money v={r.amount} />
                  </td>
                  <td>
                    {r.counterAccount === null || r.counterAccount === SUSPENSE ? (
                      <span className="muted">{r.counterAccount ? '未定' : '帳簿に無い'}</span>
                    ) : (
                      <AccountName account={r.counterAccount} sub={r.counterSubAccount} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.count > preview.examples.length && (
            <p className="muted small">新しい{preview.examples.length}件を出しています。</p>
          )}
        </>
      )}
    </section>
  )
}
