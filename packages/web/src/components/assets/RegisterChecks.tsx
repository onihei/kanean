import { useState } from 'react'
import type { OpeningShift } from '@kanean/shared'
import {
  api,
  type AssetAccountCheck,
  type AssetCandidate,
  type AssetPostingState,
} from '../../api.js'
import { checkCause, differs, shiftReason, type CheckContext } from '../../lib/assets.js'
import { monthDay } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'
import { YenCol } from '../../ui/cols.js'
import { Icon } from '../../ui/Icon.js'
import { Panel } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, toast } from '../../ui/overlay.js'
import { EntryDrawer } from '../EntryDrawer.js'
import { shiftOpening } from '../opening.js'

/** 台帳に無い購入。経費に入れたままだと、買った年の経費が多すぎることになる。 */
export function Candidates({
  candidates,
  onRegister,
}: {
  candidates: readonly AssetCandidate[]
  onRegister: (candidate: AssetCandidate) => void
}) {
  const [entry, setEntry] = useState<number | null>(null)
  const setNotAsset = async (c: AssetCandidate) => {
    if (!(await attempt(() => api.setNotAsset(c.entryId, true)))) return
    toast('候補から外しました', {
      label: '元に戻す',
      onSelect: () => void attempt(() => api.setNotAsset(c.entryId, false)),
    })
  }
  return (
    <Panel
      title="台帳に入っていない購入"
      note="固定資産なら台帳に追加します。仕訳の科目も固定資産に直ります"
      flush
    >
      <table className="tbl fixed candidates">
        <colgroup>
          <col style={{ width: 70 }} />
          <col />
          <col style={{ width: 128 }} />
          <YenCol least="104px" values={candidates.map((c) => c.amount)} />
          <col style={{ width: 232 }} />
        </colgroup>
        <tbody>
          {candidates.map((c) => (
            <tr key={`${c.entryId}-${c.lineNo}`}>
              <td>{monthDay(c.date)}</td>
              <td title={c.description ?? undefined}>
                <button type="button" className="plain" onClick={() => setEntry(c.entryId)}>
                  {c.description ?? '（摘要なし）'}
                </button>
                {c.kind === 'asset' && (
                  <span className="note-in-cell">台帳に追加するまで、償却されません</span>
                )}
                {c.registered && (
                  <span className="note-in-cell warn-text">
                    台帳の「{c.registered.name}」と同じ金額です。二重に経費になっています
                  </span>
                )}
              </td>
              <td>{c.accountName}</td>
              <td className="num">
                <Money v={c.amount} />
              </td>
              <td className="row-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => void setNotAsset(c)}
                >
                  {c.registered ? '別の物' : '固定資産ではない'}
                </button>{' '}
                {c.registered ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void attempt(
                        () => api.linkAssetPurchase(c.registered!.id, c),
                        '仕訳の科目を固定資産に直しました',
                      )
                    }
                  >
                    科目を直す
                  </button>
                ) : (
                  <button type="button" className="btn btn-sm" onClick={() => onRegister(c)}>
                    台帳に追加
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {entry !== null && <EntryDrawer id={entry} onClose={() => setEntry(null)} />}
    </Panel>
  )
}

/** 帳簿の残高と台帳の突き合わせ。合っていれば一言だけ。 */
export function BooksCheck({
  checks,
  shifts,
  waiting,
  posting,
}: {
  checks: readonly AssetAccountCheck[]
  /** 開始残高を台帳に合わせるために動かす額。 */
  shifts: readonly OpeningShift[]
  /** 台帳に無い購入が残っている。 */
  waiting: boolean
  posting: AssetPostingState
}) {
  const { year, years } = useWorkspace()
  const context: CheckContext = {
    waiting,
    shifts,
    first: years.every((y) => y.year >= year.year),
    doubled: posting.outside.others.length > 0,
  }
  const off = checks.filter(differs).map((c) => ({ ...c, cause: checkCause(c, context) }))
  if (checks.length === 0) return null
  if (off.length === 0) {
    // 償却の仕訳を入れ直すまでは、上の知らせだけにする（「変わりました」と「同じです」を並べない）。
    if (!posting.upToDate && posting.bookedAmount !== null) return null
    const rounding = checks.reduce((sum, c) => sum + Math.abs(c.books - c.register), 0)
    return (
      <p className="books-check">
        <Icon name="ok" size={14} />
        {checks.map((c) => c.accountName).join('・')}の残高は、台帳と同じです
        {rounding > 0 && `（${yen(rounding)}の差は、前の会計ソフトとの端数処理の違いです）`}
      </p>
    )
  }
  // 台帳が空のあいだは、足りないものを上で知らせてある。
  if (checks.every((c) => c.register === 0) && off.every((c) => c.cause.startsWith('上の')))
    return null
  const align = () => {
    const after = checks.flatMap((c) => {
      const shift = shifts.find((s) => s.accountId === c.accountId)
      return shift
        ? [`${c.accountName} ${yen(Math.abs(c.opening.books) + Math.abs(shift.delta))}`]
        : []
    })
    return shiftOpening(shifts, `開始残高を直しました（${after.join('、')}）`)
  }
  const explained = off.some((c) => c.cause !== '')
  return (
    <Panel
      title="帳簿と台帳の差"
      note={`${year.year}年12月31日の残高。${off.length < checks.length ? 'ほかの科目は合っています' : ''}`}
      flush
    >
      <table className="tbl">
        <thead>
          <tr>
            <th>科目</th>
            <th className="num">帳簿の残高</th>
            <th className="num">台帳の合計</th>
            <th className="num">差</th>
            {explained && <th>考えられること</th>}
          </tr>
        </thead>
        <tbody>
          {off.map((c) => (
            <tr key={c.accountId}>
              <td className="nowrap">
                <a
                  className="plain"
                  href={formatHash({ tab: 'assets', ledgerAccountId: c.accountId })}
                  title="元帳を開く"
                >
                  {c.accountName}
                </a>
              </td>
              <td className="num">
                <Money v={c.books} zero="0" />
              </td>
              <td className="num">
                <Money v={c.register} zero="0" />
              </td>
              <td className="num strong">
                <Money v={c.books - c.register} signed />
              </td>
              {explained && <td className="wrap">{c.cause}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {shifts.length > 0 ? (
        <div className="panel-note row">
          <span className="grow">{shiftReason(checks, shifts)}</span>
          <button type="button" className="btn btn-sm" onClick={() => void align()}>
            開始残高を直す
          </button>
        </div>
      ) : (
        off.some((c) => c.opening.register !== 0 && c.opening.books !== c.opening.register) && (
          <p className="panel-note">
            <a href={formatHash({ tab: 'settings', settingsSection: 'opening' })}>開始残高を見る</a>
          </p>
        )
      )}
    </Panel>
  )
}
