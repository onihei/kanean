import { useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { useDraft } from '../lib/draft.js'
import { Icon } from './Icon.js'
import { isPlainEnter } from './inputs.js'
import { Field } from './layout.js'
import { toastError } from './overlay.js'

/** 欄を離れたとき（1行の欄は Enter でも）に保存し、Esc で打つ前に戻す文字の欄。 */
function useSavedText({
  value,
  multiline = false,
  onSave,
  onError,
}: {
  value: string
  multiline?: boolean
  onSave: (text: string) => Promise<string>
  onError: (e: unknown, typed: { text: string; drop: () => void }) => void
}) {
  const { shown, edited, edit, drop } = useDraft(value)
  const [saved, setSaved] = useState(0)
  const save = async () => {
    if (!edited) return
    try {
      edit(await onSave(shown))
      setSaved((n) => n + 1)
    } catch (e) {
      onError(e, { text: shown, drop })
    }
  }
  return {
    edited,
    /** 保存した回数。 */
    saved,
    input: {
      value: shown,
      onChange: (e: { target: { value: string } }) => edit(e.target.value),
      onBlur: () => void save(),
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        if (isPlainEnter(e) && !multiline) e.currentTarget.blur()
        if (e.key !== 'Escape' || !edited) return
        e.stopPropagation()
        e.preventDefault()
        drop()
      },
    },
  }
}

/** 見出しの付いた欄。保存できなければ理由を下に出し、打った内容は残す。 */
export function SavedField({
  label,
  hint,
  value,
  rows,
  onSave,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  label: ReactNode
  hint?: ReactNode
  value: string | null
  /** 複数行の欄にするときの行数。 */
  rows?: number
  /** 保存して、保存された値（表記を揃えたあとのもの）を返す。 */
  onSave: (text: string) => Promise<string | null>
}) {
  const [failed, setFailed] = useState<{ text: string; reason: string } | null>(null)
  const { input, edited, saved } = useSavedText({
    value: value ?? '',
    multiline: rows !== undefined,
    onSave: async (text) => (await onSave(text)) ?? '',
    onError: (e, { text }) =>
      setFailed({ text, reason: e instanceof Error ? e.message : String(e) }),
  })
  const error = failed?.text === input.value && edited ? failed.reason : ''
  const props = {
    ...input,
    placeholder: rest.placeholder,
    'aria-invalid': error !== '' || undefined,
  }
  return (
    <Field
      label={
        <>
          {label}
          {saved > 0 && !edited && (
            <span key={saved} className="saved-mark" role="status">
              保存しました
            </span>
          )}
        </>
      }
      hint={hint}
      error={error}
    >
      {rows === undefined ? (
        <input autoComplete="off" {...rest} {...props} />
      ) : (
        <textarea rows={rows} disabled={rest.disabled} {...props} />
      )}
    </Field>
  )
}

/** 一覧の中で、名前などをその場で直す欄。触るまでは文字に見える。空にしたときと保存できなかったときは、打つ前に戻す。 */
export function SavedName({
  value,
  label,
  onSave,
}: {
  value: string
  label: string
  onSave: (text: string) => Promise<unknown>
}) {
  const { input } = useSavedText({
    value,
    onSave: async (text) => {
      const name = text.trim()
      if (name && name !== value) await onSave(name)
      return name || value
    },
    onError: (e, { drop }) => {
      toastError(e)
      drop()
    },
  })
  return (
    <span className="saved-name">
      <input className="quiet-input" aria-label={label} autoComplete="off" {...input} />
      <Icon name="pen" size={12} />
    </span>
  )
}

/** 押したらすぐに保存するチェック欄。印は保存を待たずに変え、保存できなければ戻す（onSave は保存できたかを返す）。 */
export function SavedCheck({
  checked,
  onSave,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'> & {
  checked: boolean
  onSave: (checked: boolean) => Promise<boolean>
}) {
  const { shown, edit, drop } = useDraft(checked)
  const save = async (next: boolean) => {
    edit(next)
    if (!(await onSave(next))) drop()
  }
  return (
    <input
      type="checkbox"
      {...rest}
      checked={shown}
      onChange={(e) => void save(e.target.checked)}
    />
  )
}
