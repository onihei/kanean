import { api, type DocumentType } from '../../api.js'
import { DOCUMENT_LABELS, nextDraft } from '../../lib/documents.js'
import { useQuery } from '../../lib/query.js'
import { formatHash } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'

/** 一覧へ戻る。ほかにも下書きがあれば、続けて片付けられるように、次の1枚へも進める。 */
export function BackToList({ docType, id }: { docType: DocumentType; id?: number | null }) {
  const docs = useQuery(`documents/${docType}`, null, () => api.documents(docType), true).data
  const next = id != null && docs ? nextDraft(docs, id) : undefined
  return (
    <div className="row between">
      <a className="back" href={formatHash({ tab: 'invoices', documentType: docType })}>
        <Icon name="left" size={14} />
        {DOCUMENT_LABELS[docType]}の一覧
      </a>
      {next && (
        <a className="back" href={formatHash({ tab: 'invoices', documentId: next.id })}>
          次の下書き{next.counterpartyName && `（${next.counterpartyName}）`}
          <Icon name="right" size={14} />
        </a>
      )}
    </div>
  )
}
