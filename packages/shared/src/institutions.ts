import type { ServiceKind } from './api/masters.js'
import { foldText } from './text.js'

/** 明細を取り込む口座を置く勘定科目。先頭は、新しく作るときの科目。 */
export const SERVICE_ACCOUNTS: Record<ServiceKind, readonly [string, ...string[]]> = {
  bank: ['普通預金', '当座預金', '定期預金', 'その他の預金'],
  card: ['未払金'],
  ec: ['未払金'],
}

/** もう使われている名前を避けた呼び名。同じ銀行の2つ目の口座は「楽天銀行 2」になる。 */
export function freeName(label: string, taken: readonly string[]): string {
  const used = new Set(taken.map(foldText))
  let name = label
  for (let n = 2; used.has(foldText(name)); n++) name = `${label} ${n}`
  return name
}

/**
 * よく使われる銀行・カード。明細の CSV の形は各社が変えるので持たず、中身から読み取る（csv-format §8）。
 * 名前で見つけられるようにすることと、口座からの引き落としがどのカードの支払いかを見分けることのために持つ。
 */
export interface Institution {
  name: string
  kind: 'bank' | 'card'
  /** 名前の変わった銀行の、前の名前。 */
  former?: string
  /** 口座の明細に出る、引き落としの名義。小さいカナ・長音・全角半角の違いは、照合のときにそろえる。 */
  payeeNames?: readonly string[]
}

const bank = (name: string, former?: string): Institution => ({
  name,
  kind: 'bank',
  ...(former && { former }),
})
const card = (name: string, ...payeeNames: string[]): Institution => ({
  name,
  kind: 'card',
  payeeNames,
})

export const INSTITUTIONS: readonly Institution[] = [
  bank('三井住友銀行'),
  bank('みずほ銀行'),
  bank('ゆうちょ銀行'),
  bank('りそな銀行'),
  bank('埼玉りそな銀行'),
  bank('楽天銀行'),
  bank('PayPay銀行'),
  bank('ドコモSMTBネット銀行', '住信SBIネット銀行'),
  bank('GMOあおぞらネット銀行'),
  bank('ソニー銀行'),
  bank('auじぶん銀行'),
  bank('イオン銀行'),
  bank('PayPay'),
  card('三井住友カード', 'ミツイスミトモカード'),
  card('楽天カード', 'ラクテンカード'),
  card('JCBカード', 'JCB', 'ジェーシービー', 'ジエーシービー'),
  card('セゾンカード', 'クレディセゾン', 'セゾンカード'),
  card('エポスカード', 'エポスカード', 'エポス'),
  card('イオンカード', 'イオンカード', 'イオンフィナンシャル', 'イオンクレジット'),
  card('PayPayカード', 'ペイペイカード'),
  card('dカード', 'ディーカード'),
  card('au PAY カード', 'エーユーペイカード', 'auフィナンシャル', 'エーユーフィナンシャル'),
  card('ビューカード', 'ビューカード'),
  card('アメリカン・エキスプレス', 'アメリカンエキスプレス', 'アメックス', 'AMEX'),
  card(
    'ダイナースクラブカード',
    'ダイナース',
    '三井住友トラストクラブ',
    'ミツイスミトモトラストクラブ',
  ),
  card('オリコカード', 'オリコ', 'オリエントコーポレーション'),
  card('ライフカード', 'ライフカード'),
  card('ジャックスカード', 'ジャックス'),
]

/** 登録した名前（「三井住友カード 仕事用」など）が、どの銀行・カードを指すか。 */
export const institutionOf = (name: string): Institution | undefined =>
  INSTITUTIONS.filter((i) => name.includes(i.name)).sort((a, b) => b.name.length - a.name.length)[0]
