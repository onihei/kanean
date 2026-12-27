import { assetKindOf, DEPRECIATION_METHOD_LABELS, eraMonthText } from '@kanean/shared'
import type { OpeningShift } from '@kanean/shared'
import type {
  AssetAccountCheck,
  AssetKind,
  AssetPreview,
  DepreciationMethod,
  DisposalKind,
  FixedAssetView,
} from '../api.js'
import { yen } from './format.js'

/** 固定資産の画面の言葉と、耐用年数の選択肢。 */

export const methodLabel = (method: string): string => DEPRECIATION_METHOD_LABELS[method] ?? method

/** 耐用年数で計算するしかたか。 */
export const usesLife = (method: string): boolean =>
  !['lump_sum', 'minor_special', 'voluntary'].includes(method)

/** 「定額法 4年」。年数を使わないしかたは名前だけ。 */
export const methodText = ({
  depreciationMethod: method,
  usefulLife,
}: Pick<FixedAssetView, 'depreciationMethod' | 'usefulLife'>): string =>
  usefulLife !== null && usesLife(method)
    ? `${methodLabel(method)} ${usefulLife}年`
    : methodLabel(method)

/** 償却のしかたを選ぶところの説明。 */
export const METHOD_NOTES: Record<DepreciationMethod, string> = {
  minor_special: 'ぜんぶその年の経費（1年に300万円まで）',
  lump_sum: '3年で3分の1ずつ',
  straight_line: '毎年、同じ額ずつ',
  declining_balance: 'はじめに多く、だんだん少なく',
  old_straight_line: '2007年3月までに取得した物の計算',
  voluntary: '好きな年に、好きな額だけ',
  equal: '決めた年数で、毎月同じ額ずつ',
}

/** 選んだときに知っておくこと。 */
export const METHOD_CAUTIONS: Partial<Record<DepreciationMethod, string>> = {
  minor_special: '経費にしたあとも、市区町村への償却資産税の申告には入れます。',
  lump_sum: '償却資産税の申告には入れません。途中で手放しても、3年の償却をそのまま続けます。',
  declining_balance:
    '使うには税務署への届出が要ります（初めて持つ種類の資産なら、翌年の3月15日まで）。同じ種類の資産をもう定額法で償却しているなら、その年の3月15日までに変更の申請をします。どちらも出していなければ定額法です。',
}

// --- 種類（耐用年数） ----------------------------------------------------------

/** 主な減価償却資産の耐用年数表（国税庁）。 */
export const USEFUL_LIFE_TABLE =
  'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/pdf/2100_01.pdf'

/** 礼金・権利金などを経費にする年数（所得税基本通達50-3）。 */
export const PREPAID_YEARS = 'https://www.nta.go.jp/law/tsutatsu/kihon/shotoku/08/14.htm'

export interface AssetPreset {
  label: string
  /** 科目の名前。 */
  account: string
  /** 新品の耐用年数（減価償却資産の耐用年数等に関する省令 別表第一・第三）。null は年数を使わない。 */
  life: number | null
  /** 名称にあれば、この種類とみる言葉。 */
  words?: RegExp
  /** ほかの種類かもしれない言葉（「事務所」のエアコンなど）。words に当たる種類が無いときだけ使う。 */
  hints?: RegExp
}

const preset =
  (account: string) =>
  (label: string, life: number | null, words?: RegExp, hints?: RegExp): AssetPreset => ({
    label,
    account,
    life,
    words: words && loose(words),
    hints: hints && loose(hints),
  })

/** 銀行の明細は小さいカナを大きく書くので（フクゴウキ、キヤビネツト）、両方をそろえてから比べる。 */
const LARGE_KANA: Record<string, string> = {
  ァ: 'ア',
  ィ: 'イ',
  ゥ: 'ウ',
  ェ: 'エ',
  ォ: 'オ',
  ッ: 'ツ',
  ャ: 'ヤ',
  ュ: 'ユ',
  ョ: 'ヨ',
}
const enlarge = (text: string): string =>
  text.replace(/[ァィゥェォッャュョ]/g, (c) => LARGE_KANA[c])
const loose = (words: RegExp): RegExp => new RegExp(enlarge(words.source))

const equipment = preset('工具器具備品')
const vehicle = preset('車両運搬具')
const building = preset('建物')
const facility = preset('附属設備')
const structure = preset('構築物')

const DESK = /机|デスク(?!トップ)|チェア|椅子|いす|キャビネット|ロッカー|書棚|本棚/
const DISPLAY_CASE = /陳列|ショーケース|什器/
/** 普通車も軽自動車も作っているメーカー。 */
const BOTH_CARS = /ホンダ|日産|ニッサン|スズキ|ダイハツ|スバル|三菱自動車/

