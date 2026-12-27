import { useState } from 'react'
import { api } from '../api.js'
import { EasyEntryForm } from '../components/EasyEntryForm.js'
import { EntryDrawer } from '../components/EntryDrawer.js'
import { EntryForm, useDefaultDate, useSlipFiles } from '../components/EntryForm.js'
import { JournalTable } from '../components/JournalTable.js'
import { todayIso } from '../lib/date.js'
import { draftTotals, emptyDraft, reopenDraft, type EntryDraft } from '../lib/entry.js'
import { yen } from '../lib/format.js'
import { useKept, useQuery } from '../lib/query.js'
import { useStored } from '../lib/stored.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import { Empty, Loaded, Page, Panel, Tabs } from '../ui/layout.js'
import { ask, toast } from '../ui/overlay.js'

/** 仕訳入力。出入金を1件ずつ入れる「かんたん入力」と、どんな仕訳でも組める「振替伝票」。 */
export function EntryTab() {
  const { book, year, years, readOnly, selectYear } = useWorkspace()
  const [mode, setMode] = useKept<'easy' | 'slip'>('entry/mode', 'easy')
  const [slip, keepSlip] = useStored<EntryDraft | null>(
    `kanean.entry.slip.${book.id}.${year.year}`,
    null,
  )
  const [, setSlipFiles] = useSlipFiles()
  const date = useDefaultDate(todayIso())

  if (readOnly) {
    const open = years.findLast((y) => y.status === 'open')
    return (
      <Page title="仕訳入力">
        <Empty icon="pen" title="締めた年度には、仕訳を入力できません">
          {open && (
            <button type="button" className="btn" onClick={() => selectYear(open.year)}>
              {open.year}年度に切り替えて入力する
            </button>
          )}
        </Empty>
      </Page>
    )
  }
  return (
    <Page
      title="仕訳入力"
      tabs={
        <Tabs
          label="入力のしかた"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'easy', label: 'かんたん入力' },
            { value: 'slip', label: '振替伝票' },
          ]}
        />
      }
    >
      <Panel>
        {mode === 'easy' ? (
          <EasyEntryForm
            date={date}
            onComplex={async (draft, files, typed) => {
              if (
                slip &&
                !(
                  await ask({
                    title: '振替伝票の書きかけを捨てますか？',
                    body: '選んだ仕訳は科目が2つ以上あるので、振替伝票に写します。そこに書きかけの仕訳が残っています。',
                    okLabel: '捨てて写す',
                    danger: true,
                  })
                ).ok
              )
                return false
              keepSlip(draft)
              setSlipFiles(files)
              setMode('slip')
              const total = draftTotals(draft).debit
              toast(
                `科目が2つ以上の仕訳なので、振替伝票に写しました。金額は前回の${yen(total)}のままです${typed !== null && typed !== total ? `（打った額は${yen(typed)}）` : ''}`,
              )
              return true
            }}
          />
        ) : (
          <EntryForm
            initial={slip ? reopenDraft(slip) : emptyDraft(date)}
            onEdit={keepSlip}
            onSaved={() => {}}
          />
        )}
      </Panel>
      <RecentEntries />
    </Page>
  )
}

function RecentEntries() {
  const [openId, setOpenId] = useState<number | null>(null)
  const query = useQuery('entries/recent', null, () =>
    api.entries({ status: 'all', order: 'recent', source: 'manual', limit: 10 }),
  )
  return (
    <section style={{ marginTop: 24 }}>
      <div className="row between" style={{ marginBottom: 8 }}>
        <h2>最近入力した仕訳</h2>
        <a className="btn-link small" href={formatHash({ tab: 'journal' })}>
          仕訳帳を開く
        </a>
      </div>
      <Loaded query={query}>
        {({ entries }) =>
          entries.length === 0 ? (
            <Empty title="入力した仕訳がここに並びます" />
          ) : (
            <JournalTable entries={entries} selectedId={openId} onOpen={setOpenId} showStatus />
          )
        }
      </Loaded>
      {openId != null && (
        <EntryDrawer
          id={openId}
          ids={query.data?.entries.map((e) => e.id)}
          onMove={setOpenId}
          onClose={() => setOpenId(null)}
        />
      )}
    </section>
  )
}
