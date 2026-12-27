import {
  eraYearText,
  yen,
  type BlueStatementReport,
  type FilingSheetGroup,
  type FilingSheetItem,
  type FormBox,
  type PartnerBreakdown,
  type PersonBreakdown,
} from '@kanean/shared'
import { ask, box, known, money, screen, tableRow, text, wide } from './items.js'
import type { FilingProfile } from './sheet.js'

/** 青色申告決算書と収支内訳書で、入れるものが同じ画面。 */

export function startScreen(
  year: number,
  document: string,
  submission: FilingSheetItem,
): FilingSheetGroup {
  return screen(
    'statement',
    'start',
    '作成する申告書等の選択',
    [
      submission,
      text(
        'select',
        '作成する申告書等',
        `${eraYearText(year)}分の「決算書・収支内訳書（＋所得税）」`,
        '「所得税」から始めると、決算書は作られない',
      ),
      text('select', '作成する決算書・収支内訳書', document),
      text('select', `${document}の種類`, '営業等所得がある方'),
    ],
    {
      guide:
        'トップの［作成開始］から、質問に答えて進む。途中でやめるときは［ここまでの入力内容を保存する］',
    },
  )
}

export const askSubmission = ask(
  '提出方法',
  'e-Tax で送るか、印刷して出すか。マイナンバーカードの有無も聞かれる',
)

/** 「6月10日」。 */
export const monthDay = (date: string): string =>
  `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`

export const periodItem = ({ period: { from, to } }: BlueStatementReport): FilingSheetItem =>
  text(
    'select',
    '期間',
    `${monthDay(from)}から${monthDay(to)}まで`,
    from.endsWith('-01-01') ? '年の途中で開業や廃業をしたときは、その日に直す' : '開業した日から',
  )

/** 売上先・仕入先の明細。金額の大きい順に count 件までを1件ずつ、残りは合計で入れる。 */
export function partnerItems(
  kind: '売上先' | '仕入先',
  column: string,
  b: PartnerBreakdown,
  count: number,
): FilingSheetItem[] {
  const top = b.rows.slice(0, count)
  if (top.length === 0) return []
  const rest = yen(b.total - top.reduce((sum, r) => sum + r.amount, 0))
  return [
    ...top.flatMap((r) => {
      const at = tableRow(kind, r.name)
      return [
        ...(r.invoiceRegNo
          ? [at.text('input', '登録番号又は法人番号', r.invoiceRegNo.replace(/^T/, ''))]
          : []),
        at.wide(`${kind}名`, r.name, 28),
        ...(r.address ? [at.wide('所在地', r.address, 40)] : []),
        at.money('input', column, r.amount),
      ]
    }),
    ...(rest !== 0 ? [money('input', `上記以外の${kind}の計`, rest)] : []),
  ]
}

const NAME_FROM_ENTRY = '仕訳の取引先に名前を入れると、ここに入る'

/** 給料賃金と専従者給与。count 人までを1人ずつ、残りは「その他」にまとめる。 */
export function wageItems(
  table: '給料賃金' | '専従者給与',
  { rows, total }: PersonBreakdown,
  { count = Infinity, pay, about }: { count?: number; pay: string; about: string },
): FilingSheetItem[] {
  if (rows.length === 0) return []
  const rest = rows.slice(count)
  return [
    ...rows.slice(0, count).flatMap((r, i) => {
      const at = tableRow(table, r.name ?? `${i + 1}人目`)
      return [
        r.name ? at.wide('氏名', r.name, 12) : at.ask('氏名', NAME_FROM_ENTRY),
        at.ask(about),
        at.money('input', pay, r.amount, '賞与があれば分けて入れる'),
        at.ask('源泉徴収税額', '年末調整をした後の額'),
      ]
    }),
    ...(rest.length > 0
      ? [
          money(
            'input',
            `その他（${rest.length}人分）`,
            yen(rest.reduce((sum, r) => sum + r.amount, 0)),
          ),
        ]
      : []),
    money('verify', `${table}の合計`, total),
  ]
}

/** 利子割引料。金融機関のほかから借りた分だけ、借入先ごとに入れる。 */
export function interestItems({
  interest: { rows, rest, total },
}: BlueStatementReport): FilingSheetItem[] {
  if (total === 0 && rows.length === 0) return []
  return [
    ...(rest !== 0
      ? [
          money(
            'input',
            '金融機関に支払った利子割引料',
            rest,
            '金融機関のほかから借りていれば、その分は支払先ごとに分けて入れる',
          ),
        ]
      : []),
    ...rows.flatMap((r) => {
      const at = tableRow('金融機関を除く利子割引料', r.name)
      return [
        at.wide('支払先の氏名（名称）', r.name),
        r.address
          ? at.wide('支払先の住所', r.address)
          : at.ask('支払先の住所', '取引先の住所に入れると、ここに入る'),
        r.outstanding === null
          ? at.ask('期末現在の借入金等の金額')
          : at.money('input', '期末現在の借入金等の金額', r.outstanding),
        at.money('input', '本年中の利子割引料', r.paid),
        at.money('input', '左のうち必要経費算入額', r.amount),
      ]
    }),
    money('verify', '利子割引料の合計', total),
  ]
}

