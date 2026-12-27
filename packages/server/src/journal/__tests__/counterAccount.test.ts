import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  accounts,
  fiscalYears,
  mappingHistory,
  openingBalances,
  subAccounts,
} from '../../db/data/schema.js'
import { bankImport } from '../../import/bankImport.js'
import type { BankTxn } from '../../import/bank.js'
import { setAccountActive } from '../../masters/accounts.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { registerCsvService, registerService } from '../../masters/services.js'
import { getOrCreateCounterpartySubAccount } from '../../masters/subAccounts.js'
import { foldBankText, mentionsName } from '../bankText.js'
import { confirmEntry, listDrafts, updateLineAccount } from '../confirm.js'
import { guessByMerchant } from '../merchants.js'
import { updateEntry } from '../entries.js'
import { withSuggestions } from '../draftSuggestions.js'
import { assignPayments } from '../reguess.js'
import { createRule } from '../rules.js'

describe('明細の文字の見比べ', () => {
  it('半角カナ・小さい字・長音の書き方の違いをそろえる', () => {
    expect(foldBankText('ｽﾀ-ﾊﾞﾂｸｽ ｺ-ﾋ-')).toBe(foldBankText('スターバックス コーヒー'))
    expect(foldBankText('ﾐﾂﾋﾞｼUFJﾆｺｽ')).toBe(foldBankText('ミツビシUFJニコス'))
  })

  it('振込の名義は法人の略号を外して比べる', () => {
    expect(mentionsName('フリコミ カ)ソラノワ', ['ソラノワ'])).toBe(true)
    expect(mentionsName('ﾌﾘｺﾐ ｿﾗﾉﾜ(ｶ', ['株式会社ソラノワ', 'カブシキガイシャソラノワ'])).toBe(true)
    expect(mentionsName('フリコミ カ)ミナトシヨウジ', ['ソラノワ', null])).toBe(false)
    // 短い名前は偶然に一致しやすいので、丸ごと同じときだけ
    expect(mentionsName('フリコミ カ)アオゾラ', ['ソラ'])).toBe(false)
    expect(mentionsName('フリコミ ド)ルポ', ['ルポ'])).toBe(true)
  })
})

describe('店名の辞書', () => {
  it('店名から科目を推測する', () => {
    expect(guessByMerchant('ｽﾀｰﾊﾞﾂｸｽ ｺｰﾋｰ', 'out')?.account).toBe('会議費')
    expect(guessByMerchant('ヤマト運輸', 'out')?.account).toBe('荷造運賃')
    expect(guessByMerchant('AMAZON WEB SERVICES', 'out')?.account).toBe('通信費')
    expect(guessByMerchant('東京電力エナジーパートナー', 'out')?.account).toBe('水道光熱費')
  })

  it('個人の支払いは経費にしない', () => {
    expect(guessByMerchant('ふるさとチョイス', 'out')).toMatchObject({
      account: '事業主貸',
      note: expect.stringContaining('所得控除'),
    })
    expect(guessByMerchant('国民年金保険料', 'out')?.account).toBe('事業主貸')
  })

  it('税金は、控除になるもの・ならないもの・経費になるものを言い分ける', () => {
    const note = (text: string) => guessByMerchant(text, 'out')?.note
    expect(note('ｼﾞﾕｳﾐﾝｾﾞｲ ｼﾌﾞﾔｸ')).toBe('自分の住民税（経費にも所得控除にもなりません）')
    expect(note('予定納税')).toBe('予定納税（経費にせず、確定申告で差し引きます）')
    expect(guessByMerchant('ｺｸｾﾞｲ', 'out')).toMatchObject({
      account: '未確定勘定',
      note: expect.stringMatching(/所得税.*事業主貸.*消費税.*租税公課/),
    })
    expect(guessByMerchant('ｼﾞﾄﾞｳｼﾔｾﾞｲ', 'out')?.account).toBe('租税公課')
  })

  it('半角カナで届く、銀行の引き落とし', () => {
    const names = {
      ｱｵﾊﾞﾃﾞﾝﾘﾖｸ: '水道光熱費',
      ﾄｳｷﾖｳｶﾞｽ: '水道光熱費',
      ｽｲﾄﾞｳﾘﾖｳｷﾝ: '水道光熱費',
      'ﾔﾏﾀﾞﾌﾄﾞｳｻﾝ(ﾕ': '地代家賃',
      ｶｲｼﾞﾖｳｶｻｲ: '損害保険料',
      ﾆﾂﾎﾟﾝｾｲﾒｲ: '事業主貸',
      ﾌﾘｺﾐﾃｽｳﾘﾖｳ: '支払手数料',
    }
    for (const [text, account] of Object.entries(names))
      expect(guessByMerchant(text, 'out')?.account, text).toBe(account)
    expect(guessByMerchant('ｶﾞｽﾄ ﾒｸﾞﾛﾃﾝ', 'out')).toBeNull()
  })

  it('現金の出し入れは、手数料と取り違えない', () => {
    expect(guessByMerchant('ATM出金', 'out')).toMatchObject({
      account: '事業主貸',
      note: expect.stringContaining('「現金」'),
    })
    expect(guessByMerchant('ATM手数料', 'out')?.account).toBe('支払手数料')
    expect(guessByMerchant('カ-ド ATM 入金', 'in')).toMatchObject({
      account: '事業主借',
      note: expect.stringContaining('「現金」'),
    })
  })

  it('英字の短い語は、ほかの単語の一部に当てない', () => {
    expect(guessByMerchant('PAWS PET SHOP', 'out')).toBeNull()
    expect(guessByMerchant('AWS EMEA', 'out')?.word).toBe('AWS')
  })

  it('振込の相手は人の名前かもしれないので、短いカナの店名で決めない', () => {
    expect(guessByMerchant('フリコミ ノジマ ケンタ', 'out')).toBeNull()
    expect(guessByMerchant('ノジマ 目黒店', 'out')?.account).toBe('消耗品費')
  })

  it('知らない店は推測しない', () => {
    expect(guessByMerchant('PAYPAY カ)ペイペイ', 'out')).toBeNull()
    expect(guessByMerchant('東京電力', 'in')).toBeNull()
  })
})

