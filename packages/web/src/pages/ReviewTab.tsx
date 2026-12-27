import { useEffect, useRef, useState } from 'react'
import { api, type DraftView, type LinkedService, type SplitLine } from '../api.js'
import { EntryDrawer } from '../components/EntryDrawer.js'
import { EntryForm } from '../components/EntryForm.js'
import { RuleDialog } from '../components/RuleDialog.js'
import { AddServiceDialog } from '../components/review/AddServiceDialog.js'
import { ImportDialog } from '../components/review/ImportDialog.js'
import { ReviewTable, useFlowAccounts } from '../components/review/ReviewTable.js'
import { ServiceCards } from '../components/review/ServiceCards.js'
import { SplitDialog } from '../components/review/SplitDialog.js'
import { useReview, type Review } from '../components/review/useReview.js'
import { WithheldSaleDialog } from '../components/tax/WithheldSaleDialog.js'
import { useAcquisition } from '../lib/acquisition.js'
import { slipOf } from '../lib/entry.js'
import { useKept, useQuery } from '../lib/query.js'
import {
  flowOf,
  matchesText,
  REVIEW_LABEL,
  reviewState,
  ruleFor,
  type ReviewState,
} from '../lib/review.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash, navigate } from '../nav/route.js'
import { Icon } from '../ui/Icon.js'
import { Combo } from '../ui/inputs.js'
import { Callout, Empty, Loaded, Page, Pager, Seg } from '../ui/layout.js'
import { Dialog, toast } from '../ui/overlay.js'

const PAGE_SIZE = 100
const STATES = ['choose', 'check', 'ready'] as const

interface View {
  state: ReviewState | 'all'
  q: string
  /** 'YYYY-MM'。null はすべての月。 */
  month: string | null
  order: 'asc' | 'desc'
}
const INITIAL: View = { state: 'all', q: '', month: null, order: 'desc' }

/**
 * 取込と確認。口座やサービスの明細を取り込み、できた仕訳の下書きを確かめて確定する。
 * 確認待ちは年度をまたいで1つの一覧にする（年末の取込で前の年の分を見落とさないため）。
 */
export function ReviewTab({ serviceId }: { serviceId?: number }) {
  const review = useReview()
  const services = useQuery('services', null, api.services, true)
  const [importing, setImporting] = useState<{ service: LinkedService; file?: File } | null>(null)
  /** 口座・カードを追加する画面。card は、引き落としのあったカードの名前。 */
  const [adding, setAdding] = useState<{ card?: string } | null>(null)
  const acquisition = useAcquisition((job) => {
    const name = services.data?.find((s) => s.serviceKey === job.source)?.name ?? ''
    const count = job.counts?.accepted ?? 0
    toast(
      count > 0 ? `${name}から${count}件を取り込みました` : `${name}に新しい明細はありませんでした`,
    )
  })
  const select = (id: number | undefined) => navigate({ tab: 'services', serviceSubId: id })

  return (
    <Page
      title="取込と確認"
      lead="確定するまでは、帳簿や申告書の集計に入りません。"
      actions={
        // まだ1つも無いうちは、真ん中の大きなボタンだけにする。
        services.data?.length !== 0 && (
          <button type="button" className="btn" onClick={() => setAdding({})}>
            <Icon name="plus" />
            口座・カードを追加
          </button>
        )
      }
    >
      <Loaded query={services}>
        {(list) => (
          <>
            <ServiceCards
              services={list}
              selectedId={serviceId}
              jobOf={acquisition.jobOf}
              onSelect={select}
              onImport={(service, file) => setImporting({ service, file })}
            />
            <Loaded query={review.query}>
              {() =>
                list.length === 0 && review.drafts.length === 0 ? (
                  <Empty icon="inbox" title="口座やカードを追加すると、明細から仕訳を作れます">
                    <p>銀行の入出金、カードの利用、ネット通販の購入を取り込みます。</p>
                    <button type="button" className="btn btn-primary" onClick={() => setAdding({})}>
                      口座・カードを追加
                    </button>
                  </Empty>
                ) : (
                  <ReviewList
                    review={review}
                    services={list}
                    serviceId={serviceId}
                    onImport={(service) => setImporting({ service })}
                    onAddCard={(card) => setAdding({ card })}
                  />
                )
              }
            </Loaded>
          </>
        )}
      </Loaded>
      {adding && (
        <AddServiceDialog
          initial={adding.card}
          onClose={() => setAdding(null)}
          onAdded={(service, file) => {
            setAdding(null)
            setImporting({ service, file })
          }}
        />
      )}
      {importing && (
        <ImportDialog
          service={importing.service}
          file={importing.file}
          acquisition={acquisition}
          onClose={() => setImporting(null)}
        />
      )}
    </Page>
  )
}

