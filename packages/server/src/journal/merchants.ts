import type { PersonalPayment } from '@kanean/shared'
import { SUSPENSE_ACCOUNT } from '../import/precondition.js'
import { foldBankText } from './bankText.js'

/**
 * 店名・サービス名から科目を推測する辞書。自動仕訳ルールにも過去の仕訳にも当たらない明細にだけ使う。
 * 推測なので下書きの「確かめる」に並ぶ。あいまいな店（コンビニ・スーパー・決済代行）は載せない。
 * 1つに決められない税金の納付は、未確定勘定のまま、選び方だけを添える。
 */
interface Entry {
  account: string
  words: string
  /** 科目の選び方に説明が要るもの。 */
  note?: string
}

/**
 * 事業の経費にならない個人の支払い。box は、確定申告書で引ける欄（引けない税金などは null）。
 * 上から順に見る（「国民年金基金連合会」は iDeCo の掛金の引き落とし名義なので、国民年金より先に置く）。
 */
const PERSONAL: readonly { name: string; box: PersonalPayment['box'] | null; words: string }[] = [
  {
    name: 'iDeCo',
    box: 'smallBusinessMutualAid',
    words: 'イデコ IDECO 個人型確定拠出年金 国民年金基金連合会 コクミンネンキンキキンレンゴウカイ',
  },
  { name: '国民年金基金', box: 'socialInsurance', words: '国民年金基金 コクミンネンキンキキン' },
  {
    name: '国民年金',
    box: 'socialInsurance',
    words: '国民年金 コクミンネンキン 日本年金機構 ニホンネンキンキコウ 厚生労働省年金局',
  },
  {
    name: '国民健康保険',
    box: 'socialInsurance',
    words: '国民健康保険 国保 コクミンケンコウホケン コクホ',
  },
  { name: '介護保険', box: 'socialInsurance', words: '介護保険 カイゴホケン' },
  {
    name: '小規模企業共済',
    box: 'smallBusinessMutualAid',
    words: '小規模企業共済 小規模共済 シヨウキボキヨウサイ シヨウキボキギヨウ',
  },
  {
    name: '生命保険',
    box: 'lifeInsurance',
    words:
      '生命保険 日本生命 第一生命 住友生命 明治安田 アフラック メットライフ セイメイ 県民共済 都民共済',
  },
  {
    name: 'ふるさと納税',
    box: 'donation',
    words: 'ふるさと納税 フルサトノウゼイ ふるさとチョイス さとふる ふるなび',
  },
  { name: '予定納税', box: 'estimatedPrepaid', words: '予定納税 ヨテイノウゼイ' },
  { name: '所得税', box: null, words: '所得税 シヨトクゼイ' },
  { name: '住民税', box: null, words: '住民税 市民税 県民税 都民税 ジユウミンゼイ' },
]

const personalNote = ({ name, box }: (typeof PERSONAL)[number]): string => {
  if (box === 'estimatedPrepaid') return '予定納税（経費にせず、確定申告で差し引きます）'
  return box
    ? '個人の支払い（所得控除の対象です）'
    : `自分の${name}（経費にも所得控除にもなりません）`
}

