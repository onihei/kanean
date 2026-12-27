import { useState } from 'react'
import { api, type AssetCandidate, type AssetRegister, type FixedAssetView } from '../../api.js'
import { canDispose, isPast, methodText, statusOf } from '../../lib/assets.js'
import { slashDate } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { useKept, useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash, navigate } from '../../nav/route.js'
import { YenCol } from '../../ui/cols.js'
import { Icon } from '../../ui/Icon.js'
import { Kpi } from '../../ui/Kpi.js'
import { Empty, Loaded, Page } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { Menu } from '../../ui/overlay.js'
import { PrintButton } from '../../ui/print.js'
import { CsvButton } from '../CsvButton.js'
import { AssetDialog } from './AssetDialog.js'
import { AssetRules } from './AssetRules.js'
import { DepreciationBooking } from './DepreciationBooking.js'
import { DisposalDialog } from './DisposalDialog.js'
import { BooksCheck, Candidates } from './RegisterChecks.js'
import { removeAsset } from './removeAsset.js'

type Opened =
  { kind: 'new'; purchase?: AssetCandidate } | { kind: 'edit' | 'dispose'; asset: FixedAssetView }

/** 固定資産台帳。 */
export function AssetList() {
  const { year, readOnly } = useWorkspace()
  const query = useQuery('assetRegister', null, api.assetRegister)
  const [opened, setOpened] = useState<Opened | null>(null)
  const close = () => setOpened(null)
  return (
    <Page
      title="固定資産"
      paperTitle="固定資産台帳"
      lead="10万円以上で長く使う物の台帳です。買った年にまとめてではなく、使う年数に分けて経費にします。"
      actions={
        <>
          {!!query.data?.assets.length && (
            <>
              <CsvButton
                path="/api/reports/fixed-assets.csv"
                filename={`固定資産台帳_${year.year}.csv`}
              />
              <PrintButton />
            </>
          )}
          {!readOnly && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setOpened({ kind: 'new' })}
            >
              <Icon name="plus" />
              固定資産を追加
            </button>
          )}
        </>
      }
    >
      <Loaded query={query}>
        {(register) => register && <Register register={register} onOpen={setOpened} />}
      </Loaded>
      {opened?.kind === 'new' && <AssetDialog purchase={opened.purchase} onClose={close} />}
      {opened?.kind === 'edit' && <AssetDialog asset={opened.asset} onClose={close} />}
      {opened?.kind === 'dispose' && <DisposalDialog asset={opened.asset} onClose={close} />}
    </Page>
  )
}

function Register({
  register: { year, assets, posting, minorSpecial, checks, openingShifts, candidates },
  onOpen,
}: {
  register: AssetRegister
  onOpen: (opened: Opened) => void
}) {
  const { readOnly } = useWorkspace()
  const [all, setAll] = useKept('assets/all', false)
  const past = assets.filter((a) => isPast(a, year))
  const present = assets.filter((a) => !isPast(a, year))
  const shown = all ? assets : present
  const sum = (of: (a: FixedAssetView) => number) => present.reduce((total, a) => total + of(a), 0)
  const household = sum((a) => a.current?.householdAmount ?? 0)

  return (
    <div className="stack">
      {present.length > 0 && (
        <div className={minorSpecial ? 'kpis three' : 'kpis two'}>
          <Kpi
            label={`${year}年の減価償却費（経費になる額）`}
            value={sum((a) => a.current?.businessAmount ?? 0)}
          >
            {household > 0
              ? `家事で使う分の${yen(household)}を除いた額`
              : `償却している物は${present.filter((a) => a.current).length}件`}
          </Kpi>
          <Kpi label="年末の帳簿価額" value={sum((a) => a.bookValue)}>
            {`取得価額は合わせて${yen(sum((a) => (a.disposal ? 0 : a.acquisitionCost)))}`}
          </Kpi>
          {minorSpecial && (
            <Kpi label="少額特例で経費にした額" value={minorSpecial.used}>
              {`1年に${yen(minorSpecial.cap)}まで（残り${yen(Math.max(0, minorSpecial.cap - minorSpecial.used))}）`}
            </Kpi>
          )}
        </div>
      )}
      <DepreciationBooking
        state={posting}
        disposed={sum((a) =>
          a.disposal && a.depreciationMethod !== 'lump_sum' ? (a.current?.businessAmount ?? 0) : 0,
        )}
      />
      {candidates.length > 0 && !readOnly && (
        <div className="screen-only">
          <Candidates
            candidates={candidates}
            onRegister={(purchase) => onOpen({ kind: 'new', purchase })}
          />
        </div>
      )}
      {assets.length === 0 ? (
        <Empty icon="asset" title="固定資産はまだありません">
          <p>パソコン・車・機械・ソフトウェアなど、高くて長く使う物を買ったら台帳に追加します。</p>
          <AssetRules />
        </Empty>
      ) : (
        <div>
          {past.length > 0 && (
            <div className="toolbar">
              <span className="spacer" />
              <label className="check">
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
                前の年までに手放した資産も出す（{past.length}）
              </label>
            </div>
          )}
          <AssetTable year={year} assets={shown} onOpen={onOpen} />
        </div>
      )}
      <BooksCheck
        checks={checks}
        shifts={openingShifts}
        waiting={candidates.length > 0}
        posting={posting}
      />
    </div>
  )
}