function ReviewList({
  review,
  services,
  serviceId,
  onImport,
  onAddCard,
}: {
  review: Review
  services: readonly LinkedService[]
  serviceId?: number
  onImport: (service: LinkedService) => void
  onAddCard: (card: string) => void
}) {
  const { year } = useWorkspace()
  const [view, setView] = useKept<View>('review', INITIAL)
  const [offset, setOffset] = useState(0)
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set())
  const [openId, setOpenId] = useState<number | null>(null)
  const [ruleFrom, setRuleFrom] = useState<DraftView | null>(null)
  /** 科目を分けて入れる画面。slip は、科目も自由に変えられる伝票。 */
  const [splitting, setSplitting] = useState<{
    draft: DraftView
    how: 'withheld' | 'again' | 'slip'
    lines: readonly SplitLine[]
  } | null>(null)

  const waiting = (d: DraftView) => !review.done.has(d.id)
  // いまここで直した行・片づけた行は、条件から外れても、絞り込み直すまでは同じ場所に残す。
  const kept = (d: DraftView) => review.touched.has(d.id) || !waiting(d)
  const inService =
    serviceId === undefined
      ? review.drafts
      : review.drafts.filter((d) => d.lines[0]?.subAccountId === serviceId)
  const months = [...new Set(inService.map((d) => d.entryDate.slice(0, 7)))].sort()
  const month = view.month && months.includes(view.month) ? view.month : null
  const found = inService.filter(
    (d) => kept(d) || ((!month || d.entryDate.startsWith(month)) && matchesText(d, view.q)),
  )
  const left = found.filter(waiting)
  const countOf = (s: View['state']) =>
    (s === 'all' ? left : left.filter((d) => reviewState(d) === s)).length
  const direction = view.order === 'asc' ? 1 : -1
  const shown = found
    .filter((d) => view.state === 'all' || kept(d) || reviewState(d) === view.state)
    .sort((a, b) => direction * (a.entryDate.localeCompare(b.entryDate) || a.id - b.id))
  const start = offset < shown.length ? offset : 0
  const page = shown.slice(start, start + PAGE_SIZE)
  const ready = shown.filter((d) => waiting(d) && reviewState(d) === 'ready')
  const picked = shown.filter((d) => waiting(d) && checked.has(d.id))

  const restart = () => {
    setOffset(0)
    setChecked(new Set())
    review.release()
  }
  const patch = (p: Partial<View>) => {
    setView({ ...view, ...p })
    restart()
  }
  // 別の口座に絞り直したら、見えなくなった行を選んだままにしない。
  const latest = useRef(restart)
  latest.current = restart
  useEffect(() => latest.current(), [serviceId])
  useUndoKey(review.undoLast)

  /** 全部を確定したあとにすること。残高の載った明細があれば、帳簿と合っているかを見る。 */
  const after = services.some((s) => s.kind === 'bank' && s.lastTxnDate) ? (
    <a className="btn" href={formatHash({ tab: 'reconcile' })}>
      残高を確かめる
    </a>
  ) : (
    <a className="btn" href={formatHash({ tab: 'journal' })}>
      仕訳帳を見る
    </a>
  )
  if (inService.length === 0) {
    const service = services.find((s) => s.subAccountId === serviceId)
    if (service && !service.lastTxnDate) {
      return (
        <Empty icon="inbox" title={`${service.name}の明細はまだ取り込んでいません`}>
          <button type="button" className="btn btn-primary" onClick={() => onImport(service)}>
            明細を取り込む
          </button>
        </Empty>
      )
    }
    return (
      <Empty
        icon="ok"
        title={service ? `${service.name}の確認待ちはありません` : '確認待ちの仕訳はありません'}
      >
        {after}
      </Empty>
    )
  }
  return (
    <>
      <div className={picked.length > 0 ? 'toolbar review-bar picking' : 'toolbar review-bar'}>
        {picked.length > 0 ? (
          <Selection drafts={picked} review={review} onClear={() => setChecked(new Set())} />
        ) : (
          <>
            <Seg
              label="することで絞り込む"
              value={view.state}
              onChange={(state) => patch({ state })}
              options={(['all', ...STATES] as const).map((s) => ({
                value: s,
                label: (
                  <>
                    {s === 'all' ? 'すべて' : REVIEW_LABEL[s]}
                    <span className="seg-count">{countOf(s)}</span>
                  </>
                ),
              }))}
            />
            <span className="search" style={{ flex: '1 1 110px', maxWidth: 200 }}>
              <Icon name="search" />
              <input
                type="search"
                value={view.q}
                placeholder="摘要・科目・金額"
                aria-label="確認待ちを検索"
                onChange={(e) => patch({ q: e.target.value })}
              />
            </span>
            {months.length > 1 && (
              <select
                aria-label="月"
                value={month ?? ''}
                onChange={(e) => patch({ month: e.target.value || null })}
              >
                <option value="">すべての月</option>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {m.startsWith(String(year.year)) ? '' : `${m.slice(0, 4)}年`}
                    {Number(m.slice(5))}月
                  </option>
                ))}
              </select>
            )}
            {ready.length > 0 && (
              <button
                type="button"
                className="btn btn-primary end"
                onClick={() => void review.acceptAll(ready)}
              >
                確定できる{ready.length}件を確定
              </button>
            )}
          </>
        )}
      </div>
      {page.length === 0 ? (
        view.state !== 'all' && left.length > 0 ? (
          <Empty icon="ok" title={`「${REVIEW_LABEL[view.state]}」の仕訳は、もうありません`}>
            <button type="button" className="btn" onClick={() => patch({ state: 'all' })}>
              残りの{left.length}件を見る
            </button>
          </Empty>
        ) : (
          <Empty title="条件に合う仕訳はありません">
            <button type="button" className="btn" onClick={() => patch(INITIAL)}>
              条件をすべて外す
            </button>
          </Empty>
        )
      ) : (
        <>
          <ReviewTable
            drafts={page}
            review={review}
            services={services}
            year={year.year}
            oneAccount={serviceId !== undefined}
            checked={checked}
            onCheck={(ids, on) =>
              setChecked(
                new Set(on ? [...checked, ...ids] : [...checked].filter((id) => !ids.includes(id))),
              )
            }
            onOpen={setOpenId}
            onRule={setRuleFrom}
            onSplit={(draft, how) =>
              setSplitting({
                draft,
                how,
                lines: draft.suggestion?.kind === 'split' ? draft.suggestion.lines : [],
              })
            }
            onAddCard={onAddCard}
          />
          <div className="list-foot">
            <Pager offset={start} limit={PAGE_SIZE} total={shown.length} onMove={setOffset} />
          </div>
          {!inService.some(waiting) && (
            <Callout kind="ok" actions={after}>
              確認待ちは、これで全部です。
            </Callout>
          )}
        </>
      )}
      {ruleFrom && <RuleDialog initial={ruleFor(ruleFrom)} onClose={() => setRuleFrom(null)} />}
      {openId != null && (
        <EntryDrawer
          id={openId}
          ids={page.filter(waiting).map((d) => d.id)}
          onMove={setOpenId}
          onClose={() => setOpenId(null)}
        />
      )}
      {splitting?.how === 'withheld' && (
        <WithheldSaleDialog
          deposit={splitting.draft}
          onSave={(input) => review.recordWithheld(splitting.draft, input)}
          onCollect={(lines) => review.split(splitting.draft, lines)}
          onClose={() => setSplitting(null)}
        />
      )}
      {splitting?.how === 'again' && (
        <SplitDialog
          draft={splitting.draft}
          lines={splitting.lines}
          onSave={(lines) => review.split(splitting.draft, lines)}
          onEdit={(lines) => setSplitting({ ...splitting, how: 'slip', lines })}
          onClose={() => setSplitting(null)}
        />
      )}
      {splitting?.how === 'slip' && (
        <Dialog variant="modal wide" title="科目を分けて入れる" onClose={() => setSplitting(null)}>
          <EntryForm
            initial={slipOf(splitting.draft, splitting.lines)}
            entryId={splitting.draft.id}
            wasDraft
            imported
            onCancel={() => setSplitting(null)}
            onSaved={() => setSplitting(null)}
          />
        </Dialog>
      )}
    </>
  )
}

