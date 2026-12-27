import { foldSearch, searchWords } from '@kanean/shared'
import { and, sql, type AnyColumn, type SQL } from 'drizzle-orm'

/**
 * 文字の部分一致。全角と半角、大文字と小文字、ひらがなとカタカナ、小さいかなと長音の違いは無視する
 * （通帳の「ﾔﾁﾝ」も「やちん」で、「ｽﾀｰﾊﾞﾂｸｽ」も「スターバックス」で見つかる）。
 * fold は openSqlite が SQL から呼べるようにしている foldSearch。LIKE と違い、% や _ もそのままの文字として探す。
 */
export const containsText = (col: AnyColumn, q: string): SQL =>
  sql`instr(fold(${col}), ${foldSearch(q)}) > 0`

/** 空白で区切ったすべての言葉が、それぞれどこかに当たる条件。amount は、言葉が数字のときの額（「1,980」も読む）。 */
export const everyWord = (
  q: string,
  hit: (word: string, amount: number | null) => SQL | undefined,
): SQL | undefined =>
  and(
    ...searchWords(q).map((word) =>
      hit(word, /^[\d,]*\d[\d,]*$/.test(word) ? Number(word.replaceAll(',', '')) : null),
    ),
  )
