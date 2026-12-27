import { useEffect, useMemo, useRef } from 'react'
import { api, type DocumentPrefill, type OpenedDocument } from '../api.js'
import { BackToList } from '../components/documents/BackToList.js'
import { DocumentEditor } from '../components/documents/DocumentEditor.js'
import { DocumentList } from '../components/documents/DocumentList.js'
import { IssuedDocument } from '../components/documents/IssuedDocument.js'
import { DOCUMENT_LABELS } from '../lib/documents.js'
import { useQuery } from '../lib/query.js'
import { replaceRoute, type NewDocument, type Route } from '../nav/route.js'
import { Empty, Loaded } from '../ui/layout.js'
import { attempt } from '../ui/overlay.js'

let visits = 0
/**
 * 書き始めた画面と、そこで保存した書類。保存すると URL は書類のものに変わるが、同じ画面を使い続ける
 * （作り直すと、打っている途中の欄からカーソルが外れる）。
 */
const startedIn = new Map<number, string>()

/** 請求書・見積書・納品書・領収書。 */
export function InvoicesTab({ route }: { route: Route }) {
  const { newDocument, documentId } = route
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 新しい書類は、開くたびに別の画面にする
  const visit = useMemo(() => `new ${++visits}`, [newDocument])
  const shown = useRef<string | null>(null)
  useEffect(() => {
    shown.current = newDocument ? visit : null
    return () => void (shown.current = null)
  }, [newDocument, visit])
  if (documentId != null)
    return (
      <DocumentPage
        key={startedIn.get(documentId) ?? documentId}
        slot={startedIn.get(documentId) ?? String(documentId)}
        id={documentId}
      />
    )
  if (!newDocument) return <DocumentList docType={route.documentType ?? 'invoice'} />
  return (
    <DocumentPage
      key={visit}
      slot={visit}
      from={newDocument}
      onCreated={(id) => {
        startedIn.set(id, visit)
        // 保存を待つあいだに別の画面へ移っていたら、連れ戻さない。
        if (shown.current === visit) replaceRoute({ tab: 'invoices', documentId: id })
      }}
    />
  )
}

/** 書類1件。書きかけなら編集、発行してあれば控えとこれからの手順。 */
function DocumentPage({
  slot,
  id,
  from,
  onCreated,
}: {
  slot: string
  id?: number
  from?: NewDocument
  onCreated?: (id: number) => void
}) {
  const query = useQuery<OpenedDocument | DocumentPrefill>(null, null, () =>
    id === undefined
      ? api.prefillDocument(from!.docType, { fromId: from!.fromId })
      : api.document(id),
  )
  return (
    <Loaded query={query}>
      {(opened) => {
        const status = 'status' in opened.document ? opened.document.status : 'draft'
        if (status === 'draft') {
          return (
            <DocumentEditor
              slot={slot}
              id={id ?? null}
              initial={opened.document}
              initialCheck={opened.check}
              copiedFrom={'copiedFrom' in opened ? opened.copiedFrom : null}
              onCreated={(created) => onCreated?.(created)}
            />
          )
        }
        const doc = (opened as OpenedDocument).document
        if (status !== 'void') return <IssuedDocument slot={slot} doc={doc} />
        return (
          <>
            <BackToList docType={doc.docType} />
            <Empty icon="trash" title={`この${DOCUMENT_LABELS[doc.docType]}は削除しました`}>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void attempt(() => api.restoreDocument(doc.id), '下書きに戻しました')
                }
              >
                元に戻す
              </button>
            </Empty>
          </>
        )
      }}
    </Loaded>
  )
}