/** ⌘Z で、直前の確定などを元に戻す。打ちかけの文字があるときは、文字の取り消しに使う。 */
function useUndoKey(undo: () => Promise<void>) {
  const latest = useRef(undo)
  latest.current = undo
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'z' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.defaultPrevented) return
      const typing = (e.target as Element).closest(
        'dialog, textarea, input:not([type="checkbox"], [role="combobox"][aria-expanded="false"])',
      )
      if (typing) return
      e.preventDefault()
      void latest.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/** 選んだ行をまとめて片づける。 */
function Selection({
  drafts,
  review,
  onClear,
}: {
  drafts: Review['drafts']
  review: Review
  onClear: () => void
}) {
  const accounts = useFlowAccounts()
  const flow = drafts.every((d) => flowOf(d) === 'in') ? 'in' : 'out'
  const undecided = drafts.filter((d) => reviewState(d) === 'choose').length
  const raws = drafts.filter((d) => d.rawId !== null && d.source !== 'transfer')
  return (
    <>
      <b>{drafts.length}件を選択中</b>
      <Combo
        aria-label="選んだ仕訳の科目"
        placeholder="科目をまとめて変える"
        value={null}
        {...accounts[flow]}
        onChange={(key) => key && review.setAccount(raws, key)}
      />
      <button
        type="button"
        className="btn"
        disabled={raws.length === 0}
        onClick={() => {
          void review.exclude(raws)
          onClear()
        }}
      >
        帳簿に載せない
      </button>
      <button type="button" className="btn btn-ghost" onClick={onClear}>
        選択を外す
      </button>
      <span className="spacer" />
      {undecided > 0 && <span className="sub small nowrap">科目が未定の仕訳 {undecided}件</span>}
      <button
        type="button"
        className="btn btn-primary"
        disabled={undecided > 0}
        onClick={() => {
          void review.acceptAll(drafts)
          onClear()
        }}
      >
        <Icon name="check" />
        選んだ{drafts.length}件を確定
      </button>
    </>
  )
}
