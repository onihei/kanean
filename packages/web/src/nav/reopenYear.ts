import { api } from '../api.js'
import { useWorkspace } from '../lib/workspace.js'
import { ask, attempt } from '../ui/overlay.js'
import { navigate, parseHash } from './route.js'

/** 締めを取り消して、同じ画面のまま直せるようにする。後の年度を締めていれば取り消せない（新しい年度から順に取り消す）ので null。 */
export function useReopenYear(): (() => Promise<void>) | null {
  const { year, years, reloadYears } = useWorkspace()
  if (year.status !== 'closed' || years.some((y) => y.year > year.year && y.status === 'closed'))
    return null
  return async () => {
    const edited = await api.openingEdits(year.id).catch(() => [])
    const { ok } = await ask({
      title: `${year.year}年度の締めを取り消しますか？`,
      body: [
        `${year.year}年度の仕訳をまた変更できるようになります。${year.year + 1}年度の開始残高は、もう一度締めるまで${year.year}年度の残高に合わせて変わります。`,
        edited.length > 0 &&
          `${year.year + 1}年度の開始残高のうち、手で直した${edited.slice(0, 3).join('・')}${edited.length > 3 ? `ほか${edited.length - 3}科目` : ''}は、直す前の額に戻ります。`,
        '申告したあとに内容が変わると、修正申告や更正の請求が要ることがあります。',
      ]
        .filter(Boolean)
        .join(''),
      okLabel: '締めを取り消す',
      danger: true,
    })
    if (
      ok &&
      (await attempt(() => api.reopenFiscalYear(year.id), `${year.year}年度の締めを取り消しました`))
    ) {
      await reloadYears()
      navigate({ ...parseHash(window.location.hash), year: year.year })
    }
  }
}
