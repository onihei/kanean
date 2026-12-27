import { Fragment } from 'react'
import { pairLines } from '../lib/entry.js'
import { Money } from '../ui/Money.js'

interface PlannedLine {
  side: 'debit' | 'credit'
  accountName: string
  subAccountName?: string | null
  amount: number
}

/** これから入る仕訳。記録する前に、借方と貸方を見せる。 */
export function PlannedSlip({
  description,
  lines,
}: {
  description: string
  lines: readonly PlannedLine[]
}) {
  const side = (line: PlannedLine | undefined) =>
    line && (
      <div className="row between">
        <span>
          {line.accountName}
          {line.subAccountName && <span className="muted"> ／ {line.subAccountName}</span>}
        </span>
        <Money v={line.amount} />
      </div>
    )
  return (
    <div className="planned-entry">
      <p className="small sub">{description}</p>
      <div className="slip">
        {pairLines(lines).map(({ debit, credit }, i) => (
          <Fragment key={i}>
            <div>{side(debit)}</div>
            <div>{side(credit)}</div>
          </Fragment>
        ))}
      </div>
    </div>
  )
}