describe('取込明細の相手科目（どの取込経路でも同じ順番で決まる）', () => {
  const BOOK = 'u_guess'
  let tmp: string
  let router: DbRouter
  let db: DataDb
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-guess-'))
    process.env.DATA_DIR = tmp
    router = new DbRouter()
    db = router.bookDb(BOOK)
    seedDataPlane(db)
    db.insert(fiscalYears)
      .values({
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        status: 'open',
        createdAt: '2026-01-01T00:00:00Z',
      })
      .run()
    registerService(db, { serviceKey: 'bank_ufj' })
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const accountId = (name: string) =>
    db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
  /** 科目の候補が付いていない明細（アプリの巡回が送ってくる形）を取り込み、できた下書きを返す。 */
  const take = (txns: Partial<BankTxn>[], ref = 'bank_ufj-1') => {
    bankImport(router, BOOK, {
      accountRef: ref,
      transactions: txns.map((t) => ({
        txnDate: '2026-05-10',
        amount: 1000,
        direction: 'out',
        description: '',
        ...t,
      })),
    })
    return drafts()
  }
  const drafts = () => {
    const listed = listDrafts(db, [1])
    const cards = new Map(withSuggestions(db, listed).map((d) => [d.id, d.card]))
    return listed.map((d) => ({
      counter: [d.lines[1].accountName, d.lines[1].subAccountName].filter(Boolean).join('/'),
      ...d.origin,
      source: d.source,
      edited: d.edited,
      card: cards.get(d.id),
      draft: d,
    }))
  }
  const layout = { header: null, roles: ['date', 'text', 'out'], outValues: [] }

  it('自動仕訳ルールが店名の辞書に勝ち、そのまま確定してよい確かさになる', () => {
    createRule(db, {
      matchOp: 'contains',
      matchValue: 'スターバックス',
      direction: 'any',
      amountMin: null,
      amountMax: null,
      accountRef: null,
      resultAccountId: accountId('接待交際費'),
      resultSubAccountId: null,
      resultTaxCategoryId: null,
      memo: null,
    })
    expect(take([{ description: 'スターバックス 目黒店' }])[0]).toMatchObject({
      counter: '接待交際費',
      confidence: 'high',
      reason: '自動仕訳ルール「スターバックス」',
    })
  })

  it('辞書の推測を直して確定すると、次からは直した科目になる', () => {
    const [first] = take([{ description: 'スターバックス 目黒店' }])
    expect(first).toMatchObject({
      counter: '会議費',
      confidence: 'medium',
      reason: '「スターバックス」から推測',
      edited: false,
    })
    updateLineAccount(db, first.draft.lines[1].id, { accountId: accountId('接待交際費') })
    expect(listDrafts(db, [1])[0].edited).toBe(true)
    confirmEntry(db, first.draft.id)
    expect(
      take([{ description: 'スターバックス 目黒店', txnDate: '2026-06-10' }])[0],
    ).toMatchObject({
      counter: '接待交際費',
      confidence: 'high',
      reason: '前回と同じ科目（1回確定）',
    })
  })

  it('使わないことにした科目は、覚えていても辞書にあっても推測しない', () => {
    const [first] = take([{ description: 'スターバックス 目黒店' }])
    updateLineAccount(db, first.draft.lines[1].id, { accountId: accountId('接待交際費') })
    confirmEntry(db, first.draft.id)
    setAccountActive(db, accountId('接待交際費'), false)
    expect(
      take([{ description: 'スターバックス 目黒店', txnDate: '2026-06-10' }]).at(-1),
    ).toMatchObject({ counter: '会議費', reason: '「スターバックス」から推測' })
    setAccountActive(db, accountId('会議費'), false)
    expect(
      take([{ description: 'スターバックス 目黒店', txnDate: '2026-07-10' }]).at(-1),
    ).toMatchObject({ counter: '未確定勘定' })
  })

  it('前回、科目を分けた明細は、同じ科目1つで確定させない', () => {
    const [loan] = take([{ description: 'ﾍﾝｻｲ', amount: 55000 }])
    const [own, counter] = loan.draft.lines
    updateEntry(db, loan.draft.id, {
      entryDate: '2026-05-10',
      description: 'ﾍﾝｻｲ',
      lines: [
        own,
        { ...counter, accountId: accountId('借入金'), taxCategoryId: null, amount: 50000 },
        { side: 'debit', accountId: accountId('利子割引料'), amount: 5000 },
      ],
    })
    confirmEntry(db, loan.draft.id)
    expect(take([{ description: 'ﾍﾝｻｲ', amount: 55000, txnDate: '2026-06-10' }])[0]).toMatchObject({
      counter: '未確定勘定',
      confidence: 'medium',
      reason: '前回は科目を分けた明細',
    })
  })

  it('学習した科目でも、入出金の向きが逆なら確かめてもらう（返金など）', () => {
    const [bought] = take([{ description: 'オフィスグリコ' }])
    updateLineAccount(db, bought.draft.lines[1].id, { accountId: accountId('福利厚生費') })
    confirmEntry(db, bought.draft.id)
    expect(
      take([{ description: 'オフィスグリコ', direction: 'in', txnDate: '2026-06-10' }])[0],
    ).toMatchObject({ counter: '福利厚生費', confidence: 'medium' })
  })

  it('同じ摘要の履歴を、よく使う短い摘要より優先する', () => {
    const settle = (description: string, name: string, txnDate: string) => {
      const [d] = take([{ description, txnDate }])
      updateLineAccount(db, d.draft.lines[1].id, { accountId: accountId(name) })
      confirmEntry(db, d.draft.id)
    }
    settle('ミナト', '消耗品費', '2026-01-10')
    settle('ミナト', '消耗品費', '2026-01-11')
    settle('ミナトショボウ', '新聞図書費', '2026-01-12')
    expect(take([{ description: 'ミナトショボウ' }])[0]).toMatchObject({
      counter: '新聞図書費',
      confidence: 'high',
    })
  })

  it('カードの引き落としは、明細を取り込んでいるカードの未払金にする（費用の二重計上を防ぐ）', () => {
    expect(take([{ description: 'ミツビシUFJニコス' }])[0]).toMatchObject({
      counter: '未確定勘定',
      card: '三菱UFJ-VISA',
    })
    registerService(db, { serviceKey: 'card_mufg_visa' })
    expect(
      take([{ description: 'ミツビシUFJニコス', txnDate: '2026-06-10' }]).at(-1),
    ).toMatchObject({ counter: '未払金/三菱UFJ-VISA', confidence: 'medium' })
  })

  it('自分で登録したカードは、付けた名前が摘要にあれば引き落としとみなす', () => {
    registerCsvService(db, { name: '青葉カード', kind: 'card', layout })
    expect(take([{ description: '青葉カードサービス' }])[0]).toMatchObject({
      counter: '未払金/青葉カード',
      confidence: 'medium',
    })
  })

  it('よく使われるカードは、半角カナで届く引き落としの名義でも見分ける。呼び名を変えても、どこのカードかは忘れない', () => {
    expect(take([{ description: 'ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ' }])[0]).toMatchObject({
      counter: '未確定勘定',
      card: '三井住友カード',
    })
    registerCsvService(db, {
      name: '仕事用のカード',
      kind: 'card',
      layout,
      institution: '三井住友カード',
    })
    registerCsvService(db, { name: '楽天カード（予備）', kind: 'card', layout })
    const rows = take([
      { description: 'ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ', txnDate: '2026-06-10' },
      { description: 'ラクテンカ-ドサ-ビス', txnDate: '2026-06-11' },
    ])
    expect(rows.slice(-2).map((d) => d.counter)).toEqual([
      '未払金/仕事用のカード',
      '未払金/楽天カード（予備）',
    ])
  })

  it('デビットカードの利用は、カード会社の名前が入っていても、引き落としとみなさない', () => {
    registerCsvService(db, { name: 'JCBカード', kind: 'card', layout })
    expect(take([{ description: 'JCBデビット スターバックス' }])[0].counter).toBe('会議費')
  })

  it('あとからカードを追加すると、前に取り込んだ引き落としも、そのカードの支払いになる', () => {
    take([
      { description: 'ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ', txnDate: '2026-05-27' },
      { description: 'ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ', txnDate: '2026-06-27' },
      { description: 'ﾐﾂｲｽﾐﾄﾓｶ-ﾄﾞ (ｶ', txnDate: '2026-06-26' },
      { description: 'スターバックス', txnDate: '2026-06-28' },
    ])
    // 自分で科目を選んだ明細は、そのまま残す。
    const [chosen] = drafts()
    updateLineAccount(db, chosen.draft.lines[1].id, { accountId: accountId('事業主貸') })
    const card = registerCsvService(db, {
      name: '',
      kind: 'card',
      layout,
      institution: '楽天カード',
    })
    expect(assignPayments(db, card.subAccountId)).toBe(1)
    expect(drafts().map((d) => [d.counter, d.card])).toEqual([
      ['事業主貸', null],
      ['未確定勘定', '三井住友カード'],
      ['未払金/楽天カード', null],
      ['会議費', null],
    ])
    expect(assignPayments(db, card.subAccountId)).toBe(0)
  })

  it('カードを追加する前に覚えた科目は、引き落としに使わない（追加したあとに選び直した科目は使う）', () => {
    const settle = (name: string, txnDate: string) => {
      const d = take([{ description: 'ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ', txnDate }]).at(-1)!
      updateLineAccount(db, d.draft.lines[1].id, { accountId: accountId(name) })
      confirmEntry(db, d.draft.id)
    }
    settle('消耗品費', '2026-03-27')
    expect(take([{ description: 'ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ', txnDate: '2026-04-27' }])[0]).toMatchObject({
      counter: '消耗品費',
      confidence: 'high',
    })
    db.update(mappingHistory).set({ lastUsedAt: '2026-04-01T00:00:00.000Z' }).run()

    const card = registerCsvService(db, {
      name: '',
      kind: 'card',
      layout,
      institution: '楽天カード',
    })
    expect(assignPayments(db, card.subAccountId)).toBe(1)
    expect(drafts()[0]).toMatchObject({
      counter: '未払金/楽天カード',
      confidence: 'medium',
      edited: false,
    })

    settle('事業主貸', '2026-05-27')
    expect(take([{ description: 'ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ', txnDate: '2026-06-27' }]).at(-1)).toMatchObject({
      counter: '事業主貸',
      confidence: 'high',
    })
  })

  it('カードの返金は、買ったときと同じ科目を推測する', () => {
    registerService(db, { serviceKey: 'card_mufg_visa' })
    expect(
      take([{ description: 'ヨドバシカメラ 返品', direction: 'in' }], 'card_mufg_visa-1')[0],
    ).toMatchObject({
      counter: '消耗品費',
      confidence: 'medium',
      reason: '「ヨドバシ」から推測（返金）',
    })
  })

  it('カード明細の Amazon の代金は、注文を取り込んでいれば Amazon の未払金にする', () => {
    registerService(db, { serviceKey: 'card_mufg_visa' })
    const before = take([{ description: 'AMAZON.CO.JP' }], 'card_mufg_visa-1')
    expect(before[0].counter).toBe('消耗品費')
    registerService(db, { serviceKey: 'amazon' })
    expect(
      take(
        [
          { description: 'AMAZON.CO.JP', txnDate: '2026-06-10' },
          { description: 'AMAZON WEB SERVICES', txnDate: '2026-06-11' },
        ],
        'card_mufg_visa-1',
      ).map((d) => d.counter),
    ).toEqual(['消耗品費', '未払金/Amazon', '通信費'])
  })

  it('売掛金を管理している取引先からの入金は、その売掛金にする', () => {
    const cp = createCounterparty(db, { name: '株式会社ソラノワ', nameKana: 'ソラノワ' })
    getOrCreateCounterpartySubAccount(db, accountId('売掛金'), cp)
    expect(take([{ description: 'フリコミ カ)ソラノワ', direction: 'in' }])[0]).toMatchObject({
      counter: '売掛金/株式会社ソラノワ',
      reason: '株式会社ソラノワからの入金',
    })
  })

  it('カタログに無い銀行でも、消費税の納付は租税公課にする。前の年に未払で計上していれば、その精算', () => {
    const bank = registerCsvService(db, { name: '', kind: 'bank', layout, institution: '楽天銀行' })
    const pay = (txnDate: string) =>
      take([{ description: 'ｼﾖｳﾋｾﾞｲ ｵﾖﾋﾞ ﾁﾎｳｼﾖｳﾋｾﾞｲ', txnDate }], bank.accountRef).at(-1)
    expect(pay('2026-03-31')).toMatchObject({
      counter: '租税公課',
      confidence: 'high',
      reason: '消費税の納付（納めた年の経費）',
    })
    db.insert(openingBalances)
      .values({ fiscalYearId: 1, accountId: accountId('未払消費税'), side: 'credit', amount: 1000 })
      .run()
    expect(pay('2026-04-01')).toMatchObject({
      counter: '未払消費税',
      reason: '前の年に未払で計上した消費税の納付',
    })
  })

  it('自分の名義の振込は、個人の口座との行き来とみて事業主借・事業主貸にする', () => {
    updateBusinessSettings(db, { ownerName: '青葉 健', ownerNameKana: 'アオバ ケン' })
    const rows = take([
      { description: 'ﾌﾘｺﾐ ｱｵﾊﾞ ｹﾝ', direction: 'in', txnDate: '2026-05-01' },
      { description: '振込 アオバ ケン', txnDate: '2026-05-02' },
      { description: '振込 アオキ ケンジ', txnDate: '2026-05-03' },
    ])
    expect(rows.map((d) => [d.counter, d.reason])).toEqual([
      ['事業主借', '自分の名義の口座からの入金'],
      ['事業主貸', '自分の名義の口座への振込'],
      ['未確定勘定', null],
    ])
    expect(rows[0].confidence).toBe('medium')
  })

  it('候補の付いた明細（AI の提案）は推測で上書きしない', () => {
    const [d] = take([
      {
        description: 'スターバックス',
        treatment: 'unresolved',
        reason: '私用かもしれない',
        confidence: 'low',
      },
    ])
    expect(d).toMatchObject({
      counter: '未確定勘定',
      confidence: 'low',
      reason: '私用かもしれない',
    })
  })

  it('利息の源泉は、同じ取込の中の利息とも突き合わせる（並び順によらない）', () => {
    registerService(db, { serviceKey: 'bank_shinsei' })
    const drafts = take(
      [
        { description: '国税', amount: 109 },
        { description: '税引前利息', amount: 718, direction: 'in' },
      ],
      'bank_shinsei-1',
    )
    expect(drafts.map((d) => d.counter)).toEqual(['事業主貸', '事業主借'])
    expect(drafts.every((d) => d.source === 'auto_institution' && d.confidence === 'high')).toBe(
      true,
    )
  })

  it('補助科目の無い明細はどこにも当たらず、未確定勘定に置く', () => {
    expect(take([{ description: 'フリコミ ナカムラ ケンイチ' }])[0]).toMatchObject({
      counter: '未確定勘定',
      confidence: null,
      reason: null,
      edited: false,
    })
    expect(db.select().from(subAccounts).all().length).toBeGreaterThan(0)
  })
})
