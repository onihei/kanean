import { useState } from 'react'
import type { DraftView, SplitLine } from '../../api.js'
import { monthDay } from '../../lib/date.js'
import { yen, yenText } from '../../lib/format.js'
import { MoneyInput } from '../../ui/inputs.js'
import { Callout } from '../../ui/layout.js'
import { attempt, Dialog } from '../../ui/overlay.js'

/**
 * 前回と同じ科目に、今回の額を分けて確定する（借入金の返済の元金と利息など）。
 * いちばん大きい科目は、残りの額で決める。ほかを打てば、合計は必ず口座の動きと合う。
 */
export function SplitDialog({
  draft,
  lines,
  onSave,
  onEdit,
  onClose,
}: {
  draft: DraftView
  /** 前回の分け方（口座の行を除く）。 */
  lines: readonly SplitLine[]
  onSave: (lines: SplitLine[]) => Promise<void>
  /** 科目も変えたいとき。いまの額のまま伝票で開く。 */
  onEdit: (lines: SplitLine[]) => void
  onClose: () => void
}) {
  const own = draft.lines[0]
  const uncovered = draft.suggestion?.kind === 'split' && draft.suggestion.uncovered
  const main = lines
    .filter((l) => l.side !== own.side)
    .reduce((a, b) => (b.amount > a.amount ? b : a))
  const others = lines.filter((l) => l !== main)
  const [amounts, setAmounts] = useState<readonly (number | null)[]>(() =>
    others.map((l) => l.amount),
  )
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const rest = others.reduce(
    (sum, l, i) => sum + (l.side === own.side ? 1 : -1) * (amounts[i] ?? 0),
    own.amount,
  )
  const now = (): SplitLine[] =>
    [
      { ...main, amount: rest },
      ...others.map((l, i) => ({ ...l, amount: amounts[i] ?? 0 })),
    ].filter((l) => l.amount > 0)

  const save = async () => {
    setTried(true)
    if (rest <= 0 || busy) return
    setBusy(true)
    const ok = await attempt(() => onSave(now()))
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Dialog
      title="前回と同じ科目に分ける"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => onEdit(now())}>
            科目を変える
          </button>
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="split" className="btn btn-primary" disabled={busy}>
            確定
          </button>
        </>
      }
    >
      <form
        id="split"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <p className="picked-row">
          <span className="sub">{monthDay(draft.entryDate)}</span>
          <span className="grow ellipsis" title={draft.description ?? undefined}>
            {draft.description}
          </span>
          <b className="num">{yen(own.amount)}</b>
        </p>
        {uncovered && (
          <Callout kind="warn">
            売掛金の残りより多い入金です。この入金の売上がまだ帳簿に無ければ、先に売上の仕訳を入れてください。
          </Callout>
        )}
        <table className="tbl split-lines">
          <thead>
            <tr>
              <th>科目</th>
              <th className="num">前回</th>
              <th className="num">今回</th>
            </tr>
          </thead>
          <tbody>
            {others.map((l, i) => (
              <tr key={i}>
                <td>
                  <LineName line={l} />
                </td>
                <td className="num muted">{yenText(l.amount)}</td>
                <td>
                  <MoneyInput
                    data-autofocus={i === 0 || undefined}
                    aria-label={`${l.accountName}の額`}
                    value={amounts[i]}
                    onChange={(v) => setAmounts(amounts.map((a, j) => (j === i ? v : a)))}
                  />
                </td>
              </tr>
            ))}
            <tr>
              <td>
                <LineName line={main} />
              </td>
              <td className="num muted">{yenText(main.amount)}</td>
              <td className={rest > 0 ? 'num strong' : 'num strong error-text'} aria-live="polite">
                {yenText(rest)}
              </td>
            </tr>
          </tbody>
        </table>
        {rest <= 0 ? (
          <p className={tried ? 'error-text small' : 'note'}>
            分けた額が、口座の動き（{yen(own.amount)}）を超えています。
          </p>
        ) : (
          <p className="note">
            {others.some((l) => l.accountName === '利子割引料') &&
              '今回の利息は、返済予定表で確かめてください。'}
            {main.accountName}は、残りの額になります。
          </p>
        )}
      </form>
    </Dialog>
  )
}

const LineName = ({ line: l }: { line: SplitLine }) => (
  <>
    {l.accountName}
    {l.subAccountName && <span className="muted"> ／ {l.subAccountName}</span>}
  </>
)
