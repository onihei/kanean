import { Fragment, useMemo, useState } from 'react'
import {
  api,
  type Account,
  type StatementItemView,
  type SubAccount,
  type TaxCategory,
} from '../../api.js'
import { todayIso } from '../../lib/date.js'
import { matcher, searchTarget } from '../../lib/kana.js'
import { shortTaxLabel } from '../../lib/labels.js'
import { useKept, useQuery } from '../../lib/query.js'
import { formatHash, navigate } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'
import { Empty, Field, Loaded, Seg } from '../../ui/layout.js'
import { attempt, Dialog, Menu } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { SavedField, SavedName } from '../../ui/SavedField.js'
import { StatementItemSelect } from '../StatementItemSelect.js'
import { TaxCategorySelect } from '../TaxCategorySelect.js'
import { AddByName, ListBar, Section, setUsed } from './layout.js'

interface Chart {
  accounts: Account[]
  subAccounts: SubAccount[]
  statementItems: StatementItemView[]
  taxCategories: TaxCategory[]
}

const load = async (): Promise<Chart> => {
  const [accounts, subAccounts, statementItems, taxCategories] = await Promise.all([
    api.accounts(true),
    api.subAccounts(undefined, true),
    api.statementItems(),
    api.taxCategories(),
  ])
  return { accounts, subAccounts, statementItems, taxCategories }
}

const taxIdOf = (chart: Chart, code: 'OUT' | 'PUR_10'): number | null =>
  chart.taxCategories.find((t) => t.code === code)?.id ?? null

type Kind = 'all' | 'assets' | 'funding' | 'income' | 'expense'
const KINDS: readonly { value: Kind; label: string }[] = [
  { value: 'all', label: 'すべて' },
  { value: 'assets', label: '資産' },
  { value: 'funding', label: '負債・資本' },
  { value: 'income', label: '収入' },
  { value: 'expense', label: '経費' },
]
/** 帳票のどの区分に載るかで分ける（値引や期末の在庫のように、区分から差し引く科目もある）。 */
const kindOf = ({ reportType, section }: Account): Kind =>
  reportType === 'PL'
    ? section === '売上' || section === 'その他'
      ? 'income'
      : 'expense'
    : /負債|資本/.test(section)
      ? 'funding'
      : 'assets'

/** 勘定科目と、その下の補助科目。 */
export function AccountsSection() {
  const query = useQuery('chartOfAccounts', null, load, true)
  const [adding, setAdding] = useState(false)
  return (
    <Section
      title="勘定科目"
      lead="行を押すと、ふだん使う税区分や補助科目を決められます。"
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          勘定科目を追加
        </button>
      }
    >
      <Loaded query={query}>
        {(chart) => (
          <>
            <Accounts chart={chart} />
            {adding && <AddAccount chart={chart} onClose={() => setAdding(false)} />}
          </>
        )}
      </Loaded>
    </Section>
  )
}

