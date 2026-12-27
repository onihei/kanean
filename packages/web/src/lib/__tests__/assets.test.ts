import { describe, expect, it } from 'vitest'
import type { AssetAccountCheck, FixedAssetView } from '../../api.js'
import {
  ASSET_PRESETS,
  checkCause,
  differs,
  gainAdvice,
  guessPresets,
  isPast,
  methodText,
  nextManagementNo,
  shiftReason,
  statusOf,
  usedText,
} from '../assets.js'

const labels = (name: string) => guessPresets(name).map((p) => p.label)

describe('種類の見当', () => {
  it('名称の言葉から探す', () => {
    expect(labels('MacBook Pro 14インチ')).toEqual(['パソコン'])
    expect(labels('４Ｋモニター 27インチ')).toEqual(['モニター・プリンターなどの周辺機器'])
    expect(labels('SONY α7 IV')).toEqual(['カメラ・レンズ・ドローン'])
    expect(labels('オフィスチェア')).toEqual([
      '机・いす・収納（金属製）',
      '机・いす・収納（木製など）',
    ])
    expect(labels('軽トラック')).toEqual(['軽自動車', 'トラック・貨物用のバン'])
    expect(labels('事務所の礼金')).toEqual(['事務所・店舗の礼金・権利金'])
    expect(labels('マツダ2（業務兼用車）')).toEqual(['普通自動車'])
    expect(labels('')).toEqual([])
    expect(labels('謎の装置')).toEqual([])
  })

  it('はっきりした言葉があれば、場所やメーカーの名前からは拾わない', () => {
    expect(labels('ホンダ N-BOX')).toEqual(['軽自動車'])
    expect(labels('ホンダの車')).toEqual(['普通自動車', '軽自動車'])
    expect(labels('自宅のデスクトップPC')).toEqual(['パソコン'])
    expect(labels('事務所のエアコン')).toEqual(['エアコン・暖房機器'])
    expect(labels('自宅')).toEqual(['木造（店舗・住宅）'])
    expect(labels('冷蔵ショーケース')).toEqual(['冷蔵・冷凍ショーケース'])
    expect(labels('自転車')).toEqual(['自転車'])
  })

  it('銀行の明細のカナ書きも読む', () => {
    expect(labels('キヤノンマーケテイング フクゴウキ')).toEqual(['コピー機・複合機・レジ'])
    expect(labels('ニトリ オフイスチエア')).toEqual([
      '机・いす・収納（金属製）',
      '机・いす・収納（木製など）',
    ])
    expect(labels('ﾃﾞｲｽﾌﾟﾚｲ')).toEqual(['モニター・プリンターなどの周辺機器'])
  })

  it('買った店や会社の名前には引っかからない', () => {
    expect(labels('ヨドバシカメラ')).toEqual([])
    expect(labels('ビックカメラ プリンター')).toEqual(['モニター・プリンターなどの周辺機器'])
    expect(labels('ﾋﾞﾂｸｶﾒﾗ')).toEqual([])
    expect(labels('SDカード')).toEqual([])
    expect(labels('マイクロソフト ジャパン')).toEqual(['ソフトウェア'])
    expect(labels('ソフトバンク')).toEqual([])
    expect(labels('目黒信用金庫')).toEqual([])
  })

  it('名前は重ならない（選んだ値の見分けに使う）', () => {
    expect(new Set(ASSET_PRESETS.map((p) => p.label)).size).toBe(ASSET_PRESETS.length)
  })
})

describe('次の管理番号', () => {
  const next = (...numbers: (string | null)[]) =>
    nextManagementNo(numbers.map((managementNo) => ({ managementNo })))
  it('最後の数字を1つ進める。番号を使っていなければ空', () => {
    expect(next('A-001', 'A-004', null)).toBe('A-005')
    expect(next('9')).toBe('10')
    expect(next('2026-099', '本棚')).toBe('2026-100')
    expect(next(null, '本棚')).toBe('')
    expect(next()).toBe('')
  })
})

