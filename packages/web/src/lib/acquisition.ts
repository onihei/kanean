import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type AcquisitionJob, type AcquisitionTarget } from '../api.js'
import { notifyChanged, useQuery } from './query.js'
import { toastError } from '../ui/overlay.js'

/** 連携サービスから明細を取りに行く仕事（デスクトップアプリのみ）。 */

const POLL_MS = 1500
/** 進み具合の問い合わせがこの回数続けて失敗したら諦める（アプリの再起動で仕事ごと消えた場合など）。 */
const MAX_FAILURES = 4

export const isRunning = (job: AcquisitionJob | undefined): boolean =>
  job?.state === 'starting' || job?.state === 'awaiting_login' || job?.state === 'fetching'

export interface Acquisition {
  /** アプリが明細を取りに行けるサービスなら、その対象。ブラウザで開いているときは無い。 */
  targetOf: (serviceKey: string) => AcquisitionTarget | undefined
  jobOf: (serviceKey: string) => AcquisitionJob | undefined
  start: (serviceKey: string) => Promise<void>
  abort: (job: AcquisitionJob) => Promise<void>
}

/** アプリが明細を取りに行けるサービスか。ブラウザで開いている（server 単体の）ときは、このルートが無い。 */
export function useTargetOf(): Acquisition['targetOf'] {
  const targets = useQuery(
    'acquisitionTargets',
    null,
    () => api.acquisitionTargets().catch(() => null),
    true,
  ).data
  return (key) =>
    targets?.crawlerAvailable
      ? targets.targets.find((t) => t.source === key && t.hasCrawler)
      : undefined
}

/** @param onDone 取込が終わったとき（画面を開く前に終わっていた分では呼ばない）。 */
export function useAcquisition(onDone: (job: AcquisitionJob) => void): Acquisition {
  const targetOf = useTargetOf()
  const [jobs, setJobs] = useState<readonly AcquisitionJob[]>([])
  const latest = useRef({ jobs, onDone })
  latest.current.onDone = onDone

  const take = useCallback((next: readonly AcquisitionJob[]) => {
    const before = latest.current.jobs
    latest.current.jobs = next
    setJobs(next)
    for (const job of next) {
      if (isRunning(before.find((j) => j.jobId === job.jobId)) && job.state === 'done') {
        notifyChanged()
        latest.current.onDone(job)
      }
    }
  }, [])

  useEffect(() => {
    api.acquisitionJobs().then(take, () => {})
  }, [take])

  const running = jobs.some(isRunning)
  useEffect(() => {
    if (!running) return
    let failures = 0
    const timer = setInterval(() => {
      api.acquisitionJobs().then(
        (next) => {
          failures = 0
          take(next)
        },
        () => {
          if (++failures < MAX_FAILURES) return
          clearInterval(timer)
          take([])
          toastError(
            '取込の進み具合を確認できなくなりました。アプリを起動し直したときは、もう一度「取り込む」から始めてください',
          )
        },
      )
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [running, take])

  const replace = (job: AcquisitionJob) =>
    take([job, ...latest.current.jobs.filter((j) => j.source !== job.source)])
  return {
    targetOf,
    jobOf: (key) => jobs.find((j) => j.source === key),
    start: async (key) => {
      try {
        replace(await api.startAcquisition(key))
      } catch (e) {
        toastError(e)
        api.acquisitionJobs().then(take, () => {}) // ほかの窓で始めていた取込があれば拾い直す
      }
    },
    abort: async (job) => {
      try {
        replace(await api.abortAcquisition(job.jobId))
      } catch (e) {
        toastError(e)
      }
    },
  }
}
