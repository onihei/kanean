import {
  eraMonthText,
  eraYearText,
  yen,
  type DepreciationRow,
  type FilingSheetGroup,
  type FilingSheetItem,
} from '@kanean/shared'
import { ask, money, screen, text, wide } from './items.js'

/**
 * 「減価償却費の入力」。作成コーナーでは資産を1件ずつ入れ、償却費はコーナーが計算し直す。
 * 入れられる欄は、選んだ「種類等」で変わる。
 */

const SCREEN = '減価償却費の入力'

const yearOf = (date: string): number => Number(date.slice(0, 4))

/** 決算書の科目ごとの、選択肢「細目」。 */
const DETAILS: Readonly<Record<string, string>> = {
  建物: '建物及びその附属設備',
  建物附属設備: '建物及びその附属設備',
  構築物: '構築物',
  船舶: '船舶',
  機械装置: '機械及び装置',
  車両運搬具: '車両及び運搬具',
  工具器具備品: '工具、器具及び備品',
}

/** @param line この画面を開く、決算書（収支内訳書）の欄。 */
export function assetGroups(
  rows: readonly DepreciationRow[],
  year: number,
  line: string,
): FilingSheetGroup[] {
  const guide = `「${line}」の［入力］から「減価償却資産を入力する」。入れたら［入力内容の確認］で償却費を見比べる`
  const lump = rows.filter((r) => r.depreciationMethod === 'lump_sum')
  const startOf = (r: DepreciationRow): number => (r.serviceStart ? yearOf(r.serviceStart) : year)
  const lumpYears = [...new Set(lump.map(startOf))].sort((a, b) => a - b)
  return [
    ...rows
      .filter((r) => r.depreciationMethod !== 'lump_sum')
      .map((r) =>
        screen('statement', `asset/${r.fixedAssetId}`, SCREEN, assetItems(r, year), {
          subject: r.name,
          guide,
        }),
      ),
    ...lumpYears.map((start) =>
      screen(
        'statement',
        `asset/lump-${start}`,
        SCREEN,
        lumpSumItems(
          lump.filter((r) => startOf(r) === start),
          start,
          year,
        ),
        { subject: `一括償却資産（${start}年分）`, guide },
      ),
    ),
  ]
}

function assetItems(r: DepreciationRow, year: number): FilingSheetItem[] {
  const method = r.depreciationMethod
  const special = method === 'minor_special'
  const deferred = r.kind === 'deferred' || r.kind === 'prepaid'
  const earlier = r.acquiredDate !== null && yearOf(r.acquiredDate) < year
  const items: FilingSheetItem[] = [text('select', '減価償却資産の種類等', kindOf(r))]

  if (!special && !deferred) items.push(detailOf(r))
  items.push(wide('減価償却資産の名称', r.name, 16))
  if (!special && !deferred) items.push(wide('面積又は数量', String(r.quantityOrArea), 12))
  items.push(
    r.acquiredDate
      ? text(
          'input',
          '取得年月',
          eraMonthText(r.acquiredDate),
          special ? '年は自動で入る。月だけ入れる' : null,
        )
      : ask('取得年月', '固定資産台帳に取得日が無い'),
  )
  items.push(money('input', '取得価額', r.acquisitionCost))
  if (earlier && !special)
    items.push(
      money(
        'input',
        '前年末未償却残高',
        r.openingBookValue,
        startedThisYear(r, year) ? '事業に使い始めたときの未償却残高' : null,
      ),
    )

  if (method === 'voluntary') {
    items.push(
      text('select', '任意償却', 'チェックする'),
      money('input', '本年中の普通償却費', r.depreciationAmount),
    )
  } else if (!special) {
    items.push(
      r.usefulLife === null
        ? ask('耐用年数', '固定資産台帳に耐用年数が無い')
        : text('input', '耐用年数', String(r.usefulLife)),
    )
    if (r.stage === '改定償却')
      items.push(money('verify', '改定取得価額', r.basis, '［改定取得価額を計算する］を押すと入る'))
    items.push(text('select', '本年中の償却期間', `${r.months ?? 12}月`))
    if (r.disposal) items.push(text('select', '年の途中で除却等', 'チェックする'))
  }

  items.push(text('input', '事業専用割合', String(r.businessUseRatio)))
  const remark = remarkOf(r)
  if (remark) items.push(remark)
  items.push(money('verify', '本年の減価償却費', r.businessAmount))
  // 手放した年の残高は、作成コーナーの表示が帳簿と同じとは限らない。
  if (!special && !r.disposal) items.push(money('verify', '未償却残高', r.closingBookValue))
  return items
}