export const ASSET_PRESETS: readonly AssetPreset[] = [
  equipment(
    'パソコン',
    4,
    /パソコン|ノートpc|デスクトップ|macbook|imac|mac ?(mini|studio|pro)|thinkpad|surface|laptop|\bpc\b/,
  ),
  equipment(
    'モニター・プリンターなどの周辺機器',
    5,
    /モニタ|ディスプレイ|プリンタ|スキャナ|ルータ|\bnas\b/,
  ),
  equipment('サーバー', 5, /サーバ/),
  equipment('コピー機・複合機・レジ', 5, /コピー(機|キ)|複合機|フクゴウキ|レジ(?!ャ)/),
  equipment(
    'カメラ・レンズ・ドローン',
    5,
    /カメラ|レンズ|ドローン|\beos\b|nikon|gopro|\bdji\b|α ?\d/,
  ),
  equipment('テレビ・音響機器', 5, /テレビ|スピーカ|マイク(?!ロ)|ミキサ|アンプ/),
  equipment('机・いす・収納（金属製）', 15, DESK),
  equipment('机・いす・収納（木製など）', 8, DESK),
  equipment('応接セット', 8, /応接|ソファ/),
  equipment('エアコン・暖房機器', 6, /エアコン|冷房|暖房|ストーブ/),
  equipment('冷蔵庫・洗濯機', 6, /冷蔵庫|レイゾウコ|洗濯機|センタクキ|冷凍庫/),
  equipment('カーテン・寝具', 3, /カーテン|寝具/),
  equipment('陳列だな・ショーケース', 8, undefined, DISPLAY_CASE),
  equipment('冷蔵・冷凍ショーケース', 6, /(冷蔵|冷凍).*ケース/),
  equipment('ビジネスホン・ボタン電話', 6, /ビジネスホン|電話機/),
  equipment('看板', 3, /看板|カンバン|ネオン/),
  equipment('時計', 10, /時計/),
  equipment('金庫', 20, /(?<!信用)金庫/),
  equipment('美容・理容機器', 5, /シャンプー台|セット椅子/, /美容|理容/),
  equipment('楽器', 5, /楽器|ピアノ|ギター/),
  equipment('スポーツ用具', 3, /トレーニング/, /スポーツ/),
  equipment('試験・測定機器', 5, /測定|計測/),
  equipment('自動販売機', 5, /自動販売機|自販機/),
  equipment('切削工具', 2, /切削/),
  vehicle(
    '普通自動車',
    6,
    /乗用車|普通(自動)?車|プリウス|カローラ|ヤリス|アルファード|フィット|マツダ ?\d|cx-\d|レクサス|bmw|ベンツ|アウディ|テスラ/,
    new RegExp(`(?<!自転|駐|台)車|カー(?!ド|ペ|テ)|トヨタ|マツダ|${BOTH_CARS.source}`),
  ),
  vehicle(
    '軽自動車',
    4,
    /軽(自動車|トラ|バン|四輪)|n-?(box|wgn|van)|タント|ムーヴ|ワゴンr|スペーシア|ハスラー|ジムニー/,
    BOTH_CARS,
  ),
  vehicle('トラック・貨物用のバン', 5, /トラック|ハイエース|貨物|(?<!カン)バン$/),
  vehicle('バイク', 3, /バイク|二輪|スクーター|(スーパー|クロス)カブ/),
  vehicle('自転車', 2, /自転車|ジテンシャ/),
  vehicle('フォークリフト', 4, /フォークリフト/),
  preset('ソフトウェア')(
    'ソフトウェア',
    5,
    /ソフトウェア|ライセンス|アプリ|システム開発/,
    /ソフト(?!バンク)/,
  ),
  preset('開業費')('開業費', null, /開業/),
  preset('長期前払費用')('事務所・店舗の礼金・権利金', 5, /礼金|権利金|更新料|立退料/),
  building('木造（事務所）', 24, /木造/, /事務所/),
  building('木造（店舗・住宅）', 22, /木造/, /店舗|住宅|自宅/),
  building('木造（飲食店）', 20, /木造/),
  building('鉄筋コンクリート（事務所）', 50, /鉄筋/, /マンション|ビル/),
  building('鉄筋コンクリート（住宅）', 47, /鉄筋/, /マンション/),
  building('鉄筋コンクリート（店舗）', 39, /鉄筋/),
  building('鉄骨 4mm超（事務所）', 38, /鉄骨/),
  building('鉄骨 4mm超（店舗・住宅）', 34, /鉄骨/),
  building('鉄骨 3mm超4mm以下（事務所）', 30, /鉄骨/),
  building('鉄骨 3mm超4mm以下（店舗・住宅）', 27, /鉄骨/),
  building('鉄骨 3mm以下（事務所）', 22, /プレハブ|鉄骨/),
  building('鉄骨 3mm以下（店舗・住宅）', 19, /プレハブ|鉄骨/),
  facility('電気設備・照明設備', 15, /電気工事|電気設備|照明/),
  facility('給排水・衛生・ガス設備', 15, /給排水|トイレ|ガス設備|水道工事/),
  facility('建物に組み込む冷暖房設備', 13, /空調/),
  facility('間仕切り（簡易なもの）', 3, /間仕切り|パーテ/),
  facility('間仕切り（そのほか）', 15, /間仕切り/),
  facility('店用の簡易な装備', 3),
  structure('駐車場などの舗装（アスファルト）', 10, /舗装/, /駐車場/),
  structure('駐車場などの舗装（コンクリート）', 15, /舗装/, /駐車場/),
]

