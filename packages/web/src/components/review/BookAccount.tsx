import { foldText, freeName, SERVICE_ACCOUNTS, type ServiceKind } from '@kanean/shared'
import { useState } from 'react'
import { useMasters } from '../../lib/masters.js'
import { openAccounts, sameService } from '../../lib/services.js'
import { Field } from '../../ui/layout.js'

const NEW = 'new'

/**
 * 追加する銀行・カードの明細を、帳簿のどの口座に入れるか。前の会計ソフトから移した口座があれば、その続きにする
 * （同じ銀行の口座が2つできると、残高が割れて合わなくなる）。names は銀行・カードの名前。先頭を、新しく作るときの呼び名にする。
 */
export function useBookAccount(kind: ServiceKind, names: readonly string[]) {
  const masters = useMasters()
  const [picked, pick] = useState<string | null>(null)
  const [name, setName] = useState('')
  const usual = SERVICE_ACCOUNTS[kind][0]
  const open = openAccounts(masters, kind)
  const same = sameService(open, names, kind)
  const choices = open.filter((s) => !s.partner || same.includes(s))
  const guess = same.length === 0 ? NEW : same.length === 1 ? `${same[0].id}` : ''
  const value = picked === NEW || choices.some((s) => `${s.id}` === picked) ? picked! : guess
  const parent = masters.accounts.find((a) => a.name === usual)
  const taken = masters.subAccounts.filter((s) => s.accountId === parent?.id).map((s) => s.name)
  const fresh = value === NEW
  return {
    usual,
    choices,
    value,
    pick,
    fresh,
    name,
    setName,
    /** 呼び名を入れなかったときの名前。 */
    label: freeName(names[0] ?? '', taken),
    problems: {
      account: value === '' && 'どれの続きにするか、新しく作るかを選んでください',
      name:
        fresh &&
        taken.some((t) => foldText(t) === foldText(name.trim())) &&
        'この呼び名の口座は、もうあります',
    },
    input: { subAccountId: fresh ? null : Number(value), name: name.trim() || null },
  }
}

export type BookAccount = ReturnType<typeof useBookAccount>

/** 帳簿の口座を選ぶ欄。選べる口座が無ければ出さない。 */
export function BookAccountField({ book, error }: { book: BookAccount; error?: string }) {
  if (book.choices.length === 0) return null
  return (
    <Field
      label="帳簿のどの口座か"
      error={error}
      hint={!book.fresh && book.value !== '' && 'いままでの仕訳と残高に続けて取り込みます'}
      style={{ width: 300 }}
    >
      <select value={book.value} onChange={(e) => book.pick(e.target.value)}>
        {book.value === '' && (
          <option value="" disabled>
            選んでください
          </option>
        )}
        {book.choices.map((s) => (
          <option key={s.id} value={s.id}>
            {s.accountName !== book.usual && `${s.accountName}の`}「{s.name}」の続きにする
          </option>
        ))}
        <option value={NEW}>新しい口座を作る</option>
      </select>
    </Field>
  )
}
