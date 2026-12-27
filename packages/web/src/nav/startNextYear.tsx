import { api } from '../api.js'
import { useWorkspace } from '../lib/workspace.js'
import { ask, attempt } from '../ui/overlay.js'

/** 次の会計年度を始めて、その年度を開く。stay なら、入力の途中なので、いまの年度の画面のままにする。 */
export function useStartNextYear(): (how?: { stay?: boolean }) => Promise<void> {
  const { years, selectYear, reloadYears } = useWorkspace()
  const latest = years[years.length - 1].year
  const next = latest + 1
  return async ({ stay = false } = {}) => {
    const { ok } = await ask({
      title: `${next}年度を始めますか？`,
      body: (
        <>
          {latest}年度は開いたまま、{next}年1月1日からの取引を入力できるようになります。
          {next}年度の開始残高は、{latest}年度を締めるまで{latest}
          年度の残高に合わせて自動で変わります。
        </>
      ),
      okLabel: `${next}年度を始める`,
    })
    if (!ok) return
    if (await attempt(api.startNextFiscalYear, `${next}年度を始めました`)) {
      await reloadYears()
      if (!stay) selectYear(next)
    }
  }
}
