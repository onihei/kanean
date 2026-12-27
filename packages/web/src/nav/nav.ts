/** サイドナビの構造。画面の名前は、デスクトップ版のメニューと同じもの（SCREEN_LABELS）を使う。 */
import { DOCUMENT_LABELS, SCREEN_LABELS, type DocumentType, type OpenableTab } from '@kanean/shared'
import { searchTarget } from '../lib/kana.js'
import { parseWords } from '../lib/accountWords.js'
import type { ComboOption } from '../ui/inputs.js'
import type { IconName } from '../ui/Icon.js'
import type { Route } from './route.js'

export type TabKey = OpenableTab

export interface NavItem {
  key: TabKey
  icon: IconName
  /**
   * 同じ仕事の画面。サイドナビには出さず、見出しの下のタブで行き来する（先頭は key 自身）。
   * tab は、画面の名前では見出しと重なるときにタブへ書く名前。
   */
  tabs?: readonly { key: TabKey; tab?: string }[]
}
export interface NavGroup {
  /** 空文字は見出しなし。 */
  group: string
  items: readonly NavItem[]
}

export const NAV: readonly NavGroup[] = [
  { group: '', items: [{ key: 'home', icon: 'home' }] },
  {
    group: '日々の記帳',
    items: [
      { key: 'services', icon: 'inbox' },
      {
        key: 'raw',
        icon: 'list',
        tabs: [{ key: 'raw', tab: '明細の一覧' }, { key: 'reconcile' }],
      },
      { key: 'entry', icon: 'pen' },
      { key: 'invoices', icon: 'invoice' },
    ],
  },
  {
    group: '会計帳簿',
    items: [
      { key: 'journal', icon: 'journal' },
      { key: 'ledger', icon: 'ledger' },
    ],
  },
  {
    group: '集計・レポート',
    items: [
      { key: 'trial', icon: 'trial' },
      { key: 'pl', icon: 'pl' },
      { key: 'bs', icon: 'bs' },
      { key: 'trend', icon: 'trend' },
      { key: 'dept', icon: 'dept' },
    ],
  },
  {
    group: '決算・申告',
    items: [
      { key: 'assets', icon: 'asset' },
      {
        key: 'closing',
        icon: 'closing',
        tabs: [{ key: 'closing', tab: '決算の手順' }, { key: 'proration' }, { key: 'statement' }],
      },
      { key: 'incometax', icon: 'yen' },
      { key: 'tax', icon: 'percent' },
      { key: 'filing', icon: 'send' },
    ],
  },
]

/** サイドバーの下端に置く。 */
export const SETTINGS_ITEM: NavItem = { key: 'settings', icon: 'gear' }

/** 設定の項目（`#settings/<key>`）。words は、名前のほかに検索で当てたい言葉（「言葉/読み」を空白で区切る）。 */
export interface SettingsItem {
  key: string
  label: string
  reading: string
  words: string
}
export const SETTINGS: readonly { group: string; items: readonly SettingsItem[] }[] = [
  {
    group: '事業者',
    items: [
      {
        key: 'business',
        label: '事業者情報',
        reading: 'じぎょうしゃじょうほう',
        words:
          '屋号/やごう 氏名/しめい 住所/じゅうしょ 税務署/ぜいむしょ インボイス/いんぼいす 登録番号/とうろくばんごう 振込先/ふりこみさき 青色申告/あおいろしんこく 白色申告/しろいろしんこく 簡易課税/かんいかぜい 免税/めんぜい 2割特例/とくれい',
      },
      {
        key: 'opening',
        label: '開始残高',
        reading: 'かいしざんだか',
        words: '期首残高/きしゅざんだか 元入金/もといれきん',
      },
    ],
  },
  {
    group: 'よく使う内容',
    items: [
      {
        key: 'accounts',
        label: '勘定科目',
        reading: 'かんじょうかもく',
        words: '補助科目/ほじょかもく 税区分/ぜいくぶん',
      },
      {
        key: 'counterparties',
        label: '取引先',
        reading: 'とりひきさき',
        words: '得意先/とくいさき 顧客/こきゃく 仕入先/しいれさき',
      },
      {
        key: 'items',
        label: '品目',
        reading: 'ひんもく',
        words: '商品/しょうひん サービス/さーびす 単価/たんか',
      },
      { key: 'departments', label: '部門', reading: 'ぶもん', words: '店舗/てんぽ' },
    ],
  },
  {
    group: '取込',
    items: [
      {
        key: 'services',
        label: '口座・カード',
        reading: 'こうざ かーど',
        words: '銀行/ぎんこう 連携/れんけい CSV/しーえすぶい',
      },
      {
        key: 'rules',
        label: '自動仕訳ルール',
        reading: 'じどうしわけるーる',
        words: '学習/がくしゅう',
      },
    ],
  },
  {
    group: 'このアプリ',
    items: [
      {
        key: 'books',
        label: '帳簿',
        reading: 'ちょうぼ',
        words: '使い方/つかいかた アーカイブ/あーかいぶ 事務所/じむしょ',
      },
      {
        key: 'data',
        label: 'データの保管',
        reading: 'でーたのほかん',
        words:
          '控え/ひかえ バックアップ/ばっくあっぷ 元に戻す/もとにもどす 書き出し/かきだし エクスポート/えくすぽーと 復元/ふくげん 引っ越し/ひっこし 会計ソフトの乗り換え/かいけいそふとののりかえ 仕訳帳の取込/しわけちょうのとりこみ 移行/いこう インポート/いんぽーと',
      },
      {
        key: 'ai',
        label: 'AI との連携',
        reading: 'えーあいとのれんけい',
        words: 'Claude/くろーど 分類の方針/ぶんるいのほうしん MCP/えむしーぴー',
      },
    ],
  },
]

