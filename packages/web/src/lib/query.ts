import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { hashYear } from '../nav/route.js'

/**
 * サーバの値を読む。画面を行き来しても前の値をすぐ出し、裏で読み直して差し替える
 * （毎回まっさらから描くと、移動のたびにちらつく）。
 *
 * 読み直すのは3つのとき: 画面を開いたとき、何かを書き込んだとき（{@link notifyChanged}）、
 * ウィンドウが前面に戻ったとき（取込や AI クライアントなど、画面の外からも帳簿は変わる）。
 */

export interface Query<T> {
  /** 一度も読めていなければ undefined。 */
  data: T | undefined
  error: string
  /** 読み込み中（前の値を出している間も true）。 */
  loading: boolean
  reload: () => void
}

const cache = new Map<string, unknown>()
const listeners = new Set<() => void>()

const kept = new Map<string, unknown>()
const keptListeners = new Set<() => void>()
const subscribeKept = (listener: () => void) => {
  keptListeners.add(listener)
  return () => void keptListeners.delete(listener)
}

/** 帳簿を替えたときに、前の帳簿の値を残さない。 */
export function clearQueryCache(): void {
  cache.clear()
  kept.clear()
}

/** 画面を離れても残しておく状態（絞り込み・ページなど）。年度ごとに別の値を持ち、name が変わればその値に切り替わる。 */
export function useKept<T>(name: string, initial: T): [T, (next: T) => void] {
  const key = `${hashYear() ?? ''} ${name}`
  const value = useSyncExternalStore(subscribeKept, () => kept.get(key) as T | undefined)
  const keep = useCallback(
    (next: T) => {
      kept.set(key, next)
      for (const listener of [...keptListeners]) listener()
    },
    [key],
  )
  return [value === undefined ? initial : value, keep]
}

let scheduled: ReturnType<typeof setTimeout> | undefined
/** 帳簿が変わったことを知らせ、開いている画面の値を読み直す。続けて呼ばれたら1回にまとめる。 */
export function notifyChanged(): void {
  clearTimeout(scheduled)
  scheduled = setTimeout(() => {
    for (const listener of [...listeners]) listener()
  }, 30)
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', notifyChanged)
}

/**
 * @param name 何の値か。同じなら、params が変わっても次の値が届くまで前の値を出し続ける。
 *   null なら値を残さず、開くたびに読んでから出す（編集を始める値は、古いものを一瞬でも出すと、それを保存してしまう）。
 * @param params 絞り込みなど。変わると読み直す。
 * @param anyYear 見ている年度に依らない値（マスタなど）。年度を替えても前の値を出し続ける。
 */
export function useQuery<T>(
  name: string | null,
  params: unknown,
  load: () => Promise<T>,
  anyYear = false,
): Query<T> {
  const scope = name === null ? '' : anyYear ? name : `${name}@${hashYear() ?? ''}`
  const key = `${scope} ${JSON.stringify(params ?? null)}`
  const [state, setState] = useState<{
    scope: string
    key: string
    data: T | undefined
    error: string
    loading: boolean
  }>(() => ({
    scope,
    key,
    data: cache.get(key) as T | undefined,
    error: '',
    loading: true,
  }))
  const latest = useRef(load)
  latest.current = load
  const run = useRef(0)

  const reload = useCallback(() => {
    const id = ++run.current
    setState((s) => (s.loading ? s : { ...s, loading: true }))
    latest
      .current()
      .then((data) => {
        if (run.current !== id) return
        if (scope !== '') cache.set(key, data)
        setState({ scope, key, data, error: '', loading: false })
      })
      .catch((e: unknown) => {
        if (run.current !== id) return
        setState((s) => ({
          ...s,
          key,
          error: e instanceof Error ? e.message : String(e),
          loading: false,
        }))
      })
  }, [scope, key])

  useEffect(() => {
    reload()
    listeners.add(reload)
    const runs = run
    return () => {
      listeners.delete(reload)
      runs.current++ // 画面を離れたあとに届いた応答は捨てる
    }
  }, [reload])

  // 対象そのもの（scope）が変わったら、前の対象の値は出さない。
  const current = state.scope === scope ? state : { ...state, data: undefined, error: '' }
  const data =
    current.key === key ? current.data : ((cache.get(key) as T | undefined) ?? current.data)
  return { data, error: current.error, loading: current.loading || current.key !== key, reload }
}

/** 打つたびに変わる値を、手が止まってから渡す。 */
export function usePaused<T>(value: T, wait = 250): T {
  const key = JSON.stringify(value)
  const [paused, setPaused] = useState(value)
  const latest = useRef(value)
  latest.current = value
  useEffect(() => {
    const timer = setTimeout(() => setPaused(latest.current), wait)
    return () => clearTimeout(timer)
  }, [key, wait])
  return paused
}

/** どの値も届いた（または失敗した）か。1つの画面に並べる値がばらばらに現れて、画面が動くのを防ぐ。 */
export const settled = (...queries: readonly Query<unknown>[]): boolean =>
  queries.every((q) => q.data !== undefined || q.error !== '')
