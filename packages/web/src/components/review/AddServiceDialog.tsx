import {
  INSTITUTIONS,
  SERVICE_ACCOUNTS,
  type Institution,
  type RegisteredService,
  type ServiceKind,
} from '@kanean/shared'
import { useState } from 'react'
import { api, type LinkedService } from '../../api.js'
import { useTargetOf } from '../../lib/acquisition.js'
import { useQuery } from '../../lib/query.js'
import { FileDrop } from '../../ui/FileDrop.js'
import { Field, Loaded, moveChoice } from '../../ui/layout.js'
import { Dialog, toast, toastError } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { BookAccountField, useBookAccount } from './BookAccount.js'
import { CSV_ACCEPT, NewCsvServiceDialog } from './CsvDialogs.js'

const KINDS: { kind: ServiceKind; label: string }[] = [
  { kind: 'bank', label: '銀行・電子マネー' },
  { kind: 'card', label: 'クレジットカード' },
  { kind: 'ec', label: 'ネット通販' },
]

interface Choice {
  label: string
  kind: ServiceKind
  /** 読み方をもう知っている銀行・カード。すぐに追加できる。 */
  serviceKey?: string
  /** 読み方をまだ知らない銀行・カード。最初に CSV を1つ渡してもらう。 */
  institution?: Institution
  /** もう追加してある。同じ銀行の別の口座なら、もう1つ追加できる。 */
  added?: boolean
}

/** 明細を取り込む口座・サービスを足す。読み方を知らない銀行・カードは、明細の CSV を渡してもらう。initial は最初に選んでおく銀行・カード。 */
export function AddServiceDialog({
  initial = null,
  onAdded,
  onClose,
}: {
  initial?: string | null
  onAdded: (service: LinkedService, file?: File) => void
  onClose: () => void
}) {
  const targetOf = useTargetOf()
  const choices = useQuery('serviceCatalog', null, async () => {
    const [catalog, formats, services] = await Promise.all([
      api.serviceCatalog(),
      api.importFormats(),
      api.services(true),
    ])
    const learned = new Map(formats.map((f) => [f.name, `format:${f.id}`]))
    const groups = KINDS.map(({ kind, label }) => ({
      label,
      items: [
        ...catalog
          .filter((e) => e.kind === kind)
          .map((e): Choice => ({ label: e.label, kind, serviceKey: e.key })),
        ...INSTITUTIONS.filter((i) => i.kind === kind).map((i): Choice => ({
          label: i.name,
          kind,
          serviceKey: learned.get(i.name),
          institution: i,
        })),
      ],
    }))
    const others = formats
      .filter((f) => !INSTITUTIONS.some((i) => i.name === f.name))
      .map((f): Choice => ({
        label: f.name,
        kind: services.find((s) => s.serviceKey === `format:${f.id}`)?.kind ?? 'bank',
        serviceKey: `format:${f.id}`,
      }))
    const added = new Set(services.filter((s) => s.isActive).map((s) => s.label))
    return [...groups, { label: '自分で追加した銀行・カード', items: others }]
      .filter((g) => g.items.length > 0)
      .map((g) => ({
        ...g,
        items: g.items.map((c): Choice => ({ ...c, added: added.has(c.label) })),
      }))
  })
  const [label, setLabel] = useState(initial)
  const chosen = choices.data?.flatMap((g) => g.items).find((c) => c.label === label)
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const finish = ({ service, assigned }: RegisteredService, csv?: File) => {
    if (assigned > 0) toast(`前に取り込んだ${assigned}件を、${service.name}の支払いにしました`)
    onAdded(service, csv)
  }
  if (file)
    return (
      <NewCsvServiceDialog
        file={file}
        institution={chosen?.institution}
        onBack={() => setFile(null)}
        onAdded={(added) => finish(added, file)}
        onClose={onClose}
      />
    )
  const automatic = (c: Choice) => !!c.serviceKey && !!targetOf(c.serviceKey)
  return (
    <Dialog
      title="口座・カードを追加"
      variant="modal wide"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          {chosen?.serviceKey && (
            <button type="submit" form="add-service" className="btn btn-primary" disabled={busy}>
              追加
            </button>
          )}
        </>
      }
    >
      <Loaded query={choices}>
        {(groups) => (
          <div className="stack">
            <div
              className="service-choices"
              role="radiogroup"
              aria-label="銀行・カード・ネット通販"
              onKeyDown={moveChoice}
            >
              {groups.map((g, at) => (
                <section key={g.label}>
                  <h3>{g.label}</h3>
                  <div className="chips">
                    {g.items.map((c, i) => {
                      const on = c.label === chosen?.label
                      return (
                        <button
                          key={c.label}
                          type="button"
                          role="radio"
                          className="chip"
                          aria-checked={on}
                          tabIndex={on || (!chosen && at === 0 && i === 0) ? 0 : -1}
                          onClick={() => setLabel(on ? null : c.label)}
                        >
                          {c.label}
                          {c.added ? (
                            <small>追加済み</small>
                          ) : automatic(c) ? (
                            <small>自動</small>
                          ) : (
                            c.institution?.former && <small>旧 {c.institution.former}</small>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
            {chosen?.serviceKey ? (
              <KnownService
                key={chosen.label}
                choice={chosen}
                serviceKey={chosen.serviceKey}
                onBusy={setBusy}
                onAdded={finish}
              />
            ) : (
              <section className="add-service-foot">
                <h3>{chosen ? chosen.label : 'ここに無い銀行・カード'}</h3>
                <FileDrop
                  kinds="CSV ファイル"
                  className="tall"
                  icon="upload"
                  accept={CSV_ACCEPT}
                  multiple={false}
                  label="明細の CSV を選ぶか、ここに置く"
                  onFiles={([f]) => setFile(f)}
                />
                <p className="muted small">
                  {chosen ? `${chosen.label}のサイト` : '銀行やカードのサイト'}で明細を CSV
                  にして、それを渡します。どの列が日付や金額かは、アプリが読み取ります。
                </p>
              </section>
            )}
          </div>
        )}
      </Loaded>
    </Dialog>
  )
}

/** 読み方をもう知っている銀行・カード。帳簿のどの口座かを決めれば、すぐに追加できる。 */
function KnownService({
  choice,
  serviceKey,
  onBusy,
  onAdded,
}: {
  choice: Choice
  serviceKey: string
  onBusy: (busy: boolean) => void
  onAdded: (added: RegisteredService) => void
}) {
  const book = useBookAccount(choice.kind, [
    choice.label,
    ...(choice.institution?.former ? [choice.institution.former] : []),
  ])
  const problems = useProblems(book.problems)
  const add = async () => {
    if (problems.stop()) return
    onBusy(true)
    try {
      onAdded(await api.registerService({ serviceKey, ...book.input }))
    } catch (e) {
      toastError(e)
      onBusy(false)
    }
  }
  return (
    <form
      ref={problems.form}
      id="add-service"
      className="row add-service-foot"
      onSubmit={(e) => {
        e.preventDefault()
        void add()
      }}
    >
      <BookAccountField book={book} error={problems.of('account')} />
      {book.fresh && (
        <Field
          label="帳簿での呼び名"
          hint={`${SERVICE_ACCOUNTS[choice.kind][0]}の補助科目になります`}
          error={problems.of('name')}
          style={{ width: 300 }}
        >
          <input
            value={book.name}
            placeholder={book.label}
            onChange={(e) => book.setName(e.target.value)}
          />
        </Field>
      )}
    </form>
  )
}
