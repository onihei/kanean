import { PARTNER_ACCOUNTS } from '@kanean/shared'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type Counterparty, type OpeningBalancesResponse } from '../../api.js'
import { CounterpartyDialog } from '../CounterpartyDialog.js'
import { giveToSub, shiftOpening } from '../opening.js'
import { yen } from '../../lib/format.js'
import { searchTarget } from '../../lib/kana.js'
import { accountKey, parseAccountKey, useMasters } from '../../lib/masters.js'
import {
  openingAccounts,
  sideOf,
  sideTotal,
  toSide,
  unsplitBanks,
  type OpeningAccount,
  type OpeningRow,
  type OpeningSide,
} from '../../lib/opening.js'
import { useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'
import { Combo, SavedMoney, type ComboOption } from '../../ui/inputs.js'
import { Callout, Loaded } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, toast } from '../../ui/overlay.js'
import { Section } from './layout.js'

const CAPITAL = '元入金'
/** 取引先ごとに分ける科目。まだ補助科目が無い取引先も、ここから選べる。 */
const BY_CUSTOMER: readonly string[] = PARTNER_ACCOUNTS

const withBalance = (a: OpeningAccount): OpeningAccount[] => {
  const rows = a.rows.filter((r) => r.amount)
  return rows.length > 0 ? [{ ...a, rows }] : []
}

/** 開始残高。決算書の貸借対照表と同じく、左に資産、右に負債と元入金を並べる。 */
export function OpeningSection() {
  const { year, years, readOnly } = useWorkspace()
  const query = useQuery('openingBalances', null, api.openingBalances)
  const previous = years.find((y) => y.year === year.year - 1)
  /** どうやって入れるか。前の年度が開いているうちは自動で作るので、別に知らせる。 */
  const how =
    readOnly || previous?.status === 'open'
      ? ''
      : previous
        ? `${previous.year}年度を締めたときの残高を引き継いでいるので、ふつうは直しません。`
        : `前の年の決算書（貸借対照表）の「期末」の額を写します。${year.year}年に始めた事業なら、始めたときに用意したお金を預金と元入金に入れます。`
  return (
    <Section title="開始残高" lead={`${year.year}年1月1日の残高です。${how}`}>
      <Loaded query={query}>{(data) => <Opening data={data} />}</Loaded>
    </Section>
  )
}

