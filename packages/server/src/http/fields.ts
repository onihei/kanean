import { isDate, YEN_MAX } from '@kanean/shared'
import { z } from 'zod'

/** 取込スキルの API で受け取る項目の形。 */

/** 暦にある日付（2月30日などは受け取らない）。 */
export const isoDate = z
  .string()
  .refine(isDate, 'YYYY-MM-DD の形の、暦にある日付で指定してください')

/** 0円以上の金額。向き（入金・出金）は別の項目で受け取る。 */
export const yenAmount = z.number().int().nonnegative().max(YEN_MAX)
