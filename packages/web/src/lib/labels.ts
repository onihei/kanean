/** 画面共通のラベル辞書・選択肢定数。 */
import type { AppMode, BusinessCategory } from '../api.js'

/**
 * アプリモードの選択肢（初回選択 ModeSetup と設定 AppModePanel で共用。名称は app-mode spec）。
 * label はモード名、action は初回選択で「行為」として聞くときの見出し。
 */
export const APP_MODE_CHOICES: { mode: AppMode; label: string; action: string; detail: string }[] =
  [
    {
      mode: 'personal',
      label: 'じぶんの帳簿',
      action: '自分の帳簿をつける',
      detail: '帳簿は1冊です。起動すると、そのまま自分の帳簿が開きます。',
    },
    {
      mode: 'office',
      label: '事務所',
      action: '複数の事業者の帳簿を預かる',
      detail: '顧問先ごとに帳簿を分けます。起動するたびに、開く帳簿を選びます。',
    },
  ]

export const SOURCE_LABELS: Record<string, string> = {
  manual: '手入力',
  import: '取込',
  auto_rule: '取込（自動仕訳ルール）',
  auto_institution: '取込（金融機関の既定）',
  depreciation: '減価償却',
  retirement: '固定資産の除却',
  sale: '固定資産の売却',
  proration: '家事按分',
  stock: '棚卸',
  allowance: '貸倒引当金',
  consumption_tax: '消費税の未払計上',
  invoice: '請求書',
  transfer: '口座間振替',
  journal_csv: '仕訳帳の取込',
}
export const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? s
/** 口座やカードの明細から作った仕訳か。 */
export const isImported = (source: string): boolean =>
  source === 'import' || source.startsWith('auto_')

export const ADJ_LABEL: Record<string, string> = { none: '通常', return: '返還', bad_debt: '貸倒' }

/** 表の幅に収めた会社名（株式会社 → ㈱）。 */
export const shortCompany = (name: string): string =>
  name
    .replace('株式会社', '㈱')
    .replace('有限会社', '㈲')
    .replace('合同会社', '(同)')
    .replace('一般社団法人', '(一社)')

/** 表の幅に収めた税区分の名前。税率が付いていれば課税なので、「課税」は省く。 */
export const shortTaxLabel = (label: string): string =>
  label
    .replace(/^課税(売上|仕入)の返還/, '$1返還')
    .replace('課税売上の貸倒れ', '貸倒れ')
    .replace(/^課税(売上|仕入)(?= )/, '$1')
    .replace('（軽減）', '軽')
    .replace('（飲食料品）', '')
    .replace('対象外（仕入）', '対象外')
/** 帳簿の表の税区分。対象外の行には書かない。 */
export const tableTaxLabel = (label: string | null): string => {
  const short = shortTaxLabel(label ?? '')
  return short === '対象外' ? '' : short
}

export const KIND_LABEL: Record<number, string> = {
  1: '第1種',
  2: '第2種',
  3: '第3種',
  4: '第4種',
  5: '第5種',
  6: '第6種',
}

/** 簡易課税の事業区分と、当てはまる主な事業。 */
export const BUSINESS_CATEGORIES: Record<BusinessCategory, string> = {
  1: '卸売業',
  2: '小売業・農林漁業（飲食料品）',
  3: '製造業・建設業・農林漁業',
  4: '飲食店業・事業用資産の売却など',
  5: 'サービス業・運輸通信業・金融保険業',
  6: '不動産業',
}
