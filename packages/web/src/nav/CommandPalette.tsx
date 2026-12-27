import { wideKana } from '@kanean/shared'
import { useMemo, useState } from 'react'
import { api } from '../api.js'
import { wordsOf } from '../lib/accountWords.js'
import { monthDay } from '../lib/date.js'
import { headline } from '../lib/documents.js'
import { yenText } from '../lib/format.js'
import { ALL_ENTRIES, useJournalView, type JournalView } from '../lib/journal.js'
import { searchTarget } from '../lib/kana.js'
import { useMasters } from '../lib/masters.js'
import { usePaused, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { Icon, type IconName } from '../ui/Icon.js'
import { findOptions, type ComboOption } from '../ui/inputs.js'
import { Dialog } from '../ui/overlay.js'
import { printCurrent } from '../ui/print.js'
import { SCREEN_TARGETS, SCREENS } from './nav.js'
import { ledgerRoute, navigate, type Route } from './route.js'

interface Target extends ComboOption {
  icon: IconName
  /** 仕訳や書類の額。 */
  amount?: number | null
  run: () => void
}

/** 仕訳と書類は、この件数まで候補に出す（残りは仕訳帳で見る）。 */
const FOUND = 5

const reveal = (el: HTMLElement | null): void => {
  el?.scrollIntoView({ block: 'nearest' })
}

/** 画面・元帳・取引先・仕訳・書類へ、名前や金額で飛ぶ。読みやローマ字、普段の言葉でも探せる。 */
export function CommandPalette({
  onOpenEntry,
  onClose,
}: {
  onOpenEntry: (id: number, ids: readonly number[]) => void
  onClose: () => void
}) {
  const { years, year, selectYear } = useWorkspace()
  const { accounts, subAccounts, counterparties } = useMasters()
  const [, setJournal] = useJournalView()
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)

  const targets = useMemo<Target[]>(() => {
    const open = (route: Route) => () => navigate(route)
    const nameOf = new Map(accounts.map((a) => [a.id, a.name]))
    const journal = (conditions: Partial<JournalView>) => {
      setJournal({ ...ALL_ENTRIES, ...conditions })
      navigate({ tab: 'journal' })
    }
    return [
      ...SCREEN_TARGETS.map((s) => ({ ...s, run: open(s.route) })),
      ...accounts.map((a) => ({
        key: `account ${a.id}`,
        label: a.name,
        hint: '総勘定元帳',
        icon: 'ledger' as const,
        search: searchTarget(a.name, a.searchKey),
        words: wordsOf(a.name),
        weight: 2 + a.usedCount / 1e6,
        run: open(ledgerRoute('ledger', { accountId: a.id, subAccountId: null })),
      })),
      ...subAccounts.map((s) => ({
        key: `sub ${s.id}`,
        label: `${nameOf.get(s.accountId) ?? ''} ／ ${s.name}`,
        hint: '補助元帳',
        icon: 'ledger' as const,
        search: searchTarget(nameOf.get(s.accountId), s.name),
        weight: 1,
        run: open(ledgerRoute('ledger', { accountId: s.accountId, subAccountId: s.id })),
      })),
      ...counterparties.map((c) => ({
        key: `counterparty ${c.id}`,
        label: c.name,
        hint: '取引先の仕訳',
        icon: 'journal' as const,
        search: searchTarget(c.name, c.nameKana, c.customerCode),
        weight: 1.5,
        run: () => journal({ counterpartyId: c.id }),
      })),
      ...years
        .filter((y) => y.id !== year.id)
        .map((y) => ({
          key: `year ${y.id}`,
          label: `${y.year}年度を開く`,
          hint: '年度',
          icon: 'calendar' as const,
          search: searchTarget(`${y.year}年度を開く`, 'ねんど'),
          weight: 3,
          run: () => selectYear(y.year),
        })),
      {
        key: 'print',
        label: 'この画面を印刷',
        hint: '⌘P',
        icon: 'print' as const,
        search: searchTarget('この画面を印刷 PDF', 'いんさつ'),
        weight: 3,
        run: () => setTimeout(printCurrent),
      },
    ]
  }, [accounts, subAccounts, counterparties, years, year, selectYear, setJournal])

  const query = text.trim()
  const places = query ? findOptions(targets, query).slice(0, 30) : targets.slice(0, SCREENS.length)

  // 仕訳と書類は、打つ手が止まってから探す。
  const paused = usePaused(query, 120)
  const wanted = query.length >= 2 ? paused : ''
  const { data: found } = useQuery('palette', { q: wanted }, async () => {
    if (wanted.length < 2) return null
    const [entries, documents] = await Promise.all([
      api.entries({ q: wanted, status: 'all', order: 'desc', limit: FOUND }),
      api.searchDocuments(wanted, FOUND),
    ])
    return { q: wanted, entries: entries.entries, total: entries.total, documents }
  })
  // 新しい結果が届くまで、打ち足した・消した途中の前の結果は残す（行が消えてまた出ないように）。別の言葉の結果は出さない。
  const results =
    query.length >= 2 && found && (query.startsWith(found.q) || found.q.startsWith(query))
      ? found
      : null
  const journalSearch: Target = {
    key: 'search',
    label: `仕訳帳で「${query}」を探す`,
    hint: results?.q === query ? `${results.total.toLocaleString()}件` : '',
    icon: 'search',
    search: '',
    run: () => {
      setJournal({ ...ALL_ENTRIES, status: 'all', q: query })
      navigate({ tab: 'journal' })
    },
  }
  const documents: Target[] = (results?.documents ?? []).map((d) => ({
    key: `document ${d.id}`,
    label: [d.docNo, d.counterpartyName, d.subject].filter(Boolean).join('　'),
    amount: headline(d),
    icon: 'invoice',
    search: '',
    run: () => navigate({ tab: 'invoices', documentId: d.id }),
  }))
  // 額で探したときは、その額の行に当たったことが分かるように、合計ではなく行の額を出す。
  const amount = Number(wanted.replaceAll(',', ''))
  const entries: Target[] = (results?.entries ?? []).map((e) => ({
    key: `entry ${e.id}`,
    label: wideKana(
      `${monthDay(e.entryDate)}　${e.description || e.lines.map((l) => l.accountName).join('・')}`,
    ),
    amount: e.lines.find((l) => l.amount === amount)?.amount ?? e.debitTotal,
    icon: 'journal',
    search: '',
    run: () =>
      onOpenEntry(
        e.id,
        results!.entries.map((r) => r.id),
      ),
  }))
  // 探している間に行が動かないように、あとから届くものは下に足す。
  // 仕訳帳にも無いと分かった言葉では、0件の仕訳帳へ飛ばさない。
  const nothing =
    results?.q === query &&
    results.total === 0 &&
    results.documents.length === 0 &&
    places.length === 0
  const hits = [
    ...places,
    ...(query && !(results?.q === query && results.total === 0) ? [journalSearch] : []),
    ...documents,
    ...entries,
  ]
  const headings = new Map([
    [documents[0]?.key, '書類'],
    [entries[0]?.key, '仕訳'],
  ])
  const choose = (target: Target) => {
    onClose()
    target.run()
  }

  return (
    <Dialog title="検索・移動" onClose={onClose}>
      <span className="search" style={{ width: '100%' }}>
        <Icon name="search" />
        <input
          data-autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette"
          aria-activedescendant={hits[active] && `palette-${active}`}
          value={text}
          placeholder="画面・科目・取引先・摘要・金額・請求書の番号"
          aria-label="検索する文字"
          autoComplete="off"
          onChange={(e) => {
            setText(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((i) =>
                Math.max(0, Math.min(hits.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))),
              )
            } else if (e.key === 'Enter' && hits[active]) choose(hits[active])
          }}
        />
      </span>
      <div className="palette" id="palette" role="listbox" aria-label="候補">
        {nothing && <p className="palette-none">「{query}」は見つかりませんでした</p>}
        {hits.map((t, i) => (
          <div key={t.key} role="presentation">
            {headings.has(t.key) && <div className="palette-heading">{headings.get(t.key)}</div>}
            <div
              id={`palette-${i}`}
              role="option"
              aria-selected={i === active}
              ref={i === active ? reveal : undefined}
              className="combo-option"
              onClick={() => choose(t)}
              onMouseMove={() => i !== active && setActive(i)}
            >
              <Icon name={t.icon} />
              <span className="ellipsis grow">
                {t.label}
                {t.matched && (
                  <span className="muted">
                    {'　'}
                    {t.matched}
                  </span>
                )}
              </span>
              {t.amount == null ? (
                <span className="muted">{t.hint}</span>
              ) : (
                <span className="num">{yenText(t.amount)}</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </Dialog>
  )
}
