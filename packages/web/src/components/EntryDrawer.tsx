import { MADE_ON, wideKana } from '@kanean/shared'
import { useEffect, useRef, useState } from 'react'
import { api, type EntryDetail, type EntryView } from '../api.js'
import { slashDate, todayIso, weekday } from '../lib/date.js'
import { copyOf, draftOf, pairLines, type EntryDraft } from '../lib/entry.js'
import { yen, yenText } from '../lib/format.js'
import { ACTION_LABEL, dateTime, describeChange } from '../lib/history.js'
import { isImported, sourceLabel } from '../lib/labels.js'
import { useMasters, useNames } from '../lib/masters.js'
import { useQuery } from '../lib/query.js'
import { SUSPENSE } from '../lib/review.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash, ledgerRoute, useHashRoute } from '../nav/route.js'
import { Icon } from '../ui/Icon.js'
import { Callout, Loaded } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { ask, attempt, Dialog, Menu } from '../ui/overlay.js'
import { EntryAttachments } from './Attachments.js'
import { EntryForm, useDefaultDate } from './EntryForm.js'

/**
 * 仕訳の詳細。一覧を見たまま右側に開き、中身の確認・訂正・証憑の添付をここで済ませる。
 * ids を渡すと、閉じずに前後の仕訳へ移れる。
 */