const asset = (over: Partial<FixedAssetView> = {}) =>
  ({
    businessStartDate: null,
    depreciationMethod: 'straight_line',
    usefulLife: 4,
    disposal: null,
    supported: true,
    current: { year: 2026 },
    bookValue: 300_000,
    ...over,
  }) as FixedAssetView

describe('一覧の印', () => {
  it('ふつうに償却している資産には付けない', () => {
    expect(statusOf(asset(), 2026)).toBeNull()
    expect(
      statusOf(
        asset({ depreciationMethod: 'voluntary', current: null, bookValue: 0 as never }),
        2026,
      ),
    ).toBeNull()
  })

  it('償却済み・使う前・手放した・計算できない', () => {
    expect(statusOf(asset({ current: null, bookValue: 1 as never }), 2026)?.text).toBe('償却済み')
    expect(statusOf(asset({ businessStartDate: '2027-01-10', current: null }), 2026)?.text).toBe(
      'まだ使っていない',
    )
    expect(
      statusOf(
        asset({ disposal: { kind: 'sale', date: '2026-06-30', price: null, gain: null } }),
        2026,
      )?.text,
    ).toBe('6月に売却')
    expect(
      statusOf(
        asset({ disposal: { kind: 'retirement', date: '2025-06-30', price: null, gain: null } }),
        2026,
      )?.text,
    ).toBe('除却')
    expect(statusOf(asset({ supported: false, current: null }), 2026)?.kind).toBe('warn')
  })

  it('前の年までに手放した物は下げる。一括償却が続いている間は出す', () => {
    const gone = { kind: 'retirement' as const, date: '2025-06-30', price: null, gain: null }
    expect(isPast(asset({ disposal: gone, current: null }), 2026)).toBe(true)
    expect(isPast(asset({ disposal: gone }), 2026)).toBe(false)
    expect(isPast(asset({ disposal: { ...gone, date: '2026-01-31' }, current: null }), 2026)).toBe(
      false,
    )
  })

  it('償却のしかたは、年数を使うものだけ年数を添える', () => {
    expect(methodText({ depreciationMethod: 'straight_line', usefulLife: 4 })).toBe('定額法 4年')
    expect(methodText({ depreciationMethod: 'lump_sum', usefulLife: 5 })).toBe('一括償却')
    expect(methodText({ depreciationMethod: 'old_declining_balance', usefulLife: null })).toBe(
      '旧定率法',
    )
  })
})

