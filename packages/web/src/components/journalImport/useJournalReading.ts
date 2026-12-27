import type {
  JournalAccountTarget,
  JournalImportAccount,
  JournalImportPlan,
  JournalImportPreview,
} from '@kanean/shared'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api.js'

/** 科目ごとに選んだ入れ先。null は、選びかけでまだ決まっていないもの。 */
export type Targets = Readonly<Record<string, JournalAccountTarget | null>>

/** 選んだもの、無ければ推測した入れ先。 */
export const targetOf = (
  targets: Targets,
  account: JournalImportAccount,
): JournalAccountTarget | null => (account.name in targets ? targets[account.name] : account.target)

/** 仕訳帳を試し読みし、選び直すたびに読み直す。選んだことは、読み直しを待たずに画面に出す。 */
export function useJournalReading(file: File) {
  const [rest, setRest] = useState<Omit<JournalImportPlan, 'accounts'>>({})
  const [targets, setTargets] = useState<Targets>({})
  const [preview, setPreview] = useState<JournalImportPreview | null>(null)
  const [error, setError] = useState('')
  const plan: JournalImportPlan = {
    ...rest,
    accounts: Object.fromEntries(
      Object.entries(targets).filter((t): t is [string, JournalAccountTarget] => t[1] !== null),
    ),
  }
  const key = JSON.stringify(plan)
  const latest = useRef(plan)
  latest.current = plan
  const started = useRef(false)
  useEffect(() => {
    let alive = true
    const read = () =>
      api.previewJournal(file, latest.current).then(
        (next) => {
          if (!alive) return
          setPreview(next)
          setError('')
        },
        (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
      )
    // 続けて選んでいるあいだは、手が止まるまで読み直さない。
    const timer = setTimeout(read, started.current ? 200 : 0)
    started.current = true
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [file, key])
  return {
    preview,
    error,
    plan,
    targets,
    setTarget: (name: string, target: JournalAccountTarget | null) =>
      setTargets((t) => ({ ...t, [name]: target })),
    change: (patch: Omit<JournalImportPlan, 'accounts'>) => setRest((r) => ({ ...r, ...patch })),
  }
}