/** 名称に「カメラ」などが入るが、買った店の名前でしかないもの。 */
const SHOPS = /(ヨドバシ|ビツク)[ ・]?カメラ|カメラの|パソコン(工房|の?ドスパラ)/g

/** 名称から、種類の見当を付ける。 */
export function guessPresets(name: string, limit = 3): AssetPreset[] {
  const text = enlarge(name.normalize('NFKC').toLowerCase()).replace(SHOPS, '')
  const by = (key: 'words' | 'hints') =>
    text.trim() === '' ? [] : ASSET_PRESETS.filter((p) => p[key]?.test(text))
  const sure = by('words')
  return (sure.length > 0 ? sure : by('hints')).slice(0, limit)
}

/** 台帳に入れる資産の科目か。 */
export const isAssetAccount = (account: { category: string; statementItem: string }): boolean =>
  assetKindOf(account) !== null

/** 次の管理番号（A-004 の次は A-005）。番号を付けていない台帳では空。 */
export function nextManagementNo(assets: readonly Pick<FixedAssetView, 'managementNo'>[]): string {
  const last = assets.findLast((a) => /\d$/.test(a.managementNo ?? ''))?.managementNo
  return last?.replace(/\d+$/, (n) => String(Number(n) + 1).padStart(n.length, '0')) ?? ''
}

// --- 一覧 --------------------------------------------------------------------

/** 前の年までに手放していて、この年度の帳簿には出てこない。 */
export const isPast = ({ disposal, current }: FixedAssetView, year: number): boolean =>
  disposal !== null && Number(disposal.date.slice(0, 4)) < year && current === null

export interface AssetStatus {
  text: string
  kind: '' | 'warn' | 'info'
}

/** 名前の横に付ける印。ふつうに償却している資産には付けない。 */
export function statusOf(asset: FixedAssetView, year: number): AssetStatus | null {
  const { disposal, supported, current, bookValue, depreciationMethod } = asset
  if (disposal)
    return {
      text: `${disposal.date.startsWith(`${year}-`) ? `${Number(disposal.date.slice(5, 7))}月に` : ''}${disposalLabel(disposal.kind, asset.kind)}`,
      kind: '',
    }
  if (!supported) return { text: '計算できません', kind: 'warn' }
  if (Number((asset.businessStartDate ?? '').slice(0, 4)) > year)
    return { text: 'まだ使っていない', kind: '' }
  if (current === null && depreciationMethod !== 'voluntary' && bookValue <= 1)
    return { text: '償却済み', kind: '' }
  return null
}

/** 手放したことを記録できるか。開業費などは物ではないので、手放すことが無い。 */
export const canDispose = ({ disposal, kind }: FixedAssetView): boolean =>
  disposal === null && kind !== 'deferred'

/** 手放し方の名前。礼金・権利金は物ではないので、借りるのをやめたとき。 */
export const disposalLabel = (kind: DisposalKind, asset: AssetKind): string =>
  kind === 'sale' ? '売却' : asset === 'prepaid' ? '解約' : '除却'

// --- 帳簿との照合 -------------------------------------------------------------

const ACCUMULATED = '減価償却累計額'

export interface CheckContext {
  /** 台帳に無い購入が残っている。 */
  waiting: boolean
  /** この帳簿の最初の年度。開始残高は、前の年の決算書から自分で入れたもの。 */
  first: boolean
  /** 開始残高を台帳に合わせるために動かす額。 */
  shifts: readonly OpeningShift[]
  /** 台帳の計算に当てはまらない、減価償却費の仕訳がある。 */
  doubled: boolean
}

const near = (a: number, b: number, slack: number): boolean => Math.abs(a - b) <= slack