function Opening({ data }: { data: OpeningBalancesResponse }) {
  const { years, year, readOnly } = useWorkspace()
  const fixed = readOnly || data.provisional
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set())
  // 見るだけのときは、残高のある行だけを並べる。
  const accounts = openingAccounts(data, added).flatMap((a) => (fixed ? withBalance(a) : a))
  const assets = sideTotal(accounts, 'assets')
  const funding = sideTotal(accounts, 'funding')
  const difference = assets - funding
  const add = (key: string) => setAdded((keys) => new Set(keys).add(key))
  const save = (row: OpeningRow, amount: number | null) => {
    add(row.key) // 空に戻しても、打っている欄が消えないように
    const { accountId, subAccountId, balance } = row
    if (!amount) return attempt(async () => balance && api.deleteOpeningBalance(balance.id))
    const { account, rows } = accounts.find((a) => a.account.id === accountId)!
    // 補助科目なしの残高があるのに口座の額を入れたら、同じお金を分けている。足すと二重になるので、そこから移す。
    const unsplit =
      subAccountId !== null && !balance
        ? (rows.find((r) => r.subAccountId === null)?.amount ?? 0)
        : 0
    if (
      subAccountId !== null &&
      (unsplit === amount || (difference === 0 && amount > 0 && amount < unsplit))
    ) {
      return shiftOpening(
        giveToSub(accountId, subAccountId, account.normalBalance === 'debit' ? amount : -amount),
        `補助科目なしの${yen(amount)}を、${row.label}に移しました`,
      )
    }
    return attempt(() =>
      api.upsertOpeningBalance({
        accountId,
        subAccountId,
        ...toSide(amount, account.normalBalance),
      }),
    )
  }
  const capital = accounts.find((a) => a.account.name === CAPITAL)?.rows[0]
  const previous = years.find((y) => y.year === year.year - 1)
  const part = (side: OpeningSide) => (
    <Part
      key={side}
      side={side}
      total={side === 'assets' ? assets : funding}
      accounts={accounts.filter((a) => sideOf(a.account) === side)}
      data={data}
      fixed={fixed}
      onSave={save}
      onAdd={add}
    />
  )
  return (
    <>
      {data.provisional && previous && (
        <Callout
          actions={
            <a
              href={formatHash({
                tab: 'settings',
                settingsSection: 'opening',
                year: previous.year,
              })}
            >
              {previous.year}年度の開始残高
            </a>
          }
        >
          {previous.year}年度を締めるまでは、{previous.year}
          年度の残高から自動で作っています。違っていたら、{previous.year}
          年度の仕訳か開始残高を直してください。
        </Callout>
      )}
      <div className="opening">
        {part('assets')}
        {part('funding')}
      </div>
      {!fixed &&
        unsplitBanks(data, accounts).map(({ account, amount, to }) => (
          <Callout
            key={account.id}
            kind="warn"
            actions={
              to && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    void shiftOpening(
                      giveToSub(account.id, to.id, amount),
                      `${account.name}の${yen(amount)}を、${to.name}に移しました`,
                    )
                  }
                >
                  {to.name}に移す
                </button>
              )
            }
          >
            {account.name}の{yen(amount)}が、どの口座のものか決まっていません。
            {to
              ? 'このままだと、口座の残高が明細と合いません。'
              : '口座の欄に額を入れると、ここから移します。'}
          </Callout>
        ))}
      {difference === 0 ? (
        assets !== 0 && !fixed && <Callout kind="ok">左右の合計が一致しています。</Callout>
      ) : (
        <Callout
          kind="warn"
          actions={
            !fixed &&
            capital && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void save(capital, (capital.amount ?? 0) + difference)}
              >
                元入金を{yen((capital.amount ?? 0) + difference)}にする
              </button>
            )
          }
        >
          左右の合計が{yen(Math.abs(difference))}違います。元入金は、資産から負債を引いた残りです。
        </Callout>
      )}
      {!fixed && (
        <p className="small muted">
          元入金に入れるのは、前の年の決算書の「元入金」に「青色申告特別控除前の所得金額」と「事業主借」を足し、「事業主貸」を引いた額です。ほかの残高がすべて合っていれば、資産から負債を引いた額と同じになります。
        </p>
      )}
    </>
  )
}

