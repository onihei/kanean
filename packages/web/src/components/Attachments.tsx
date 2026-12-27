import { useState } from 'react'
import { api, type AttachmentMeta } from '../api.js'
import { fmtSize } from '../lib/format.js'
import { useQuery } from '../lib/query.js'
import { FileDrop } from '../ui/FileDrop.js'
import { Icon } from '../ui/Icon.js'
import { Loaded } from '../ui/layout.js'
import { ask, attempt } from '../ui/overlay.js'

/** 証憑（領収書・請求書など）。 */

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/heic,image/heif'

/** 証憑のファイルを選ぶ、または放り込む場所。 */
export const EvidenceDrop = (props: {
  label: string
  busy?: boolean
  onFiles: (files: File[]) => void
}) => <FileDrop accept={ACCEPT} kinds="PDF か画像（JPEG・PNG・HEIC）" {...props} />

/** 仕訳を登録する前に選んだ証憑。名前を確かめて、1つずつ外せる。 */
export function ChosenEvidence({
  files,
  onChange,
}: {
  files: readonly File[]
  onChange: (files: File[]) => void
}) {
  if (files.length === 0) return null
  return (
    <ul className="chosen-files" aria-label="添付するファイル">
      {files.map((f, i) => (
        <li key={`${i} ${f.name}`}>
          <Icon name="clip" size={14} />
          <span className="ellipsis" title={f.name}>
            {f.name}
          </span>
          <span className="muted small nowrap">{fmtSize(f.size)}</span>
          <button
            type="button"
            className="btn btn-icon btn-sm btn-ghost"
            aria-label={`${f.name}を外す`}
            onClick={() => onChange(files.filter((g) => g !== f))}
          >
            <Icon name="x" size={14} />
          </button>
        </li>
      ))}
    </ul>
  )
}

function AttachmentRow({
  a,
  readOnly,
  what,
}: {
  a: AttachmentMeta
  readOnly: boolean
  what: string
}) {
  const name = a.fileName ?? `添付ファイル ${a.id}`
  const remove = async () => {
    const { ok } = await ask({
      title: `この${what}を削除しますか？`,
      body: name,
      okLabel: '削除',
      danger: true,
    })
    if (ok) await attempt(() => api.deleteAttachment(a.id), `${what}を削除しました`)
  }
  return (
    <li>
      <Icon name="invoice" />
      <a
        className="grow ellipsis"
        href={api.attachmentUrl(a.id)}
        target="_blank"
        rel="noreferrer"
        title={a.sha256 ? `SHA-256: ${a.sha256}` : undefined}
      >
        {name}
      </a>
      <span className="muted small nowrap">{fmtSize(a.fileSize)}</span>
      {!readOnly && (
        <button
          type="button"
          className="btn btn-icon btn-sm btn-ghost"
          aria-label={`${name}を削除`}
          onClick={remove}
        >
          <Icon name="trash" size={14} />
        </button>
      )}
    </li>
  )
}

/** 保存してあるファイル。what は画面での呼び名（証憑・控え）。 */
export function AttachmentList({
  items,
  readOnly,
  what = 'ファイル',
}: {
  items: readonly AttachmentMeta[]
  readOnly: boolean
  what?: string
}) {
  if (items.length === 0) return null
  return (
    <ul className="files">
      {items.map((a) => (
        <AttachmentRow key={a.id} a={a} readOnly={readOnly} what={what} />
      ))}
    </ul>
  )
}

export function EntryAttachments({ entryId, readOnly }: { entryId: number; readOnly: boolean }) {
  const query = useQuery(`attachments/${entryId}`, null, () => api.entryAttachments(entryId))
  const [busy, setBusy] = useState(false)
  const upload = async (files: File[]) => {
    setBusy(true)
    await attempt(async () => {
      for (const f of files) await api.uploadAttachment(entryId, f)
    }, 'ファイルを保存しました')
    setBusy(false)
  }
  return (
    <Loaded query={query}>
      {(items) => (
        <>
          <AttachmentList items={items} readOnly={readOnly} />
          {readOnly ? (
            items.length === 0 && <p className="muted small">添付はありません。</p>
          ) : (
            <EvidenceDrop label="ファイルを選ぶか、ここに置く" busy={busy} onFiles={upload} />
          )}
        </>
      )}
    </Loaded>
  )
}
