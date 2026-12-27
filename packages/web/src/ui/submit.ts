import { flushSync } from 'react-dom'

/** ⌘Enter。打っている欄を決めてから送る（先に送ると、打つ前の値のまま登録してしまう）。 */
export function submitNow(form: HTMLFormElement): void {
  const el = document.activeElement
  flushSync(() => el instanceof HTMLElement && el.blur())
  form.requestSubmit()
  if (document.activeElement === document.body && el instanceof HTMLElement) el.focus()
}

/** 送れなかったとき、直してほしい最初の欄へ移る。ダイアログには、フォームの外（右の試算など）に置いた欄もある。 */
export const focusInvalid = (form: HTMLFormElement | null): void =>
  void requestAnimationFrame(() =>
    (form?.closest('dialog') ?? form)
      ?.querySelector<HTMLElement>(
        '[aria-invalid="true"], .field:has(> .error) :is(input, select, textarea)',
      )
      ?.focus(),
  )
