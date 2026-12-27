import type { OutsideDepreciation } from '@kanean/shared'
import type { ReactNode } from 'react'
import { api, type AssetPostingState } from '../../api.js'
import { todayIso } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { useMasters } from '../../lib/masters.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash, ledgerRoute } from '../../nav/route.js'
import { Callout } from '../../ui/layout.js'
import { ask, attempt } from '../../ui/overlay.js'

/** 期末の償却の仕訳が、いまの台帳どおりに入っているか。disposed は、手放した日の仕訳に入れた償却費（期末の仕訳には入らない）。 */
export function DepreciationBooking({
  state,
  disposed,
}: {
  state: AssetPostingState
  disposed: number
}) {
  const { matched, others } = state.outside
  const undecided = others.length > 0 && state.bookedAmount === null
  return (
    <>
      {state.skipped.map((s) => (
        <Callout
          key={s.assetId}
          kind="warn"
          actions={
            <a
              className="btn btn-sm"
              href={formatHash({ tab: 'assets', assetScheduleId: s.assetId })}
            >
              見る
            </a>
          }
        >
          「{s.name}」は仕訳にできません。{s.reason}。
        </Callout>
      ))}
      {matched.count > 0 && (
        <Callout kind="ok">
          もう入っている減価償却費の仕訳（{yen(matched.amount)}）は、台帳の計算と同じ額です。
          {state.count === 0 && '入れ直す必要はありません。'}
        </Callout>
      )}
      {!undecided && <Own state={state} disposed={disposed} />}
      {others.length > 0 && <Outside state={state} others={others} />}
    </>
  )
}

/** 台帳から入れる（入れた）償却の仕訳。 */
function Own({
  state: { count, amount, bookedAmount, upToDate },
  disposed,
}: {
  state: AssetPostingState
  disposed: number
}) {
  const { readOnly, year } = useWorkspace()
  const account = useMasters().accounts.find((a) => a.name === '減価償却費')
  const rest = disposed > 0 && `手放した物の${yen(disposed)}は、手放した日の仕訳に入っています。`
  const post = (label: string) =>
    !readOnly && (
      <button
        type="button"
        className="btn btn-sm btn-primary"
        onClick={() => void attempt(() => api.postDepreciation(), '減価償却の仕訳を入れました')}
      >
        {label}
      </button>
    )
  if (!upToDate && bookedAmount === null) {
    return (
      <Callout kind="info" actions={post('仕訳を入れる')}>
        12月31日の日付で、{count}件・{yen(amount)}を経費に入れます。
        {todayIso() <= year.endDate &&
          '年内に買う物がそろってから入れます（あとから入れ直せます）。'}
        {rest}
      </Callout>
    )
  }
  if (!upToDate) {
    return (
      <Callout kind="warn" actions={post('入れ直す')}>
        {bookedAmount === amount
          ? `いま入っている仕訳の科目が、台帳の計算と違います（経費の${yen(amount)}は変わりません）。`
          : `台帳が変わりました。いま入っている仕訳は${yen(bookedAmount!)}、計算し直すと${yen(amount)}です。`}
      </Callout>
    )
  }
  if (count === 0) return null
  return (
    <Callout
      kind="ok"
      actions={
        <>
          {!readOnly && (
            <button
              type="button"
              className="btn-link quiet muted small"
              onClick={() => void attempt(api.cancelDepreciation, '減価償却の仕訳を取り消しました')}
            >
              取り消す
            </button>
          )}
          {account && (
            <a
              className="btn btn-sm"
              href={formatHash(
                ledgerRoute('assets', { accountId: account.id, subAccountId: null }),
              )}
            >
              仕訳を見る
            </a>
          )}
        </>
      }
    >
      {year.year}年12月31日の仕訳で、{yen(amount)}を経費に入れてあります。{rest}
    </Callout>
  )
}

/** 台帳の計算に当てはまらない償却の仕訳が、ほかに入っているとき。二重に経費にしないように、どうするかを選んでもらう。 */
function Outside({
  state: { count, amount, bookedAmount },
  others,
}: {
  state: AssetPostingState
  others: readonly OutsideDepreciation[]
}) {
  const { readOnly, year } = useWorkspace()
  const { accounts } = useMasters()
  const total = others.reduce((sum, e) => sum + e.amount, 0)
  const account = accounts.find((a) => a.name === '減価償却費')
  const found = `${others.length}件・${yen(total)}`
  const see = account && (
    <a
      className="btn btn-sm"
      href={formatHash(ledgerRoute('assets', { accountId: account.id, subAccountId: null }))}
    >
      仕訳を見る
    </a>
  )
  const show = (kind: 'info' | 'warn', text: ReactNode, buttons?: ReactNode) => (
    <Callout
      kind={kind}
      actions={
        <>
          {see}
          {!readOnly && buttons}
        </>
      }
    >
      {text}
    </Callout>
  )

  if (bookedAmount !== null) {
    return show(
      'warn',
      `台帳から入れた仕訳（${yen(bookedAmount)}）のほかに、減価償却費の仕訳が${found}あります。同じ資産の分なら、二重に経費になっています。`,
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => void attempt(api.cancelDepreciation, '台帳から入れた仕訳を取り消しました')}
      >
        台帳の分を取り消す
      </button>,
    )
  }
  if (count === 0)
    return show(
      'info',
      `減価償却費の仕訳が${found}入っています。そのもとになった資産を台帳に追加すると、決算書の「減価償却費の計算」に載ります。`,
    )
  if (year.filedElsewhere) {
    return show(
      'warn',
      `前の会計ソフトで入れた減価償却費（${yen(total)}）と、台帳の計算（${yen(amount)}）が違います。申告した額はそのままにして、台帳の取得日・耐用年数・事業で使う割合を、前の会計ソフトの台帳と見比べてください。`,
    )
  }

  const replace = async () => {
    const { ok } = await ask({
      title: '台帳の計算に入れ替えますか？',
      body: `いま入っている減価償却費の仕訳（${found}）を消して、台帳から計算した${yen(amount)}を入れます。消した仕訳は、変更の記録に残ります。`,
      okLabel: '入れ替える',
      careful: true,
    })
    if (ok) await attempt(() => api.postDepreciation('replace'), '台帳の計算に入れ替えました')
  }
  const keep = async () => {
    const { ok } = await ask({
      title: 'どちらも経費に入れますか？',
      body: `${year.year}年の減価償却費は、${yen(total)}と${yen(amount)}を合わせて${yen(total + amount)}になります。いま入っている仕訳が、台帳に無い資産の分のときに選びます。`,
      okLabel: 'どちらも入れる',
      careful: true,
    })
    if (ok) await attempt(() => api.postDepreciation('keep'), '減価償却の仕訳を入れました')
  }
  return show(
    'warn',
    `台帳から作ったのではない減価償却費の仕訳が、${found}あります。台帳の計算（${count}件・${yen(amount)}）と額が違うので、両方を入れると二重になるかもしれません。`,
    <>
      <button type="button" className="btn btn-sm" onClick={() => void keep()}>
        どちらも入れる
      </button>
      {others.every((e) => e.only) && (
        <button type="button" className="btn btn-sm btn-primary" onClick={() => void replace()}>
          台帳の計算に入れ替える
        </button>
      )}
    </>,
  )
}