export function EntryDrawer({
  id,
  ids = [],
  onMove,
  onClose,
}: {
  id: number
  ids?: readonly number[]
  onMove?: (id: number) => void
  onClose: () => void
}) {
  const query = useQuery(`entry/${id}`, null, () => api.entry(id))
  const [form, setForm] = useState<{ draft: EntryDraft; entry: EntryView | null } | null>(null)
  const today = useDefaultDate(todayIso())
  const masters = useMasters()
  const at = ids.indexOf(id)
  // 前後へ移ってから閉じたら、最後に見ていた行に戻す（どこまで見たかを失わない）。
  const seen = useRef({ first: id, last: id })
  seen.current.last = id
  useEffect(
    () => () => {
      const { first, last } = seen.current
      if (first !== last)
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>(`.main [data-entry="${last}"] button`)?.focus(),
        )
    },
    [],
  )
  const step = (by: number) => {
    const next = ids[at + by]
    if (at >= 0 && next != null) onMove?.(next)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (form || (e.target as HTMLElement).closest('input, select, textarea, [popover]')) return
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      step(e.key === 'ArrowDown' ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (form) {
    return (
      <Dialog
        variant="modal wide"
        title={
          form.entry ? `仕訳 No.${form.entry.slipNo || form.entry.id} を直す` : '仕訳を複写して登録'
        }
        onClose={() => setForm(null)}
      >
        <EntryForm
          initial={form.draft}
          entryId={form.entry?.id}
          wasDraft={form.entry?.status === 'draft'}
          imported={form.entry !== null && isImported(form.entry.source)}
          onCancel={() => setForm(null)}
          onSaved={() => (form.entry ? setForm(null) : onClose())}
        />
      </Dialog>
    )
  }
  return (
    <Dialog
      variant="drawer"
      title={
        <span className="row">
          仕訳
          {ids.length > 1 && (
            <span className="row" style={{ gap: 2 }}>
              <button
                type="button"
                className="btn btn-icon btn-sm btn-ghost"
                aria-label="前の仕訳"
                disabled={at <= 0}
                onClick={() => step(-1)}
              >
                <Icon name="up" size={14} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-sm btn-ghost"
                aria-label="次の仕訳"
                disabled={at < 0 || at >= ids.length - 1}
                onClick={() => step(1)}
              >
                <Icon name="down" size={14} />
              </button>
            </span>
          )}
        </span>
      }
      onClose={onClose}
    >
      <Loaded query={query}>
        {(entry) => (
          <Detail
            entry={entry}
            onEdit={() => setForm({ draft: draftOf(entry), entry })}
            onCopy={() => setForm({ draft: copyOf(entry, today, masters), entry: null })}
            onClose={onClose}
          />
        )}
      </Loaded>
    </Dialog>
  )
}

function Detail({
  entry,
  onEdit,
  onCopy,
  onClose,
}: {
  entry: EntryDetail
  onEdit: () => void
  onCopy: () => void
  onClose: () => void
}) {
  const { years } = useWorkspace()
  const closed = years.find((y) => y.id === entry.fiscalYearId)?.status !== 'open'
  const generated = MADE_ON[entry.source]
  const draft = entry.status === 'draft'
  const no = entry.slipNo || entry.id
  const undecided = entry.lines.some((l) => l.accountName === SUSPENSE)
  const [invoice] = draft ? [] : entry.documents

  const unconfirm = async () => {
    const { ok, note } = await ask({
      title: '確定を取り消しますか？',
      body: '確認待ちに戻り、確定し直すまで帳簿や申告書の集計から外れます。',
      noteLabel: '理由（変更の履歴に残ります）',
      okLabel: '確認待ちに戻す',
    })
    if (ok) await attempt(() => api.unconfirmEntry(entry.id, note), '確認待ちに戻しました')
  }
  const remove = async () => {
    const { ok, note } = await ask({
      title: `仕訳 No.${no} を削除しますか？`,
      body: (
        <div className="stack tight">
          <p>
            {slashDate(entry.entryDate)}
            {'　'}
            {entry.description}
            {'　'}
            {yen(entry.debitTotal)}
          </p>
          <p className="sub">{afterDelete(entry)}</p>
        </div>
      ),
      noteLabel: '理由（変更の履歴に残ります）',
      okLabel: '削除',
      danger: true,
    })
    if (ok && (await attempt(() => api.deleteEntry(entry.id, note), '仕訳を削除しました')))
      onClose()
  }

  return (
    <div className="stack">
      <div>
        <div className="row between">
          <span className="sub">
            {slashDate(entry.entryDate)}（{weekday(entry.entryDate)}）{'　'}No.{no}
          </span>
          {draft ? (
            <span className="badge warn">確認待ち</span>
          ) : (
            <span className="badge ok">確定</span>
          )}
        </div>
        <p className="entry-title">{wideKana(entry.description ?? '') || '（摘要なし）'}</p>
      </div>

      <EntryLines entry={entry} />
      {entry.memo && (
        <p className="small">
          <span className="muted">メモ{'　'}</span>
          {entry.memo}
        </p>
      )}
      {entry.documents.length > 0 && (
        <p className="small row wrap">
          <span className="muted">請求書</span>
          {entry.documents.map((d) => (
            <a key={d.id} href={formatHash({ tab: 'invoices', documentId: d.id })}>
              {d.docNo ?? '番号なし'}
            </a>
          ))}
        </p>
      )}

      {entry.assets.length > 0 && (
        <p className="small row wrap">
          <span className="muted">固定資産</span>
          {entry.assets.map((a) => (
            // 同じ資産の画面から開いていることもあるので、押したら閉じる
            <a
              key={a.id}
              href={formatHash({ tab: 'assets', assetScheduleId: a.id })}
              onClick={onClose}
            >
              {a.name}
            </a>
          ))}
        </p>
      )}

      {closed ? (
        <Callout>締めた年度の仕訳なので、変更できません。</Callout>
      ) : generated ? (
        <Callout
          actions={
            <a
              className="btn btn-sm"
              href={formatHash({ tab: generated.screen })}
              onClick={onClose}
            >
              {generated.label}を開く
            </a>
          }
        >
          {entry.source === 'retirement' || entry.source === 'sale'
            ? '固定資産の除却・売却で入った仕訳です。直すときは、固定資産の画面で記録を取り消します。'
            : `${generated.label}の処理が作った仕訳です。直すときは${generated.label}の画面で設定を変えて、作り直します。`}
        </Callout>
      ) : invoice ? (
        <Callout
          actions={
            <a
              className="btn btn-sm"
              href={formatHash({ tab: 'invoices', documentId: invoice.id })}
              onClick={onClose}
            >
              請求書を開く
            </a>
          }
        >
          {invoice.use === 'sale'
            ? '請求書を発行したときの売上の仕訳です。直すときは、請求書の画面で下書きに戻します。'
            : '請求書の入金の仕訳です。直すときは、請求書の画面で入金を取り消します。'}
        </Callout>
      ) : (
        <div className="row">
          {draft && !undecided && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => attempt(() => api.confirm(entry.id), '仕訳を確定しました')}
            >
              <Icon name="check" />
              確定
            </button>
          )}
          <button
            type="button"
            className={draft && undecided ? 'btn btn-primary' : 'btn'}
            onClick={onEdit}
          >
            <Icon name="pen" />
            {draft && undecided ? '科目を選ぶ' : '直す'}
          </button>
          <button type="button" className="btn" onClick={onCopy}>
            <Icon name="copy" />
            複写
          </button>
          <Menu
            className="btn btn-icon"
            label="その他の操作"
            button={<Icon name="more" />}
            items={[
              ...(draft
                ? []
                : [
                    {
                      label: '確定を取り消す',
                      icon: 'undo' as const,
                      onSelect: () => void unconfirm(),
                    },
                  ]),
              { label: '削除', icon: 'trash', danger: true, onSelect: () => void remove() },
            ]}
          />
        </div>
      )}

      <section>
        <h3>領収書など</h3>
        <EntryAttachments entryId={entry.id} readOnly={closed} />
      </section>
      <section>
        <h3>履歴</h3>
        <EntryHistory entry={entry} />
      </section>
    </div>
  )
}