/** 出金。上から順に見て、先に当たったものを使う。空白を含む語は _ で書く。 */
const PAYMENTS: readonly Entry[] = [
  ...PERSONAL.map((p) => ({ account: '事業主貸', words: p.words, note: personalNote(p) })),
  {
    account: '広告宣伝費',
    words:
      'GOOGLE*ADS GOOGLE_ADS FACEBK META_ADS YAHOO広告 ヤフー広告 ラクスル RAKSUL プリントパック',
  },
  {
    account: '通信費',
    words:
      'NTT デンワリョウ ドコモ DOCOMO KDDI ソフトバンク SOFTBANK 楽天モバイル ワイモバイル YMOBILE UQモバイル フレッツ NURO OCN SO-NET BIGLOBE IIJ 携帯電話 電話料 インターネット接続 さくらインターネット エックスサーバー XSERVER ロリポップ お名前.COM ムームードメイン AMAZON_WEB_SERVICES AWS AZURE MICROSOFT GITHUB GITLAB GOOGLE*CLOUD GOOGLE_CLOUD GOOGLE*WORKSPACE GOOGLE_WORKSPACE GOOGLE*GSUITE SLACK ZOOM.US ZOOM.COM DROPBOX NOTION CLOUDFLARE VERCEL HEROKU FIGMA ADOBE CANVA OPENAI CHATGPT ANTHROPIC CLAUDE.AI APPLE.COM/BILL 日本郵便 ニホンユウビン 郵便局 レターパック',
  },
  {
    account: '水道光熱費',
    words:
      '東京電力 関西電力 中部電力 東北電力 北海道電力 北陸電力 中国電力 四国電力 九州電力 沖縄電力 TEPCO デンリョク 電気料 デンキリョウ デンキダイ 東京ガス 大阪ガス 東邦ガス 西部ガス 京葉ガス トウキョウガス オオサカガス トウホウガス サイブガス ケイヨウガス ガス料金 ガスリョウキン ガスダイ 水道局 水道料 スイドウ',
  },
  {
    account: '荷造運賃',
    words: 'ヤマト運輸 クロネコ 佐川急便 福山通運 西濃運輸 ゆうパック クリックポスト DHL FEDEX',
  },
  {
    account: '旅費交通費',
    words:
      'えきねっと スマートEX SMARTEX JR東日本 JR東海 JR西日本 JR九州 JR北海道 JR四国 旅客鉄道 スイカ SUICA パスモ PASMO イコカ ICOCA 東京メトロ 地下鉄 タクシー UBER*TRIP UBER_TRIP 日本航空 全日空 全日本空輸 スカイマーク ジェットスター 東横イン アパホテル ルートイン ドーミーイン 楽天トラベル じゃらん BOOKING.COM AGODA EXPEDIA AIRBNB NEXCO 首都高速 阪神高速 ETC利用 タイムズパーキング タイムズ24 リパーク 駐車場',
  },
  {
    account: '車両費',
    words:
      'エネオス ENEOS 出光 アポロステーション コスモ石油 シェル石油 ガソリン オートバックス イエローハット 車検',
  },
  {
    account: '新聞図書費',
    words:
      '書店 ジュンク堂 紀伊國屋 紀伊国屋 丸善 三省堂 有隣堂 ブックファースト ブックオフ BOOKOFF オライリー OREILLY 技術評論社 翔泳社 KINDLE 日本経済新聞 日経電子版 日経BP 朝日新聞 読売新聞 毎日新聞',
  },
  {
    account: '会議費',
    words:
      'スターバックス STARBUCKS ドトール DOUTOR タリーズ TULLYS コメダ 上島珈琲 サンマルクカフェ 喫茶室ルノアール 珈琲館 ブルーボトル',
  },
  { account: '接待交際費', words: '居酒屋 日比谷花壇' },
  {
    account: '地代家賃',
    words:
      'コワーキング リージャス REGUS WEWORK レンタルオフィス シェアオフィス 家賃 ヤチン 賃料 不動産 フドウサン 全保連 ゼンホレン 日本セーフティー ニホンセーフティ ジェイリース',
  },
  {
    account: '損害保険料',
    words:
      '損保 損害保険 ソンポ 海上日動 海上火災 カイジョウ 火災保険 カサイホケン 自動車保険 ジドウシャホケン アクサダイレクト',
  },
  {
    account: '租税公課',
    words:
      '自動車税 固定資産税 事業税 ジドウシヤゼイ コテイシサンゼイ ジギヨウゼイ 収入印紙 商工会',
  },
  {
    account: SUSPENSE_ACCOUNT,
    words: '国税 コクゼイ 地方税 チホウゼイ',
    note: '税金の納付（所得税・住民税なら事業主貸、消費税・事業税なら租税公課）',
  },
  {
    account: '外注工賃',
    words: 'クラウドワークス CROWDWORKS ランサーズ LANCERS ココナラ COCONALA',
  },
  { account: '研修採用費', words: 'UDEMY COURSERA SCHOO' },
  { account: '支払手数料', words: '手数料 テスウリョウ 税理士 ゼイリシ STRIPE' },
  {
    account: '消耗品費',
    words:
      'ヨドバシ ビックカメラ ヤマダデンキ ヤマダ電機 ケーズデンキ エディオン ノジマ ジョーシン ソフマップ APPLE_STORE アスクル ASKUL モノタロウ MONOTARO カウネット ダイソー ロフト LOFT ハンズ 無印良品 ニトリ NITORI イケア IKEA コーナン カインズ コメリ 島忠 伊東屋 世界堂 AMAZON.CO.JP',
  },
  {
    account: '事業主貸',
    words: 'ATM カード引出 カード出金 現金引出 現金出金 CD引出 CD出金',
    note: '現金の引き出し（事業で使う現金なら「現金」に）',
  },
]

