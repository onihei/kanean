import { useSyncExternalStore } from 'react'

/** 画面のどこからでも変えられる値を1つ持つ。変わったら、use() している部品を描き直す。 */
export function store<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    set: (next: T) => {
      value = next
      for (const l of listeners) l()
    },
    get: () => value,
    use: () =>
      useSyncExternalStore(
        (l) => {
          listeners.add(l)
          return () => listeners.delete(l)
        },
        () => value,
      ),
  }
}
