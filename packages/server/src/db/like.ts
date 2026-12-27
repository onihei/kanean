import { foldText } from '@kanean/shared'
import { sql, type AnyColumn, type SQL } from 'drizzle-orm'

/**
 * 文字の部分一致。全角と半角、大文字と小文字、ひらがなとカタカナの違いは無視する（通帳の「ﾔﾁﾝ」も「やちん」で見つかる）。
 * fold は openSqlite が SQL から呼べるようにしている foldText。LIKE と違い、% や _ もそのままの文字として探す。
 */
export const containsText = (col: AnyColumn, q: string): SQL =>
  sql`instr(fold(${col}), ${foldText(q)}) > 0`
