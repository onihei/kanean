import { splitAccountLabel, type AccountReconcile, type OpeningShift } from '@kanean/shared'
import { api } from '../api.js'
import { monthDay } from '../lib/date.js'
import { yen } from '../lib/format.js'
import { attempt, toast } from '../ui/overlay.js'

/** 開始残高をまとめて直す。知らせから元に戻せる。 */
export async function shiftOpening(
  shifts: readonly OpeningShift[],
  said: string,
): Promise<boolean> {
  let moved: OpeningShift[] = []
  if (!(await attempt(async () => void (moved = await api.shiftOpening(shifts))))) return false
  const back = () =>
    api.shiftOpening(
      moved.map((s) => ({ ...s, delta: -s.delta })),
      true,
    )
  toast(moved.length > shifts.length ? `${said}。元入金も合わせて動かしました` : said, {
    label: '元に戻す',
    onSelect: () => void attempt(back, '開始残高を元に戻しました'),
  })
  return true
}

/** 補助科目に分けていない開始残高を、1つの補助科目へ移す。delta は借方を正とする。 */
export const giveToSub = (
  accountId: number,
  subAccountId: number,
  delta: number,
): OpeningShift[] => [
  { accountId, subAccountId, delta },
  { accountId, subAccountId: null, delta: -delta },
]

/** 最初の明細より前から残高が違う口座の、開始残高の直し方。 */
export function openingFix({
  accountId,
  subAccountId,
  label,
  differences,
}: AccountReconcile): { text: string; action: string; apply: () => Promise<boolean> } | null {
  const found = differences.find((d) => d.date === null)
  if (
    found?.cause?.kind !== 'opening' ||
    !found.cause.fix ||
    accountId === null ||
    subAccountId === null
  )
    return null
  const { fix, books, statement, firstDate } = found.cause
  const [parent, name] = splitAccountLabel(label)
  if (fix === 'unsplit') {
    return {
      text: `${parent}の開始残高のうち${yen(found.amount)}が、どの口座のものか決まっていません。この口座の明細と合います`,
      action: 'この口座に移す',
      apply: () =>
        shiftOpening(
          giveToSub(accountId, subAccountId, found.amount),
          `開始残高の${yen(found.amount)}を、${name}に移しました`,
        ),
    }
  }
  const before = `最初の明細（${monthDay(firstDate)}）の前の残高は${yen(statement)}です`
  return {
    text:
      books === 0
        ? `開始残高が入っていません。${before}`
        : `開始残高が${yen(books)}になっていますが、${before}`,
    action: books === 0 ? '開始残高に入れる' : '開始残高を直す',
    apply: () =>
      shiftOpening(
        [{ accountId, subAccountId, delta: found.amount }],
        `${name}の開始残高を${yen(statement)}にしました`,
      ),
  }
}