/** 一括償却資産は、使い始めた年ごとに1件にまとめて入れる。償却費は、合計を3で割った額になる。 */
function lumpSumItems(
  rows: readonly DepreciationRow[],
  start: number,
  year: number,
): FilingSheetItem[] {
  const total = (pick: (r: DepreciationRow) => number) =>
    yen(rows.reduce((sum, r) => sum + pick(r), 0))
  const ratios = new Set(rows.map((r) => r.businessUseRatio))
  const cost = total((r) => r.acquisitionCost)
  // 割合の違う資産をまとめると、割合は取得価額で重みを付けた平均になる。
  const mixed =
    Math.round(
      (rows.reduce((sum, r) => sum + r.acquisitionCost * r.businessUseRatio, 0) / cost) * 100,
    ) / 100
  return [
    text('select', '減価償却資産の種類等', '一括償却資産'),
    text('select', '減価償却資産の細目', `${eraYearText(start)}取得分`),
    money(
      'input',
      '取得価額',
      cost,
      rows.length > 1 ? `${rows.map((r) => r.name).join('・')}の合計` : null,
    ),
    // 1・2年目は取得価額から計算されるので、3年目だけ入れる。
    ...(year === start + 2
      ? [
          money(
            'input',
            '前年末未償却残高',
            total((r) => r.openingBookValue),
          ),
        ]
      : []),
    text(
      'input',
      '事業専用割合',
      String(mixed),
      ratios.size > 1
        ? '割合の違う資産をまとめたので、取得価額で重みを付けた平均。償却費が帳簿と少しずれることがある'
        : null,
    ),
    money(
      'verify',
      '本年の減価償却費',
      total((r) => r.businessAmount),
    ),
    money(
      'verify',
      '未償却残高',
      total((r) => r.closingBookValue),
    ),
  ]
}

const startedThisYear = (r: DepreciationRow, year: number): boolean =>
  r.serviceStart !== null && yearOf(r.serviceStart) === year

function kindOf({ depreciationMethod: method, kind }: DepreciationRow): string {
  if (method === 'minor_special') return '中小企業者の特例対象資産'
  if (kind === 'deferred' || kind === 'prepaid') return '繰延資産'
  if (kind === 'intangible') return '無形固定資産'
  return `建物・車両・機械・備品等（${method === 'declining_balance' ? '定率法' : '定額法'}）`
}

function detailOf(r: DepreciationRow): FilingSheetItem {
  const field = '減価償却資産の細目'
  if (r.kind === 'intangible') return text('select', field, '営業権以外')
  const detail = r.statementItem === null ? undefined : DETAILS[r.statementItem]
  return detail
    ? text('select', field, detail)
    : ask(
        field,
        r.statementItem
          ? `科目は「${r.statementItem}」。いちばん近いものを選ぶ`
          : '固定資産台帳に勘定科目が無い',
      )
}

/** 摘要（全角8文字以内）。措置法28の2・改定償却・均等償却・任意償却は、コーナーが自動で書く。 */
function remarkOf(r: DepreciationRow): FilingSheetItem | null {
  const used = r.used ? '中古' : ''
  if (!r.disposal) return used ? text('input', '摘要', used) : null
  const [, month, day] = r.disposal.date.split('-').map(Number)
  const reason = `${month}月${day}日${r.disposal.kind === 'sale' ? '売却' : '除却'}`
  return wide('摘要', used.length + reason.length <= 8 ? used + reason : reason)
}