const ITEMS: readonly NavItem[] = [...NAV.flatMap((g) => g.items), SETTINGS_ITEM]

/** すべての画面と、その名前。 */
export const SCREENS: readonly { key: TabKey; label: string; icon: IconName }[] = ITEMS.flatMap(
  ({ key, icon, tabs }) =>
    (tabs ?? [{ key }]).map((t) => ({ key: t.key, label: SCREEN_LABELS[t.key], icon })),
)

/** 画面が属するナビの項目。 */
export const navItemOf = (tab: TabKey): NavItem =>
  ITEMS.find((i) => i.key === tab || i.tabs?.some((t) => t.key === tab))!

/** 画面の読みと、名前のほかに検索で当てたい言葉（「言葉/読み」を空白で区切る）。 */
const SCREEN_WORDS: Record<TabKey, { reading: string; words: string }> = {
  home: { reading: 'ほーむ', words: 'トップ/とっぷ ダッシュボード/だっしゅぼーど' },
  services: {
    reading: 'とりこみとかくにん',
    words:
      'CSV/しーえすぶい 取り込み/とりこみ 下書き/したがき 確定/かくてい 銀行/ぎんこう カード/かーど レシート/れしーと 領収書の取込/りょうしゅうしょ',
  },
  raw: { reading: 'とりこみめいさい', words: '入出金明細/にゅうしゅっきんめいさい' },
  reconcile: {
    reading: 'ざんだかのかくにん',
    words: '残高照合/ざんだかしょうごう 通帳/つうちょう',
  },
  entry: {
    reading: 'しわけにゅうりょく',
    words:
      '記帳/きちょう 経費/けいひ 振替伝票/ふりかえでんぴょう 現金/げんきん 領収書の添付/りょうしゅうしょのてんぷ 証憑/しょうひょう',
  },
  invoices: {
    reading: 'せいきゅうしょ',
    words: '入金/にゅうきん 売掛金の回収/かいしゅう 毎月の請求/まいつきのせいきゅう',
  },
  journal: {
    reading: 'しわけちょう',
    words:
      'まとめて直す/まとめてなおす 変更の履歴/へんこうのりれき 訂正/ていせい 削除/さくじょ 元に戻す/もとにもどす 証憑/しょうひょう',
  },
  ledger: { reading: 'そうかんじょうもとちょう', words: '補助元帳/ほじょもとちょう 残高/ざんだか' },
  trial: { reading: 'しさんひょう', words: '' },
  pl: {
    reading: 'そんえきけいさんしょ',
    words: 'P／L/ぴーえる 利益/りえき 売上と経費/うりあげとけいひ',
  },
  bs: { reading: 'たいしゃくたいしょうひょう', words: 'B／S/びーえす 資産と負債/しさんとふさい' },
  trend: { reading: 'すいいひょう', words: '月別/つきべつ グラフ/ぐらふ 前年と比べる/ぜんねん' },
  dept: { reading: 'ぶもんべつ', words: '' },
  assets: {
    reading: 'こていしさん',
    words:
      '減価償却/げんかしょうきゃく 台帳/だいちょう 償却資産税/しょうきゃくしさんぜい 売却/ばいきゃく 除却/じょきゃく',
  },
  closing: {
    reading: 'けっさんせいり',
    words:
      '締め/しめ 棚卸/たなおろし 在庫/ざいこ 貸倒引当金/かしだおれひきあてきん 次の年度/つぎのねんど 繰越/くりこし',
  },
  proration: {
    reading: 'かじあんぶん',
    words: '事業で使う割合/わりあい 自宅の家賃/じたくのやちん',
  },
  statement: {
    reading: 'けっさんしょ',
    words:
      '青色申告決算書/あおいろしんこくけっさんしょ 収支内訳書/しゅうしうちわけしょ 青色申告特別控除/とくべつこうじょ 専従者/せんじゅうしゃ',
  },
  tax: {
    reading: 'しょうひぜい',
    words: '簡易課税/かんいかぜい 納付税額/のうふぜいがく インボイス/いんぼいす',
  },
  incometax: {
    reading: 'しょとくぜい',
    words:
      '控除/こうじょ 扶養/ふよう 配偶者/はいぐうしゃ 国保/こくほ 国民年金/こくみんねんきん 源泉徴収/げんせんちょうしゅう ふるさと納税/ふるさとのうぜい 医療費/いりょうひ 社会保険料/しゃかいほけんりょう 生命保険料/せいめいほけんりょう 予定納税/よていのうぜい 還付/かんぷ 申告書/しんこくしょ 赤字の繰越/あかじ',
  },
  filing: {
    reading: 'かくていしんこく',
    words:
      '提出/ていしゅつ 作成コーナー/さくせいこーなー e-Tax/いーたっくす 期限/きげん 納税/のうぜい',
  },
  settings: { reading: 'せってい', words: '' },
}