function Part({
  side,
  total,
  accounts,
  data,
  fixed,
  onSave,
  onAdd,
}: {
  side: OpeningSide
  total: number
  accounts: readonly OpeningAccount[]
  data: OpeningBalancesResponse
  fixed: boolean
  onSave: (row: OpeningRow, amount: number | null) => Promise<boolean>
  onAdd: (key: string) => void
}) {
  // 欄を足したら、その欄へ移る。
  const box = useRef<HTMLElement>(null)
  const [focus, setFocus] = useState<string | null>(null)
  useEffect(() => {
    const input = focus && box.current?.querySelector<HTMLInputElement>(`[data-key="${focus}"]`)
    if (!input) return
    input.focus()
    setFocus(null)
  }, [focus, accounts])
  const input = (row: OpeningRow, label: string) =>
    fixed ? (
      <Money v={row.amount ?? 0} />
    ) : (
      <SavedMoney
        aria-label={`${label}の残高`}
        data-key={row.key}
        negative
        value={row.amount}
        onSave={(amount) => onSave(row, amount)}
      />
    )
  return (
    <section className="panel" ref={box}>
      <table className="plain-table opening-table">
        <thead>
          <tr>
            <th colSpan={2}>{side === 'assets' ? '資産' : '負債と元入金'}</th>
          </tr>
        </thead>
        <tbody>
          {accounts.flatMap(({ account, contra, rows, total: sum }) => {
            const name = (
              <>
                {account.name}
                {contra && <span className="muted small">（引く）</span>}
              </>
            )
            if (rows.length === 1 && rows[0].subAccountId === null) {
              return [
                <tr key={account.id}>
                  <th>{name}</th>
                  <td className="num">{input(rows[0], account.name)}</td>
                </tr>,
              ]
            }
            return [
              <tr key={account.id}>
                <th>{name}</th>
                <td className="num sub">
                  <Money v={sum} zero="" />
                </td>
              </tr>,
              ...rows.map((r) => (
                <tr key={`${account.id} ${r.key}`} className="subitem">
                  <th title={r.label}>{r.label}</th>
                  <td className="num">{input(r, `${account.name} ${r.label}`)}</td>
                </tr>
              )),
            ]
          })}
          {!fixed && (
            <tr>
              <td colSpan={2} className="add">
                <AddRow
                  side={side}
                  data={data}
                  shown={new Set(accounts.flatMap((a) => a.rows.map((r) => r.key)))}
                  onAdd={(key) => {
                    onAdd(key)
                    setFocus(key)
                  }}
                />
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <th>合計</th>
            <td className="num">
              <Money v={total} />
            </td>
          </tr>
        </tfoot>
      </table>
    </section>
  )
}

/** 欄の出ていない科目・補助科目・取引先を足す。 */
function AddRow({
  side,
  data,
  shown,
  onAdd,
}: {
  side: OpeningSide
  data: OpeningBalancesResponse
  shown: ReadonlySet<string>
  onAdd: (key: string) => void
}) {
  const { counterparties, accounts: masters } = useMasters()
  /** 取引先に追加する名前。 */
  const [adding, setAdding] = useState<string | null>(null)
  const options = useMemo<ComboOption[]>(() => {
    const subsOf = Map.groupBy(data.subAccounts, (s) => s.accountId)
    const reading = new Map(masters.map((a) => [a.id, a.searchKey]))
    return data.accounts
      .filter((a) => sideOf(a) === side)
      .flatMap((a) => {
        const subs = subsOf.get(a.id) ?? []
        const customers = BY_CUSTOMER.includes(a.name)
          ? counterparties.filter((c: Counterparty) => !subs.some((s) => s.name === c.name))
          : []
        return [
          {
            key: accountKey({ accountId: a.id, subAccountId: null }),
            label: a.name,
            search: searchTarget(a.name, reading.get(a.id)),
          },
          ...subs.map((s) => ({
            key: accountKey({ accountId: a.id, subAccountId: s.id }),
            label: `${a.name} ／ ${s.name}`,
            search: searchTarget(a.name, reading.get(a.id), s.name),
          })),
          ...customers.map((c) => ({
            key: `${a.id}/取引先/${c.id}`,
            label: `${a.name} ／ ${c.name}`,
            search: searchTarget(a.name, reading.get(a.id), c.name, c.nameKana),
          })),
        ]
      })
  }, [side, data, masters, counterparties])
  const choose = async (key: string | null) => {
    if (key === null) return
    const [accountId, kind, counterpartyId] = key.split('/')
    if (kind !== '取引先') return onAdd(accountKey(parseAccountKey(key)))
    let subAccountId = 0
    if (
      await attempt(
        async () =>
          (subAccountId = await api.linkCounterpartySubAccount({
            accountId: Number(accountId),
            counterpartyId: Number(counterpartyId),
          })),
      )
    ) {
      onAdd(accountKey({ accountId: Number(accountId), subAccountId }))
    }
  }
  // 資産の側で取引先ごとに分けるのは売掛金だけ。負債の側は買掛金か未払金かが分からないので、追加したあとに選んでもらう。
  const receivable =
    side === 'assets' &&
    data.accounts.find((a) => BY_CUSTOMER.includes(a.name) && sideOf(a) === side)
  return (
    <>
      <Combo
        aria-label={`${side === 'assets' ? '資産' : '負債・資本'}の科目を足す`}
        placeholder="ほかの科目・取引先を足す"
        value={null}
        options={options.filter((o) => !shown.has(o.key))}
        create={{ label: '取引先に追加', onSelect: setAdding }}
        onChange={(key) => void choose(key)}
      />
      {adding !== null && (
        <CounterpartyDialog
          name={adding}
          onSaved={(id) =>
            receivable
              ? void choose(`${receivable.id}/取引先/${id}`)
              : toast('取引先に追加しました。もう一度名前を入れて、買掛金か未払金を選んでください')
          }
          onClose={() => setAdding(null)}
        />
      )}
    </>
  )
}