/** 削除したあと、元に戻すにはどうするか。 */
function afterDelete({ source, attachmentCount }: EntryDetail): string {
  if (isImported(source) || source === 'transfer')
    return '取り込んだ明細は残るので、取込明細の「仕訳にする」から作り直せます。'
  return `元に戻すには入力し直しになります。${attachmentCount > 0 ? '付けてある領収書なども、画面からは見られなくなります。' : ''}`
}

function EntryLines({ entry }: { entry: EntryView }) {
  const { tab } = useHashRoute()
  const side = (line: EntryView['lines'][number] | undefined) =>
    line && (
      <div className="slip-line">
        <div className="row between">
          <a
            className="plain slip-name"
            href={formatHash(ledgerRoute(tab, line))}
            title="元帳を開く"
          >
            {line.accountName}
          </a>
          <Money v={line.amount} />
        </div>
        <div className="muted small">
          {line.subAccountName && <div className="sub">{line.subAccountName}</div>}
          {[
            line.taxCategoryLabel,
            line.taxAmount ? `うち消費税 ${yenText(line.taxAmount)}` : null,
            line.counterpartyName !== line.subAccountName && line.counterpartyName,
            line.departmentName,
            line.description,
          ]
            .filter(Boolean)
            .join('　')}
        </div>
      </div>
    )
  const pairs = pairLines(entry.lines)
  return (
    <div className="slip">
      <div className="slip-head">借方</div>
      <div className="slip-head">貸方</div>
      {pairs.map((p, i) => [
        <div key={`d${i}`}>{side(p.debit)}</div>,
        <div key={`c${i}`}>{side(p.credit)}</div>,
      ])}
      {pairs.length > 1 && (
        <>
          <div className="slip-total">
            <Money v={entry.debitTotal} />
          </div>
          <div className="slip-total">
            <Money v={entry.creditTotal} />
          </div>
        </>
      )}
    </div>
  )
}

/** 登録と、そのあとの変更。何がどう変わったかを文で出す。 */
function EntryHistory({ entry }: { entry: EntryView }) {
  const query = useQuery(`audit/${entry.id}`, null, () => api.auditLogs({ targetId: entry.id }))
  const names = useNames()
  return (
    <Loaded query={query}>
      {({ logs }) => (
        <ul className="history">
          {logs.map((l) => (
            <li key={l.id}>
              <span className="muted small nowrap">{dateTime(l.at)}</span>
              <div>
                {ACTION_LABEL[l.action]}
                {l.note && <span className="sub">（{l.note}）</span>}
                {describeChange(l, names).map((c) => (
                  <div key={c} className="small sub">
                    {c}
                  </div>
                ))}
              </div>
            </li>
          ))}
          <li>
            <span className="muted small nowrap">{dateTime(entry.createdAt)}</span>
            <div>登録（{sourceLabel(entry.source)}）</div>
          </li>
        </ul>
      )}
    </Loaded>
  )
}
