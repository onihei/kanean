import type {
  FilingItemKind,
  FilingPart,
  FilingSheetGroup,
  FilingSheetItem,
  FormBox,
  Yen,
} from '@kanean/shared'

/** 入力指示書の部品。 */

type Note = string | null

export const CHECKSUM_NOTE = '1円まで同じになる。違えば、送らずに入力を見直す'

export const money = (
  kind: FilingItemKind,
  field: string,
  amount: Yen,
  note: Note = null,
): FilingSheetItem => ({ kind, field, cell: null, value: String(amount), amount, note })

export const text = (
  kind: FilingItemKind,
  field: string,
  value: string,
  note: Note = null,
): FilingSheetItem => ({ kind, field, cell: null, value, amount: null, note })

/** 帳簿に無いので、本人が決めるか入力する欄。 */
export const ask = (field: string, note: Note = null): FilingSheetItem =>
  text('ask', field, '', note)

/** 帳簿や設定に値があれば入力し、無ければ本人に聞く欄。 */
export const known = (
  field: string,
  value: string | null | undefined,
  missing: string,
): FilingSheetItem => (value ? text('input', field, value) : ask(field, missing))

/** 様式の欄。番号があれば名前の前に付ける。 */
export const box = (
  kind: FilingItemKind,
  b: Pick<FormBox, 'box' | 'label' | 'amount'>,
  note?: Note,
): FilingSheetItem => money(kind, b.box ? `${b.box} ${b.label}` : b.label, b.amount, note)

/** 表の1行。欄の名前には行の名前も入れる（表の形を見なくても、どの行の欄か分かるように）。 */
export function tableRow(table: string, row: string, label = row) {
  const at = (column: string, item: FilingSheetItem): FilingSheetItem => ({
    ...item,
    field: `${label} ${column}`,
    cell: { table, row, column },
  })
  return {
    money: (kind: FilingItemKind, column: string, amount: Yen, note?: Note) =>
      at(column, money(kind, column, amount, note)),
    text: (kind: FilingItemKind, column: string, value: string, note?: Note) =>
      at(column, text(kind, column, value, note)),
    ask: (column: string, note?: Note) => at(column, ask(column, note)),
    wide: (column: string, value: string, limit?: number) => at(column, wide(column, value, limit)),
  }
}

export function screen(
  part: FilingPart,
  key: string,
  name: string,
  items: FilingSheetItem[],
  { subject = null, guide = null }: { subject?: Note; guide?: Note } = {},
): FilingSheetGroup {
  return { id: `${part}/${key}`, part, screen: name, subject, guide, items }
}

/** 「全角○文字以内」の欄に入れる文字。半角の英数字とカナは全角にし、入りきらなければ切り詰めて元の名前を添える。 */
export function wide(field: string, value: string, limit = Infinity): FilingSheetItem {
  const full = toFullWidth(value)
  const chars = [...full]
  if (chars.length <= limit) return text('input', field, full)
  return text(
    'input',
    field,
    chars.slice(0, limit).join(''),
    `${limit}文字までの欄。元の名前は「${value}」`,
  )
}

/** 半角カナと濁点は NFKC で全角になり、英数字と記号は半角に寄る。寄った分を全角へ戻す。 */
export const toFullWidth = (value: string): string =>
  value
    .normalize('NFKC')
    .replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
    .replace(/ /g, '　')