describe('帳簿との照合', () => {
  const car = (
    books: number,
    register: number,
    opening: [books: number, register: number, bookValue: number],
    slack = 0,
  ) =>
    ({
      accountId: 1,
      accountName: '車両運搬具',
      books,
      register,
      slack,
      opening: { books: opening[0], register: opening[1], bookValue: opening[2], slack },
    }) as unknown as AssetAccountCheck
  const accumulated = (books: number, register: number, opening: [number, number]) => ({
    ...car(books, register, [...opening, 0]),
    accountId: 2,
    accountName: '減価償却累計額',
  })
  const context = { waiting: false, first: true, shifts: [], doubled: false }

  it('帳簿価額が台帳と違えば、どちらの額も言って、決算書で確かめてもらう', () => {
    const check = car(600, 2000, [600, 2000, 831])
    expect(checkCause(check, context)).toBe(
      '帳簿価額が、開始残高では600円、台帳では831円です。前の年の決算書の「未償却残高」と違うほうを直してください',
    )
    expect(checkCause(check, { ...context, first: false })).toBe('前の年度の終わりから違っています')
    expect(
      checkCause(check, {
        ...context,
        shifts: [{ accountId: 1, subAccountId: null, delta: 1400 }],
      }),
    ).toBe('')
  })

  it('開始残高が合っていれば、今年の仕訳のことを言う', () => {
    expect(checkCause(car(0, 2000, [0, 0, 0]), context)).toBe(
      '台帳にある資産の、買った仕訳がありません',
    )
    expect(checkCause(car(2000, 0, [0, 0, 0]), context)).toBe('台帳に無い資産があります')
    expect(checkCause(car(2000, 0, [0, 0, 0]), { ...context, waiting: true })).toBe(
      '上の「台帳に入っていない購入」の分です',
    )
    expect(checkCause(accumulated(100, 200, [0, 0]), { ...context, waiting: true })).toBe(
      '償却の仕訳が、台帳と違っています',
    )
  })

  it('開始残高にあって台帳に無い資産は、決算書から写して追加してもらう', () => {
    expect(checkCause(car(825_000, 0, [1_155_000, 0, 0]), context)).toMatch(
      /^開始残高にある1,155,000円の資産が、台帳にありません/,
    )
  })

  it('前の会計ソフトとの端数処理の違いは、違いに数えない', () => {
    expect(differs(car(666_667, 666_666, [901_334, 901_333, 901_333], 2))).toBe(false)
    expect(differs(car(666_669, 666_666, [901_334, 901_333, 901_333], 2))).toBe(true)
    // 開始残高の1円は言わずに、今年の仕訳のことを言う
    expect(checkCause(car(0, 666_666, [901_334, 901_333, 901_333], 2), context)).not.toMatch(
      /開始残高/,
    )
  })

  it('台帳に当てはまらない償却の仕訳があれば、減りすぎた残高はその分とみる', () => {
    const doubled = { ...context, doubled: true }
    expect(checkCause(car(432_000, 666_666, [901_333, 901_333, 901_333]), doubled)).toBe(
      '上の「減価償却費の仕訳」の分です',
    )
    expect(checkCause(accumulated(200, 100, [0, 0]), doubled)).toBe(
      '上の「減価償却費の仕訳」の分です',
    )
    expect(checkCause(accumulated(100, 200, [0, 0]), doubled)).toBe(
      '償却の仕訳が、台帳と違っています',
    )
  })

  it('開始残高に足りない理由は、動かし方で決まる', () => {
    const checks = [car(600, 2000, [600, 2000, 600]), accumulated(0, 1400, [0, 1400])]
    const reason = (...deltas: [accountId: number, delta: number][]) =>
      shiftReason(
        checks,
        deltas.map(([accountId, delta]) => ({ accountId, subAccountId: null, delta })),
      )
    expect(reason([1, 1400], [2, -1400])).toMatch(
      /^開始残高に、帳簿価額（まだ経費にしていない額）だけが入っています/,
    )
    expect(reason([1, 2000], [2, -1400])).toMatch(
      /^台帳にある資産の分が、開始残高に足りません。取得価額と/,
    )
    expect(reason([1, 2000])).toBe('台帳にある資産の分が、開始残高に足りません。')
    expect(reason([2, -1400])).toBe(
      'これまでに減った額（減価償却累計額）が、開始残高に入っていません。',
    )
  })
})

describe('説明の文', () => {
  it('中古の年数の決まり方', () => {
    expect(usedText({ firstUsedMonth: '2017-10', legalLife: 6, usefulLife: 2 })).toBe(
      '2017年10月（平成29年10月）から使われていた中古。新品なら6年 → 2年',
    )
    expect(usedText({ firstUsedMonth: null, legalLife: null, usefulLife: 4 })).toBeNull()
  })

  it('売ったときの扱いは、もうけの大きさと物の種類で変わる', () => {
    expect(gainAdvice(null, 'equipment')).toBeNull()
    expect(gainAdvice(500_000, 'equipment')).toContain('税金はかかりません')
    expect(gainAdvice(500_001, 'equipment')).toContain('50万円を引いた残り')
    expect(gainAdvice(-1, 'equipment')).toContain('譲渡所得の損')
    expect(gainAdvice(1, 'building')).toContain('分離課税')
  })
})