function Accounts({ chart }: { chart: Chart }) {
  const [q, setQ] = useKept('settings/accounts/q', '')
  const [all, setAll] = useKept('settings/accounts/all', false)
  const [kind, setKind] = useKept<Kind>('settings/accounts/kind', 'all')
  const [openId, setOpenId] = useState<number | null>(null)
  const subsOf = useMemo(
    () => Map.groupBy(chart.subAccounts, (s) => s.accountId),
    [chart.subAccounts],
  )
  const taxLabels = useMemo(
    () => new Map(chart.taxCategories.map((t) => [t.id, shortTaxLabel(t.label)])),
    [chart.taxCategories],
  )
  const outside = taxIdOf(chart, 'OUT')
  const hit = matcher(q)
  const shown = chart.accounts.filter(
    (a) =>
      (kind === 'all' || kindOf(a) === kind) &&
      (all || a.isActive) &&
      hit(
        searchTarget(
          a.name,
          a.searchKey,
          a.statementItem,
          ...(subsOf.get(a.id) ?? []).map((s) => s.name),
        ),
      ),
  )
  const opened = chart.accounts.find((a) => a.id === openId)
  return (
    <div>
      <ListBar
        q={q}
        onSearch={setQ}
        placeholder="科目・補助科目の名前"
        all={all}
        onAll={setAll}
        unused={chart.accounts.filter((a) => !a.isActive).length}
      >
        <Seg label="科目の種類" value={kind} options={KINDS} onChange={setKind} />
      </ListBar>
      {shown.length === 0 ? (
        <Empty icon="ledger" title="当てはまる科目はありません" />
      ) : (
        <div className="tbl-wrap sticky-head">
          <table className="tbl fixed">
            <colgroup>
              <col style={{ width: 176 }} />
              <col style={{ width: 150 }} />
              <col />
              <col style={{ width: 84 }} />
            </colgroup>
            <thead>
              <tr>
                <th>科目</th>
                <th>既定の税区分</th>
                <th>補助科目</th>
                <th className="num">明細の数</th>
              </tr>
            </thead>
            <tbody>
              {[...Map.groupBy(shown, (a) => a.category)].map(([category, accounts]) => (
                <Fragment key={category}>
                  <tr className="group">
                    <td colSpan={4}>{category}</td>
                  </tr>
                  {accounts.map((a) => {
                    const subs = (subsOf.get(a.id) ?? []).filter((s) => s.isActive)
                    return (
                      <tr
                        key={a.id}
                        className={a.isActive ? 'clickable' : 'clickable inactive'}
                        onClick={() => setOpenId(a.id)}
                      >
                        <td title={a.name}>
                          <button type="button" className="plain">
                            {a.name}
                          </button>
                        </td>
                        <td>
                          {a.defaultTaxCategoryId !== null && a.defaultTaxCategoryId !== outside
                            ? taxLabels.get(a.defaultTaxCategoryId)
                            : a.reportType === 'PL' && <span className="muted">対象外</span>}
                        </td>
                        <td className="sub" title={subs.map((s) => s.name).join('、')}>
                          {subs.map((s) => s.name).join('、')}
                        </td>
                        <td className="num">
                          {a.usedCount > 0 ? (
                            a.usedCount.toLocaleString()
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {opened && (
        <AccountDrawer
          key={opened.id}
          chart={chart}
          account={opened}
          subAccounts={subsOf.get(opened.id) ?? []}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  )
}

function AccountDrawer({
  chart,
  account: a,
  subAccounts,
  onClose,
}: {
  chart: Chart
  account: Account
  subAccounts: readonly SubAccount[]
  onClose: () => void
}) {
  const today = todayIso()
  /** 1か所だけ直す。ほかの値は、いまの値のまま送る。 */
  const patch = (p: {
    name?: string
    searchKey?: string
    statementItemId?: number
    defaultTaxCategoryId?: number | null
  }) => api.updateAccount(a.id, { name: a.name, ...p })
  return (
    <Dialog
      variant="drawer"
      title={a.name}
      onClose={onClose}
      foot={
        <>
          <a className="btn" href={formatHash({ tab: 'ledger', ledgerAccountId: a.id })}>
            元帳を見る
          </a>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void setUsed(a.name, !a.isActive, (active) => api.setAccountActive(a.id, active))
            }
          >
            {a.isActive ? 'この科目を使わない' : 'この科目を使う'}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="grid-2">
          {!a.isSystem && (
            <SavedField
              label="名前"
              value={a.name}
              onSave={async (name) => {
                await patch({ name })
                return name.trim()
              }}
            />
          )}
          <SavedField
            label="読み"
            value={a.searchKey}
            hint="科目を探すときに使います。空白で区切って複数書けます"
            onSave={async (searchKey) => {
              await patch({ searchKey })
              return searchKey.trim()
            }}
          />
          <Field label="既定の税区分" hint="仕訳でこの科目を選ぶと、最初にこれが入ります">
            <TaxCategorySelect
              date={today}
              account={{ accountId: a.id, subAccountId: null }}
              value={a.defaultTaxCategoryId ?? taxIdOf(chart, 'OUT')}
              onChange={(defaultTaxCategoryId) =>
                void attempt(() => patch({ defaultTaxCategoryId }))
              }
            />
          </Field>
          {a.isSystem || a.closedYear !== null ? (
            <Field
              label="決算書の科目"
              hint={
                a.isSystem
                  ? undefined
                  : `締めた${a.closedYear}年度の決算書が変わってしまうので、もう変えられません。別の科目を作って使ってください`
              }
            >
              <span className="control fixed-value">{a.statementItem}</span>
            </Field>
          ) : (
            <Field label="決算書の科目">
              <StatementItemSelect
                items={chart.statementItems}
                value={a.statementItemId}
                onChange={(statementItemId) =>
                  void attempt(() => patch({ statementItemId: statementItemId! }))
                }
              />
            </Field>
          )}
        </div>
        {!a.isActive && (
          <p className="small muted">
            いまは仕訳の候補に出ません。これまでの仕訳と集計はそのままです。
          </p>
        )}
        <SubAccounts accountId={a.id} subAccounts={subAccounts} />
      </div>
    </Dialog>
  )
}

function SubAccounts({
  accountId,
  subAccounts,
}: {
  accountId: number
  subAccounts: readonly SubAccount[]
}) {
  const today = todayIso()
  return (
    <section>
      <h3>補助科目</h3>
      <p className="small muted">
        口座・取引先・店など、この科目の内訳を分けて見たいときに作ります。
      </p>
      {subAccounts.length > 0 && (
        <table className="plain-table sub-accounts">
          <thead>
            <tr>
              <th>名前</th>
              <th>既定の税区分</th>
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {subAccounts.map((s) => (
              <tr key={s.id} className={s.isActive ? undefined : 'muted'}>
                <td>
                  <SavedName
                    value={s.name}
                    label={`${s.name}の名前`}
                    onSave={(to) => api.updateSubAccount(s.id, { name: to })}
                  />
                  {s.linkedAccountRef && <span className="small muted">取込の口座</span>}
                </td>
                <td>
                  <TaxCategorySelect
                    className="quiet"
                    aria-label={`${s.name}の税区分`}
                    date={today}
                    account={{ accountId, subAccountId: s.id }}
                    emptyLabel="科目と同じ"
                    value={s.defaultTaxCategoryId}
                    onChange={(defaultTaxCategoryId) =>
                      void attempt(() => api.updateSubAccount(s.id, { defaultTaxCategoryId }))
                    }
                  />
                </td>
                <td className="num">
                  <Menu
                    button={<Icon name="more" />}
                    className="btn btn-icon btn-sm btn-ghost"
                    label={`${s.name}の操作`}
                    align="right"
                    items={[
                      {
                        label: '補助元帳を見る',
                        icon: 'ledger',
                        onSelect: () =>
                          navigate({
                            tab: 'ledger',
                            ledgerAccountId: accountId,
                            ledgerSubId: s.id,
                          }),
                      },
                      {
                        label: s.isActive ? 'この補助科目を使わない' : 'この補助科目を使う',
                        onSelect: () =>
                          void setUsed(s.name, !s.isActive, (active) =>
                            api.setSubAccountActive(s.id, active),
                          ),
                      },
                    ]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <AddByName what="補助科目" onAdd={(name) => api.createSubAccount({ accountId, name })} />
    </section>
  )
}

function AddAccount({ chart, onClose }: { chart: Chart; onClose: () => void }) {
  const [name, setName] = useState('')
  const [searchKey, setSearchKey] = useState('')
  const [itemId, setItemId] = useState<number | null>(null)
  const [chosenTaxId, setTaxId] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  // 選ぶまでは、同じところに載る標準の科目に合わせる。
  const sibling = chart.accounts.find((a) => a.statementItemId === itemId && a.isSystem)
  const taxId =
    chosenTaxId ??
    (itemId !== null
      ? (sibling?.defaultTaxCategoryId ?? taxIdOf(chart, 'OUT'))
      : taxIdOf(chart, 'PUR_10'))
  const problems = useProblems({ name: !name.trim() && '名前を入れてください' })
  const save = async () => {
    if (problems.stop()) return
    setBusy(true)
    const ok = await attempt(
      () =>
        api.createAccount({
          name,
          searchKey,
          statementItemId: itemId,
          defaultTaxCategoryId: taxId,
        }),
      `「${name.trim()}」を追加しました`,
    )
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <Dialog
      title="勘定科目を追加"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="account" className="btn btn-primary" disabled={busy}>
            追加
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="account"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Field label="名前" error={problems.of('name')}>
          <input
            data-autofocus
            value={name}
            placeholder="例 新聞図書費"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="読み" hint="科目を探すときに使います">
          <input
            value={searchKey}
            placeholder="しんぶんとしょひ"
            onChange={(e) => setSearchKey(e.target.value)}
          />
        </Field>
        <Field
          label="決算書のどこに載せるか"
          hint={
            itemId !== null
              ? '選んだ科目に合算して載ります'
              : '決算書の経費には空欄の行が6つあります。7つ目からは「雑費」に合算して載ります'
          }
        >
          <StatementItemSelect
            items={chart.statementItems}
            orBlank
            value={itemId}
            onChange={setItemId}
          />
        </Field>
        <Field label="既定の税区分">
          <TaxCategorySelect date={todayIso()} value={taxId} onChange={setTaxId} />
        </Field>
      </form>
    </Dialog>
  )
}