const DOCUMENT_READINGS: Record<DocumentType, string> = {
  invoice: 'せいきゅうしょ',
  quote: 'みつもりしょ',
  delivery: 'のうひんしょ',
  receipt: 'りょうしゅうしょ',
}
const DOCUMENT_TYPES = Object.keys(DOCUMENT_READINGS) as DocumentType[]

/** 検索・移動で開ける画面。 */
export interface ScreenTarget extends ComboOption {
  icon: IconName
  route: Route
}
const wordsIn = (words: string) => (words ? parseWords(words) : [])

/** 画面と設定の項目。名前・読み・ローマ字のほか、そこですることの言葉でも探せる。 */
export const SCREEN_TARGETS: readonly ScreenTarget[] = [
  ...SCREENS.map(({ key, label, icon }) => ({
    key: `screen ${key}`,
    label,
    hint: '画面',
    icon,
    search: searchTarget(label, SCREEN_WORDS[key].reading),
    words: wordsIn(SCREEN_WORDS[key].words),
    weight: 4,
    route: { tab: key },
  })),
  ...SETTINGS.flatMap((g) => g.items).map((s) => ({
    key: `settings ${s.key}`,
    label: s.label,
    hint: '設定',
    icon: 'gear' as const,
    search: searchTarget(s.label, s.reading),
    words: wordsIn(s.words),
    weight: 3,
    route: { tab: 'settings' as const, settingsSection: s.key },
  })),
  ...DOCUMENT_TYPES.flatMap((docType) => [
    ...(docType === 'invoice'
      ? []
      : [
          {
            key: `list ${docType}`,
            label: DOCUMENT_LABELS[docType],
            hint: '画面',
            icon: 'invoice' as const,
            search: searchTarget(DOCUMENT_LABELS[docType], DOCUMENT_READINGS[docType]),
            weight: 3.5,
            route: { tab: 'invoices' as const, documentType: docType },
          },
        ]),
    {
      key: `new ${docType}`,
      label: `${DOCUMENT_LABELS[docType]}を作る`,
      hint: '新しく作る',
      icon: 'plus' as const,
      search: searchTarget(
        `${DOCUMENT_LABELS[docType]}を作る`,
        `${DOCUMENT_READINGS[docType]}をつくる`,
      ),
      weight: 3.4,
      route: { tab: 'invoices' as const, newDocument: { docType } },
    },
  ]),
]
