import { useEffect, useRef, useState } from 'react'
import { flushOnClose } from './unsaved.js'

/** 打ち終わりを待つ長さ。 */
export const AUTOSAVE_WAIT = 500

export type SaveStatus = { kind: 'idle' | 'saved' } | { kind: 'failed'; message: string }

export interface Autosaver<T> {
  queue: (value: T) => void
  /** 待っている分をすぐに送る。すべて保存できたら true。 */
  flush: () => Promise<boolean>
}

/** 保存は1つずつ順に送り、保存中に続けて直したら、最後の内容だけを次に送る。 */
export function autosaver<T>(
  save: (value: T) => Promise<void>,
  report: (status: SaveStatus) => void,
): Autosaver<T> {
  let waiting: { value: T } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = Promise.resolve(true)

  const flush = (): Promise<boolean> => {
    clearTimeout(timer)
    running = running.then(async (saved) => {
      const next = waiting
      if (!next) return saved
      waiting = null
      try {
        await save(next.value)
        report({ kind: 'saved' })
        return true
      } catch (e) {
        waiting ??= next // 次に直したときか、もう一度送るときにやり直す
        report({ kind: 'failed', message: e instanceof Error ? e.message : String(e) })
        return false
      }
    })
    return running
  }
  const queue = (value: T): void => {
    waiting = { value }
    clearTimeout(timer)
    timer = setTimeout(() => void flush(), AUTOSAVE_WAIT)
  }
  return { queue, flush }
}

/** 打つそばから保存する。画面を離れるときは、待っている分をすぐに送る。 */
export function useAutosave<T>(
  save: (value: T) => Promise<void>,
): Autosaver<T> & { status: SaveStatus } {
  const [status, setStatus] = useState<SaveStatus>({ kind: 'idle' })
  const latest = useRef(save)
  latest.current = save
  const [saver] = useState(() => autosaver<T>((value) => latest.current(value), setStatus))
  useEffect(() => {
    const off = flushOnClose(saver.flush)
    return () => {
      off()
      void saver.flush()
    }
  }, [saver])
  return { ...saver, status }
}
