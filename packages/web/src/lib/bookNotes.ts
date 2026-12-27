import { useEffect, useState } from 'react'
import { api, type BookInfo } from '../api.js'

/** 帳簿を選ぶときの手がかり。years が空なら、まだ何も始めていない帳簿。 */
export interface BookNote {
  years: readonly number[]
  drafts: number
}

/** 帳簿ごとの、記帳している年度と確認待ちの件数。同じ名前の帳簿が並んでも見分けられ、どれに仕事が残っているかも分かる。中身を読めない帳簿は null。 */
export function useBookNotes(
  books: readonly BookInfo[],
): Readonly<Record<string, BookNote | null>> {
  const [notes, setNotes] = useState<Readonly<Record<string, BookNote | null>>>({})
  useEffect(() => {
    let alive = true
    for (const { id } of books) {
      Promise.all([api.fiscalYears(id), api.draftCount(id)]).then(
        ([years, { count }]) =>
          alive &&
          setNotes((known) => ({
            ...known,
            [id]: { years: years.map((y) => y.year), drafts: count },
          })),
        () => alive && setNotes((known) => ({ ...known, [id]: null })), // 名前で選べば、控えに戻せる
      )
    }
    return () => {
      alive = false
    }
  }, [books])
  return notes
}

/** 「2025・2026年度」と「確認待ち12件」を続けたもの。 */
export const bookNoteText = (note: BookNote | null): string => {
  if (note === null) return '帳簿の中身を読めません'
  const { years, drafts } = note
  return years.length === 0
    ? 'まだ何も入っていません'
    : [`${years.slice(-3).join('・')}年度`, drafts > 0 && `確認待ち${drafts.toLocaleString()}件`]
        .filter(Boolean)
        .join('　')
}