/** 税理士・弁護士などに払った報酬。損益では「税理士等の報酬」の行になる。 */
export function feeItems({ professionalFees: { rows } }: BlueStatementReport): FilingSheetItem[] {
  if (rows.length === 0) return []
  return [
    ...rows.flatMap((r, i) => {
      const at = tableRow('税理士・弁護士等の報酬', r.name ?? `${i + 1}件目`)
      return [
        r.name
          ? at.wide('支払先の氏名（名称）', r.name)
          : at.ask('支払先の氏名（名称）', NAME_FROM_ENTRY),
        r.address
          ? at.wide('支払先の住所', r.address)
          : at.ask('支払先の住所', '取引先の住所に入れると、ここに入る'),
        at.money('input', '本年中の報酬等の金額', r.paid),
        at.money('input', '左のうち必要経費算入額', r.amount),
        at.money(
          'input',
          '源泉徴収税額',
          r.withholding,
          r.withholding === 0 ? '報酬から所得税を差し引いて払っていれば、その額' : null,
        ),
      ]
    }),
    money('verify', '報酬の合計', feeTotal(rows)),
  ]
}

export const FEE_GUIDE = '「任意科目」の1行目で「税理士等の報酬」を選び、［入力］で開く'

const feeTotal = (rows: BlueStatementReport['professionalFees']['rows']) =>
  yen(rows.reduce((sum, r) => sum + r.amount, 0))

/** 士業への報酬を引いた後の、損益の行。報酬が無ければ、帳簿の行のまま。 */
export function withoutFees({ pl, professionalFees: { lines } }: BlueStatementReport): FormBox[] {
  const labels = new Set(pl.expenses.map((e) => e.label))
  // 様式の空欄に入りきらない科目は、雑費に合わせてある。
  const feeIn = (e: FormBox) =>
    lines.reduce(
      (sum, l) =>
        l.label === e.label || (e.code === 'AOIRO.PL.EXP_MISC' && !labels.has(l.label))
          ? sum + l.amount
          : sum,
      0,
    )
  return pl.expenses.map((e) => ({ ...e, amount: yen(e.amount - feeIn(e)) }))
}

/** 「税理士等の報酬」の行。専用の画面から入る。 */
export const feeLine = ({ professionalFees: { rows } }: BlueStatementReport): FilingSheetItem[] =>
  rows.length === 0
    ? []
    : [box('verify', { box: null, label: '税理士等の報酬', amount: feeTotal(rows) })]

/** 地代家賃は2件まで。3件以上あれば、2件目に「ほか」としてまとめる。 */
export function rentItems({ rent }: BlueStatementReport): FilingSheetItem[] {
  if (rent.rows.length === 0) return []
  const [first, second, ...others] = rent.rows
  const rows = [first, ...(second ? [others.length > 0 ? merge(second, others) : second] : [])]
  return [
    ...rows.flatMap((r, i) => {
      const at = tableRow('地代家賃', r.name ?? `${i + 1}件目`)
      return [
        r.name
          ? at.wide('支払先の氏名（名称）', r.name, 28)
          : at.ask('支払先の氏名（名称）', '家賃の仕訳に取引先を付けると、ここに入る'),
        r.address ? at.wide('支払先の住所', r.address, 28) : at.ask('支払先の住所'),
        at.ask('賃借物件', '「事務所」「駐車場」など、14文字まで'),
        at.money('input', '賃借料', r.paid),
        at.money(
          'input',
          '左の賃借料のうち必要経費算入額',
          r.amount,
          r.amount === r.paid ? null : '家事按分をした後の額',
        ),
      ]
    }),
    money('verify', '地代家賃の合計', rent.total),
  ]
}

type RentRow = BlueStatementReport['rent']['rows'][number]

function merge(second: RentRow, others: readonly RentRow[]): RentRow {
  const total = (pick: (r: RentRow) => number) =>
    yen([second, ...others].reduce((sum, r) => sum + pick(r), 0))
  return {
    ...second,
    name: `${second.name ?? '支払先'}ほか`,
    paid: total((r) => r.paid),
    amount: total((r) => r.amount),
  }
}

/** 様式に印字の無い科目の、入れ方。 */
export const BLANK_LINE_NOTE = '「任意科目」の行に、名前と金額を入れる'

/** 決算書に書き添えること。 */
export const specialNoteItems = ({ specialNotes }: BlueStatementReport): FilingSheetItem[] =>
  specialNotes ? [text('input', '本年中における特殊事情', specialNotes)] : []

const MISSING = '設定の「事業者」に入れると、ここに入る'

export const ownerScreen = (p: FilingProfile): FilingSheetGroup =>
  screen(
    'statement',
    'owner',
    '住所・氏名等の入力',
    [
      text('select', '納税地', '住所地', '事業所を納税地にする届出をしていれば「事業所等」'),
      known('住所（自宅）', p.address, MISSING),
      ask('事業所の所在地', '自宅と同じなら［住所（自宅）と同じ］を押す'),
      known('提出先税務署', p.taxOffice, MISSING),
      known('氏名（漢字）', p.ownerName, MISSING),
      known('氏名（カナ）', p.ownerNameKana, MISSING),
      known('電話番号', p.phone, MISSING),
      p.industry ? wide('業種名又は職業', p.industry) : ask('業種名又は職業', MISSING),
      ...(p.businessName ? [wide('屋号', p.businessName)] : []),
    ],
    {
      guide:
        '次の画面で［入力データをダウンロードする］を押して保存してから、［所得税の申告書作成はこちら］へ進む',
    },
  )