/** 帳簿の残高が、台帳と違うか。前の会計ソフトとの端数処理の違いは、違いに数えない。 */
export const differs = ({ books, register, slack }: AssetAccountCheck): boolean =>
  !near(books, register, slack)

/** 帳簿と台帳の残高が違う科目について、考えられること。開始残高を台帳に合わせれば消える差は、まとめて書くので空。 */
export function checkCause(
  { accountId, accountName, books, register, opening }: AssetAccountCheck,
  { waiting, first, shifts, doubled }: CheckContext,
): string {
  const accumulated = accountName === ACCUMULATED
  if (waiting && !accumulated && books > register) return '上の「台帳に入っていない購入」の分です'
  if (
    doubled &&
    near(opening.books, opening.register, opening.slack) &&
    (accumulated ? books > register : books < register)
  )
    return '上の「減価償却費の仕訳」の分です'
  if (shifts.some((s) => s.accountId === accountId)) return ''
  if (!near(opening.books, opening.register, opening.slack)) {
    if (!first) return '前の年度の終わりから違っています'
    if (opening.books === 0) return '台帳にある資産の分が、開始残高に入っていません'
    if (accumulated) return '開始残高が、台帳と違っています'
    if (opening.register === 0)
      return `開始残高にある${yen(opening.books)}の資産が、台帳にありません。前の年の決算書の「減価償却費の計算」から写して追加してください`
    if (near(opening.books, opening.bookValue, opening.slack))
      return '開始残高に、取得価額ではなく帳簿価額が入っています'
    return `帳簿価額が、開始残高では${yen(opening.books)}、台帳では${yen(opening.bookValue)}です。前の年の決算書の「未償却残高」と違うほうを直してください`
  }
  if (accumulated) return '償却の仕訳が、台帳と違っています'
  return books < register ? '台帳にある資産の、買った仕訳がありません' : '台帳に無い資産があります'
}

/** 開始残高を台帳に合わせるときの、足りない理由。 */
export function shiftReason(
  checks: readonly AssetAccountCheck[],
  shifts: readonly OpeningShift[],
): string {
  if (shifts.reduce((sum, s) => sum + s.delta, 0) === 0)
    return '開始残高に、帳簿価額（まだ経費にしていない額）だけが入っています。取得価額と、これまでに減った額（減価償却累計額）に分けると合います。'
  const accumulatedId = checks.find((c) => c.accountName === ACCUMULATED)?.accountId
  const depreciated = shifts.some((s) => s.accountId === accumulatedId)
  if (depreciated && shifts.length === 1)
    return 'これまでに減った額（減価償却累計額）が、開始残高に入っていません。'
  return `台帳にある資産の分が、開始残高に足りません。${depreciated ? '取得価額と、これまでに減った額（減価償却累計額）を入れると合います。' : ''}`
}

// --- 詳しい説明 ----------------------------------------------------------------

/** 中古の年数の決まり方。「2017年10月（平成29年10月）から使われていた中古。新品なら6年 → 2年」 */
export function usedText({
  firstUsedMonth,
  legalLife,
  usefulLife,
}: Pick<FixedAssetView, 'firstUsedMonth' | 'legalLife' | 'usefulLife'>): string | null {
  if (!firstUsedMonth || legalLife === null) return null
  const [y, m] = firstUsedMonth.split('-').map(Number)
  return `${y}年${m}月（${eraMonthText(`${firstUsedMonth}-01`)}）から使われていた中古。新品なら${legalLife}年 → ${usefulLife}年`
}

/** 売ったときの、所得税の扱い。 */
export function gainAdvice(gain: number | null, kind: FixedAssetView['kind']): string | null {
  if (gain === null) return null
  if (kind === 'building')
    return '建物のもうけは、ほかの所得とは別に税額を計算します（分離課税）。この帳簿では計算しないので、確定申告書等作成コーナーの「土地建物等の譲渡所得」に入力してください。'
  if (gain < 0)
    return 'この損は事業の経費ではなく、譲渡所得の損です。ほかの所得から引けることがあります。'
  if (gain <= 500_000)
    return 'もうけは事業の収入ではなく、譲渡所得です。1年に50万円までは引けるので、ほかに売った物が無ければ税金はかかりません。'
  return 'もうけは事業の収入ではなく、譲渡所得です。50万円を引いた残りを、確定申告書等作成コーナーの「総合課税の譲渡所得」に入力してください（5年を超えて持っていた物は、さらに半分になります）。'
}

/** どのしかたも選べず、理由が1つだけなら、それを先に言う（10万円未満の物など）。 */
export function commonRefusal(preview: AssetPreview): string | null {
  const reasons = new Set(preview.methods.map((m) => m.refused))
  const [only] = reasons
  return reasons.size === 1 ? only : null
}
