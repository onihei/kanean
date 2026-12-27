import { createContext, useContext } from 'react'
import type { AppMode, BookInfo, FiscalYearView } from '../api.js'

/** いま開いている帳簿と会計年度。どの画面からも useWorkspace で読む。 */
export interface Workspace {
  mode: AppMode
  book: BookInfo
  /** 会計年度（古い順）。 */
  years: readonly FiscalYearView[]
  /** 見ている年度。 */
  year: FiscalYearView
  /** 締めた年度を見ているので、変更の操作を出さない。 */
  readOnly: boolean
  selectYear: (year: number) => void
  reloadYears: () => Promise<void>
  /** 事務所モードのみ。帳簿選択画面へ戻る。 */
  closeBook?: () => void
  onBooksChanged: (books: BookInfo[]) => void
  onModeChanged: (mode: AppMode) => void
}

export const WorkspaceContext = createContext<Workspace | null>(null)

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext)
  if (!workspace) throw new Error('WorkspaceContext の外で useWorkspace が呼ばれました')
  return workspace
}