function AssetTable({
  year,
  assets,
  onOpen,
}: {
  year: number
  assets: readonly FixedAssetView[]
  onOpen: (opened: Opened) => void
}) {
  const { readOnly } = useWorkspace()
  const sum = (of: (a: FixedAssetView) => number): number => assets.reduce((t, a) => t + of(a), 0)
  const total = (of: (a: FixedAssetView) => number) => <Money v={sum(of)} zero="0" />
  /** 列に並ぶ額（合計も含む）。 */
  const amounts = (of: (a: FixedAssetView) => number): number[] => [...assets.map(of), sum(of)]
  return (
    <div className="tbl-wrap sticky-head">
      <table className="tbl fixed assets">
        <colgroup>
          <col />
          <col className="date" />
          <YenCol values={amounts((a) => a.acquisitionCost)} />
          <col style={{ width: 96 }} />
          <YenCol least="112px" values={amounts((a) => a.current?.depreciationAmount ?? 0)} />
          <col style={{ width: 68 }} />
          <YenCol values={amounts((a) => a.current?.businessAmount ?? 0)} />
          <YenCol values={amounts((a) => a.bookValue)} />
          <col className="menu" />
        </colgroup>
        <thead>
          <tr>
            <th>名称と科目</th>
            <th>取得日</th>
            <th className="num">取得価額</th>
            <th>償却のしかた</th>
            <th className="num">{year}年の償却費</th>
            <th className="num wrap">事業で使う割合</th>
            <th className="num">経費になる額</th>
            <th className="num wrap">年末の帳簿価額</th>
            <th aria-label="操作" />
          </tr>
        </thead>
        <tbody>
          {assets.map((a) => {
            const status = statusOf(a, year)
            const open = () => navigate({ tab: 'assets', assetScheduleId: a.id })
            return (
              <tr
                key={a.id}
                className={
                  a.disposal || status?.text === '償却済み' ? 'clickable inactive' : 'clickable'
                }
                onClick={open}
              >
                <td title={a.name}>
                  <span className="asset-name">
                    <a
                      className="plain ellipsis"
                      href={formatHash({ tab: 'assets', assetScheduleId: a.id })}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {a.name}
                    </a>
                    {status && <span className={`badge ${status.kind}`}>{status.text}</span>}
                  </span>
                  <span className="small muted">
                    {a.accountName ?? <span className="warn-text">科目が決まっていません</span>}
                    {a.managementNo && `　${a.managementNo}`}
                  </span>
                </td>
                <td>{a.acquiredDate ? slashDate(a.acquiredDate) : '—'}</td>
                <td className="num">
                  <Money v={a.acquisitionCost} />
                </td>
                <td>{methodText(a)}</td>
                <td className="num">
                  <Money v={a.current?.depreciationAmount ?? 0} zero="—" />
                </td>
                <td className="num">
                  {a.current && a.current.businessUseRatio < 100
                    ? `${a.current.businessUseRatio}%`
                    : ''}
                </td>
                <td className="num">
                  <Money v={a.current?.businessAmount ?? 0} zero="—" />
                </td>
                <td className="num">
                  <Money v={a.bookValue} zero="0" />
                </td>
                <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                  {!readOnly && (
                    <Menu
                      button={<Icon name="more" />}
                      className="btn btn-icon btn-sm btn-ghost"
                      label={`${a.name}の操作`}
                      align="right"
                      items={[
                        {
                          label: '直す',
                          icon: 'pen',
                          onSelect: () => onOpen({ kind: 'edit', asset: a }),
                        },
                        ...(canDispose(a)
                          ? [
                              {
                                label: a.kind === 'prepaid' ? '解約を記録' : '除却・売却を記録',
                                icon: 'swap' as const,
                                onSelect: () => onOpen({ kind: 'dispose', asset: a }),
                              },
                            ]
                          : []),
                        ...(a.lock
                          ? []
                          : [
                              {
                                label: '台帳から消す',
                                icon: 'trash' as const,
                                danger: true,
                                separated: true,
                                onSelect: () => void removeAsset(a),
                              },
                            ]),
                      ]}
                    />
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
        {assets.length > 1 && (
          <tfoot>
            <tr className="total">
              <td colSpan={4}>合計</td>
              <td className="num">{total((a) => a.current?.depreciationAmount ?? 0)}</td>
              <td />
              <td className="num">{total((a) => a.current?.businessAmount ?? 0)}</td>
              <td className="num">{total((a) => a.bookValue)}</td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}
