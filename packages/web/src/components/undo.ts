import { api } from '../api.js'
import { attempt, toast, type ToastAction } from '../ui/overlay.js'

/** 登録した仕訳の知らせに付ける「元に戻す」。reopen は、取り消した内容を入力の画面に戻す。 */
export const undoEntries = (ids: readonly number[], reopen?: () => void): ToastAction => ({
  label: '元に戻す',
  onSelect: () =>
    void attempt(async () => {
      for (const id of ids) await api.deleteEntry(id, '登録の取り消し')
      reopen?.()
    }, '登録を取り消しました'),
})

/** 直した仕訳の知らせに付ける「元に戻す」。そのあとでまた直した仕訳は、戻さずに知らせる。 */
export const undoEdits = (logIds: readonly number[]): ToastAction => ({
  label: '元に戻す',
  onSelect: () =>
    void attempt(async () => {
      const { logIds: back, skipped } = await api.bulkRevert([...logIds])
      const done = logIds.length === 1 ? '元に戻しました' : `${back.length}件を元に戻しました`
      toast(
        skipped.length === 0
          ? done
          : logIds.length === 1
            ? 'そのあとにまた直しているので、戻していません'
            : `${done}。${skipped.length}件は、そのあとに直しているので戻していません`,
      )
    }),
})