/** 入金。 */
const RECEIPTS: readonly Entry[] = [
  { account: '事業主借', words: '利息 リソク', note: '預金の利息は事業の収入に入れません' },
  {
    account: '事業主借',
    words: 'ATM カード入金 カード預入 現金入金 現金預入',
    note: '現金の預け入れ（事業で使っていた現金なら「現金」に）',
  },
]

interface Matcher {
  account: string
  word: string
  note?: string
  test: (text: string) => boolean
}

/** 英字だけの短い語（NTT・AWS）は、ほかの単語の一部に当たらないように語の切れ目を見る。 */
function matcherOf({ account, note }: Entry, raw: string): Matcher {
  const word = raw.replace(/_/g, ' ')
  if (/^[A-Z ]+$/.test(word)) {
    const pattern = new RegExp(`(?<![A-Z])${word.replace(/ /g, '\\s*')}(?![A-Z])`)
    return {
      account,
      word,
      note,
      test: (text) => pattern.test(text.normalize('NFKC').toUpperCase()),
    }
  }
  const folded = foldBankText(word)
  return { account, word, note, test: (text) => foldBankText(text).includes(folded) }
}
const compile = (book: readonly Entry[]): Matcher[] =>
  book.flatMap((e) => e.words.split(/\s+/).map((w) => matcherOf(e, w)))
const MATCHERS = { out: compile(PAYMENTS), in: compile(RECEIPTS) }
const PERSONAL_MATCHERS = PERSONAL.map(({ name, box, words }) => ({
  name,
  box,
  matchers: compile([{ account: name, words }]),
}))

/** 事業主貸の支払いが、確定申告のどの欄に当たるか。当たらなければ null。 */
export function personalPaymentOf(
  description: string,
  date: string,
): { name: string; box: PersonalPayment['box'] } | null {
  const hit = PERSONAL_MATCHERS.find((p) => p.matchers.some((m) => m.test(description)))
  if (!hit) return null
  // 予定納税は7月と11月に納め、引き落としの名義は確定申告の納税と同じ「所得税」になる。
  if (hit.name === '所得税' && Number(date.slice(5, 7)) >= 7)
    return { name: '予定納税', box: 'estimatedPrepaid' }
  return hit.box ? { name: hit.name, box: hit.box } : null
}

export interface MerchantGuess {
  account: string
  /** 当たった語。 */
  word: string
  note?: string
}

export function guessByMerchant(
  description: string,
  direction: 'in' | 'out',
): MerchantGuess | null {
  // 振込の相手は人の名前かもしれないので、姓と紛れる短いカナの店名（ノジマ・コメダ）では決めない。
  const transfer = /^(フリコミ|振込)/.test(description.normalize('NFKC').trim())
  const hit = MATCHERS[direction].find(
    (m) => !(transfer && /^[ァ-ヶー]{1,4}$/.test(m.word)) && m.test(description),
  )
  return hit ? { account: hit.account, word: hit.word, note: hit.note } : null
}
