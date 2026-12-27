import { useState, type DragEvent } from 'react'
import type { AcquisitionJob, LinkedService } from '../../api.js'
import { isRunning } from '../../lib/acquisition.js'
import { slashDate } from '../../lib/date.js'
import { useWorkspace } from '../../lib/workspace.js'

const JOB_TEXT: Record<AcquisitionJob['state'], string> = {
  starting: '開始しています',
  awaiting_login: 'ログイン待ち',
  fetching: '読み取り中',
  done: '',
  failed: '取込に失敗',
  aborted: '',
}

/** 明細の取込元。押すとその口座の分だけに絞り、CSV を置くとそのまま取り込む。 */
export function ServiceCards({
  services,
  selectedId,
  jobOf,
  onSelect,
  onImport,
}: {
  services: readonly LinkedService[]
  selectedId?: number
  jobOf: (serviceKey: string) => AcquisitionJob | undefined
  onSelect: (id: number | undefined) => void
  /** 取込の画面を開く。file は、カードに直接置かれた CSV。 */
  onImport: (service: LinkedService, file?: File) => void
}) {
  return (
    <ul className="services">
      {services.map((s) => (
        <ServiceCard
          key={s.subAccountId}
          service={s}
          job={jobOf(s.serviceKey)}
          active={s.subAccountId === selectedId}
          onSelect={() => onSelect(s.subAccountId === selectedId ? undefined : s.subAccountId)}
          onImport={(file) => onImport(s, file)}
        />
      ))}
    </ul>
  )
}

function ServiceCard({
  service,
  job,
  active,
  onSelect,
  onImport,
}: {
  service: LinkedService
  job?: AcquisitionJob
  active: boolean
  onSelect: () => void
  onImport: (file?: File) => void
}) {
  const { year } = useWorkspace()
  const [over, setOver] = useState(false)
  const running = isRunning(job)
  const last = service.lastTxnDate && slashDate(service.lastTxnDate).replace(`${year.year}/`, '')
  const status = (job && JOB_TEXT[job.state]) || (last ? `${last} まで` : '未取込')
  const drop = service.csv && {
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      setOver(true)
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setOver(false)
      if (e.dataTransfer.files[0]) onImport(e.dataTransfer.files[0])
    },
  }
  return (
    <li className={`service${active ? ' active' : ''}${over ? ' over' : ''}`} {...drop}>
      <button
        type="button"
        className="service-main"
        aria-pressed={active}
        title={service.name}
        onClick={onSelect}
      >
        <b className="ellipsis">{service.name}</b>
        {service.draftCount > 0 && <span className="count">{service.draftCount}</span>}
      </button>
      <span
        className={`ellipsis small ${job?.state === 'failed' ? 'error-text' : running ? 'sub working' : 'muted'}`}
      >
        {over ? 'ここに置くと取り込みます' : status}
      </span>
      <button
        type="button"
        className="btn-link small"
        aria-label={running ? `${service.name}の進み具合` : `${service.name}を取り込む`}
        onClick={() => onImport()}
      >
        {running ? '進み具合' : '取り込む'}
      </button>
    </li>
  )
}
