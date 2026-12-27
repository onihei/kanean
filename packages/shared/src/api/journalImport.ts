/**
 * ほかの会計ソフトが書き出した仕訳帳（CSV）の取り込み。
 *
 * 画面は、ファイルと選び方（{@link JournalImportPlan}）を渡して試し読み（POST /journal-imports/preview）を
 * 繰り返し、同じものを渡して取り込む（POST /journal-imports）。サーバーは途中の状態を持たない。
 */
import type { ParseError } from './imports.js'

/** 仕訳の片側（借方・貸方）ごとにある項目。 */
export type JournalItem = 'account' | 'sub' | 'partner' | 'department' | 'tax' | 'amount'

/** 仕訳帳の列の意味。向きの付かない項目は、借方と貸方に共通の列か、1行に片側だけを書く形の列。 */
export type JournalColumn =
  | 'date'
  /** 伝票番号・取引番号。同じ番号の行が続けば、1つの仕訳とみなす。 */
  | 'slip'
  | 'text'
  | 'memo'
  /** 品目。摘要の無い仕訳に補う。 */
  | 'item'
  /** 1行が仕訳のどこに当たるかを表す番号（2000・2110 など）。 */
  | 'flag'
  /** その行が借方か貸方か。 */
  | 'side'
  | JournalItem
  | `debit.${JournalItem}`
  | `credit.${JournalItem}`

export interface JournalLayout {
  /** 見出しの行。無い形なら null。 */
  header: string[] | null
  /** 列ごとの意味。null は読まない列。 */
  roles: (JournalColumn | null)[]
}

/** ファイルの科目を、帳簿のどこに入れるか。 */
export type JournalAccountTarget =
  | { kind: 'use'; accountId: number; subAccountId: number | null }
  /** この科目の下に、ファイルの科目名で補助科目を作って入れる（銀行やカードの名前が科目になっているとき）。 */
  | { kind: 'sub'; accountId: number }
  /** ファイルと同じ名前の科目を作る。statementItemId は決算書の科目。null は経費の空いている行。 */
  | { kind: 'new'; statementItemId: number | null }

/** 取り込み方。書いていない項目は、推測に従う。 */
export interface JournalImportPlan {
  layout?: JournalLayout | null
  /** ファイルの科目名 → 入れる先。 */
  accounts?: Record<string, JournalAccountTarget>
  /** ファイルの科目名 → 補助科目名 → 帳簿の補助科目。null は同じ名前で作る。 */
  subs?: Record<string, Record<string, number | null>>
  /** ファイルの税区分名 → 帳簿の税区分。null は科目の既定。 */
  taxes?: Record<string, number | null>
  /** 取り込む年度（西暦）。 */
  years?: number[]
  /** そのうち、前の会計ソフトで申告を済ませた年度。 */
  filed?: number[]
  /** 同じ日・同じ科目・同じ金額の仕訳が帳簿にあっても取り込む。 */
  keepSame?: boolean
}

/** 年度ごとの、取り込めるか。 */
export interface JournalImportYear {
  year: number
  count: number
  /**
   * open（ある年度に入れる）・new（年度を新しく作る）。ほかは取り込めない理由:
   * closed（締めた年度）・before（いちばん古い年度を締めてあるので、その前に足せない）・
   * opening（いちばん古い年度に開始残高を入れてあるので、その前に足せない）・gap（帳簿の年度とつながらない）・future（まだ来ていない年）。
   */
  state: 'open' | 'new' | 'closed' | 'before' | 'opening' | 'gap' | 'future'
  chosen: boolean
  /** 前の会計ソフトで申告を済ませた年度にする。null は、まだ終わっていない年など、聞くまでもない年。 */
  filed: boolean | null
}

export interface JournalImportAccount {
  name: string
  /** この科目を使っている行の数。 */
  count: number
  /** 借方・貸方の合計。 */
  debit: number
  credit: number
  /** null は、選んでもらわないと決められない。 */
  target: JournalAccountTarget | null
  /** 名前が同じ・ふだんの呼び名から分かった・名前の形からの推測。人が選んだものは 'chosen'。 */
  by: 'same' | 'word' | 'guess' | 'chosen' | null
}

export interface JournalImportSub {
  account: string
  name: string
  count: number
  /** 入れる先の科目。補助科目の選択肢を出すのに使う。 */
  accountId: number
  /** null は、同じ名前で作る。 */
  subAccountId: number | null
}

export interface JournalImportTax {
  name: string
  count: number
  /** null は、科目の既定に従う。 */
  taxCategoryId: number | null
  /** 読み取れなかった名前。 */
  unknown: boolean
}

/** 試し読みで見せる仕訳。 */
export interface JournalImportEntry {
  /** ファイルの行番号。 */
  rowNo: number
  date: string
  slipNo: string
  description: string
  lines: {
    side: 'debit' | 'credit'
    account: string
    sub: string | null
    partner: string | null
    tax: string | null
    amount: number
  }[]
}

export interface JournalImportReading {
  /** ファイルから読み取った仕訳の数と、いまの選び方で取り込む数。 */
  total: number
  count: number
  /** ファイルの仕訳の期間。 */
  from: string
  to: string
  /** 取り込む仕訳の金額の合計。 */
  amount: number
  years: JournalImportYear[]
  /** 科目・補助科目・税区分・取引先・部門は、これから取り込む仕訳に出てくるものだけ。 */
  accounts: JournalImportAccount[]
  /** 帳簿にまだ無い補助科目。 */
  subs: JournalImportSub[]
  taxes: JournalImportTax[]
  /** 新しく登録する取引先と部門の名前。 */
  partners: string[]
  departments: string[]
  entries: JournalImportEntry[]
  /** 前に取り込んだものと同じなので飛ばす数。 */
  known: number
  /** 帳簿に同じ日・同じ科目・同じ金額の仕訳がある数。 */
  same: number
  /** 取り込む期間に、帳簿にもうある仕訳の数（同じ内容のものを除く）。 */
  existing: number
  /** 仮払消費税・仮受消費税を使っている（税抜経理）。 */
  taxExcluded: boolean
  errors: ParseError[]
  errorCount: number
}

export interface JournalImportPreview {
  layout: JournalLayout
  /** もとの表の先頭の数行。 */
  sample: string[][]
  /** 読むのに足りない列。 */
  lacking: string[]
  /** 足りない列が無いときの、読み取った中身。 */
  reading: JournalImportReading | null
}

export interface JournalImportResult {
  id: number
  count: number
  years: { year: number; count: number; isNew: boolean; filed: boolean }[]
  /** 新しく作った科目・補助科目・取引先・部門の数。 */
  made: { accounts: number; subAccounts: number; partners: number; departments: number }
  /** これからの明細の科目を推測するのに覚えた摘要の数。 */
  learned: number
  /** 取り込んだ最初の年度に開始残高が無い。 */
  needsOpening: boolean
  /** 固定資産か減価償却の仕訳がある。台帳は仕訳帳からは作れない。 */
  hasAssets: boolean
  /** 償却した分を資産の科目から直接引く仕訳帳だったので、この帳簿の償却もそれに合わせた。 */
  directMethod: boolean
}

/** これまでの取り込み。 */
export interface JournalImportView {
  id: number
  fileName: string
  importedAt: string
  /** 帳簿に残っている仕訳の数と、その期間。 */
  count: number
  from: string | null
  to: string | null
  /** 取り込んだあとに直した仕訳の数。 */
  edited: number
  /** 締めた年度の仕訳があって、取り消せない。 */
  closed: boolean
}
