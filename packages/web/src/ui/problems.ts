import { useRef, useState } from 'react'
import { focusInvalid } from './submit.js'

/**
 * 足りない入力・おかしな入力の理由を、登録しようとしたあとから、それぞれの欄の下に出す。
 * 登録のボタンは押せるままにする（灰色で待つと、何が足りないのか分からない）。
 */
export function useProblems<K extends string>(
  problems: Readonly<Partial<Record<K, string | false | null>>>,
) {
  const form = useRef<HTMLFormElement>(null)
  /** 登録しようとしたときに、見逃した欄。まだ登録しようとしていなければ null。 */
  const [passed, setPassed] = useState<readonly K[] | null>(null)
  return {
    form,
    /** 欄の下に出す理由。 */
    of: (key: K): string | undefined =>
      (passed !== null && !passed.includes(key) && problems[key]) || undefined,
    /** 直してほしい所があれば、最初の欄へ移って true を返す。pass の欄は、足りなくても通す。 */
    stop(pass: readonly K[] = []): boolean {
      const found = (Object.keys(problems) as K[]).some((k) => problems[k] && !pass.includes(k))
      setPassed(found ? pass : null)
      if (found) focusInvalid(form.current)
      return found
    },
    clear: () => setPassed(null),
  }
}
