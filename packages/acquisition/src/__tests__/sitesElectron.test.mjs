import { describe, it, expect, beforeEach } from 'vitest'
import { createElectronContext } from '../runtime/electron.mjs'
import { makeRunner } from '../core/runner.mjs'
import { saveShot } from '../core/steps.mjs'
import { makeFakeElectron } from './helpers/fakeElectron.mjs'
import { nullEvidence } from './helpers/fakeBrowser.mjs'
import * as mufg from '../sites/mufg.mjs'
import * as shinsei from '../sites/shinsei.mjs'
import * as ufjvisa from '../sites/ufjvisa.mjs'
import * as amazon from '../sites/amazon.mjs'
import * as rakuten from '../sites/rakuten.mjs'

/**
 * sites × Electron 殻の結合ゴールデンテスト（issue #172）。
 *
 * Electron 殻の evaluate は `fn.toString()` で関数を文字列化してページへ注入する
 * （runtime/electron.mjs）。**外側スコープを参照するコールバックはこの殻でだけ落ちる**が、
 * Playwright 殻と fakeBrowser は関数をそのまま呼ぶので検出できない。
 * ここでは各サイトの scrape を丸ごと Electron 殻（jsdom）へ通し、代表 HTML から
 * 期待の件数・検算が返ることを固定する＝閉包キャプチャの回帰が自動で捕まる。
 *
 * SEL は**同梱の DEFAULT_SEL をそのまま**使う（出荷している較正が動くことも検証対象）。
 */

let electron
beforeEach(() => {
  electron = makeFakeElectron()
})

/**
 * 待ち時間だけを短縮した context（意味論は不変・実測 1500ms 級の settle を 30ms に圧縮）。
 * ポーリングは回数が増えるだけで、待つ/待たないの契約は変わらない。
 */
function fastContext(context) {
  const wrapPage = (p) =>
    p &&
    new Proxy(p, {
      get(target, key) {
        if (key === 'waitForTimeout') return (ms) => target.waitForTimeout(Math.min(ms, 30))
        const v = target[key]
        return typeof v === 'function' ? v.bind(target) : v
      },
    })
  return {
    pages: () => context.pages().map(wrapPage),
    newPage: async () => wrapPage(await context.newPage()),
    waitForEvent: async (event, opts) => wrapPage(await context.waitForEvent(event, opts)),
    close: () => context.close(),
    fetchBinary: (url) => context.fetchBinary(url),
  }
}

/** サイト scrape を run.mjs 相当の道具立てで駆動する（分類・POST・watermark は関与しない）。 */
function drive(site, { args, tools, onWaiting = async () => {} } = {}) {
  const run = makeRunner(site.SOURCE, { log: () => {} })
  const context = fastContext(createElectronContext({ electron }))
  return site.scrape({
    context,
    sel: { ...site.DEFAULT_SEL, ...(site.DEFAULT_SEL.pageWaitMs && { pageWaitMs: 300 }) },
    args: { loginTimeout: '5', ...args },
    run,
    log: () => {},
    evidence: nullEvidence,
    tools,
    onWaiting,
    isAborted: () => false,
  })
}

// ---------------------------------------------------------------------------
// mufg（銀行・単一画面に全要素が同居する近似。期間指定→照会→テーブル抽出→残高チェーン検算）

const MUFG_PAGE = `<html><body>
<header><a href="#">ログアウト</a></header>
<nav><a href="#">入出金明細</a></nav>
<section>
  <select id="sl-period"><option value="1">当月</option><option value="5">期間指定</option></select>
  <input id="tx-start-date" type="date">
  <input id="tx-end-date" type="date">
  <select id="sl-filter-type"><option value="1">全取引</option></select>
  <select id="sl-filter-number"><option value="100">100件</option></select>
  <button id="bt-inquiry">条件を変更</button>
</section>
<table>
  <tr><th>日付</th><th>取引内容</th><th>お支払い金額</th><th>お預かり金額</th><th>残高</th></tr>
  <tr><td>2026年4月20日</td><td>振込 テスト</td><td>2,000</td><td></td><td>9,000</td></tr>
  <tr><td>2026年4月10日</td><td>入金 テスト</td><td></td><td>5,000</td><td>11,000</td></tr>
  <tr><td>2026年4月1日</td><td>期首入金</td><td></td><td>6,000</td><td>6,000</td></tr>
</table>
</body></html>`

describe('mufg × Electron 殻', () => {
  it('代表 HTML から 3 件を抽出し、新しい順表示を反転して残高チェーンが通る', { timeout: 30_000 }, async () => {
    electron.route(mufg.DEFAULT_SEL.loginUrl, MUFG_PAGE)
    const r = await drive(mufg, { args: { since: '2026-04-01', until: '2026-04-30' } })
    expect(r.transactions.map((t) => [t.txnDate, t.direction, t.amount, t.balance])).toEqual([
      ['2026-04-01', 'in', 6000, 6000],
      ['2026-04-10', 'in', 5000, 11000],
      ['2026-04-20', 'out', 2000, 9000],
    ])
    expect(r.verification).toEqual({ balanceChainOk: true, extractedRows: 3 })
    expect(r.warnings).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// shinsei（銀行・クリック遷移のみの SPA。照会アンカーで結果ページへ遷移し即ポーリングで掴む）

const SHINSEI_TOP = `<html><body>
<a href="#">ログアウト</a>
<a href="/account/activity">入出金明細</a>
</body></html>`

const SHINSEI_ACTIVITY = `<html><body>
<a href="#">ログアウト</a>
<span>過去の入出金明細を照会</span>
<span>期間を指定する</span>
<input id="beginDate"><input id="endDate">
<a role="button" href="/account/activity/result">照会</a>
</body></html>`

const SHINSEI_RESULT = `<html><body>
<a href="#">ログアウト</a>
<table>
  <tr><th>取引日</th><th>摘要</th><th>メモ</th><th>出金</th><th>入金</th><th>残高</th></tr>
  <tr><td>2026/04/15</td><td>カード引落</td><td>メモ1</td><td>1,200</td><td></td><td>8,800</td></tr>
  <tr><td>2026/04/05</td><td>給与</td><td></td><td></td><td>10,000</td><td>10,000</td></tr>
</table>
</body></html>`

describe('shinsei × Electron 殻', () => {
  it('TOP→明細→照会のクリック遷移で 2 件を抽出し、メモ列連結と残高チェーンが通る', { timeout: 30_000 }, async () => {
    electron.route('/account/activity/result', SHINSEI_RESULT) // 先勝ち＝より特定的な方を先に
    electron.route('/account/activity', SHINSEI_ACTIVITY)
    electron.route(shinsei.DEFAULT_SEL.topUrl, SHINSEI_TOP)
    const r = await drive(shinsei, { args: { since: '2026-04-05', until: '2026-04-30' } })
    expect(r.transactions.map((t) => [t.txnDate, t.direction, t.amount, t.description])).toEqual([
      ['2026-04-05', 'in', 10000, '給与'],
      ['2026-04-15', 'out', 1200, 'カード引落 メモ1'],
    ])
    expect(r.verification).toEqual({ balanceChainOk: true, extractedRows: 2 })
    expect(r.warnings).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// ufjvisa（カード・別タブ遷移＋請求月さかのぼり。未確定月の除外と「Σ明細＝新規ご利用額」検算）

const UFJVISA_TOP = `<html><body>
<a href="#">ログアウト</a>
<a href="https://mdc.example/summary" target="_blank">ご請求額・利用明細照会</a>
</body></html>`

const UFJVISA_SUMMARY = `<html><body>
<a href="https://mdc.example/detail.html?tag=abc&selectdt=202604">2026年4月分</a>
<a href="https://mdc.example/detail.html?tag=abc&selectdt=202603">2026年3月分</a>
</body></html>`

const MONTH_SELECT = `<select name="selectdt">
  <option value="202605">2026年5月</option>
  <option value="202604">2026年4月</option>
  <option value="202603">2026年3月</option>
</select>`

const UFJVISA_MAY = `<html><body><h2>2026年5月分(未確定分)</h2>${MONTH_SELECT}</body></html>`

const UFJVISA_APRIL = `<html><body>
<h2>2026年4月分</h2>
${MONTH_SELECT}
<table>
  <tr><th>利用日</th><th>利用店名</th><th>利用金額</th></tr>
  <tr><td>2026/4/12</td><td>店舗A</td><td>1,000</td></tr>
  <tr><td>2026/4/5</td><td>店舗B</td><td>2,500</td></tr>
  <tr><td></td><td>海外手数料（本体内包の注記行）</td><td>10</td></tr>
</table>
<table>
  <tr><th>ご利用区分</th><th>新規ご利用額（円）</th></tr>
  <tr><td>ショッピング</td><td>3,500</td></tr>
</table>
</body></html>`

const UFJVISA_MARCH = `<html><body>
<h2>2026年3月分</h2>
${MONTH_SELECT}
<table>
  <tr><th>利用日</th><th>利用店名</th><th>利用金額</th></tr>
  <tr><td>2026/3/10</td><td>店舗D（返金）</td><td>-200</td></tr>
  <tr><td>2026/3/3</td><td>店舗C</td><td>700</td></tr>
</table>
<table>
  <tr><th>ご利用区分</th><th>新規ご利用額（円）</th></tr>
  <tr><td>ショッピング</td><td>500</td></tr>
</table>
</body></html>`

describe('ufjvisa × Electron 殻', () => {
  it('別タブの請求月を since まで遡り、未確定月を除外して月次検算が通る', { timeout: 30_000 }, async () => {
    electron.route('selectdt=202605', UFJVISA_MAY)
    electron.route('selectdt=202604', UFJVISA_APRIL)
    electron.route('selectdt=202603', UFJVISA_MARCH)
    electron.route('mdc.example/summary', UFJVISA_SUMMARY)
    electron.route(ufjvisa.DEFAULT_SEL.loginUrl, UFJVISA_TOP)
    const r = await drive(ufjvisa, { args: { since: '2026-03-03', until: '2026-04-30' } })
    // 未確定の 202605 は billingMonths に入らない。注記行（日付なし）は捨てられ検算が合う
    expect(r.billingMonths).toEqual([
      { month: '202604', newUsageTotal: 3500, txnCount: 2 },
      { month: '202603', newUsageTotal: 500, txnCount: 2 },
    ])
    expect(r.transactions.map((t) => [t.txnDate, t.direction, t.amount])).toEqual([
      ['2026-03-03', 'out', 700],
      ['2026-03-10', 'in', 200],
      ['2026-04-05', 'out', 2500],
      ['2026-04-12', 'out', 1000],
    ])
    expect(r.verification).toEqual({ monthlyTotalsOk: true, extractedRows: 4 })
    expect(r.warnings).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// amazon（EC・注文一覧→詳細→PDF突合。突合NGは注文単位で failedOrders へ＝取り違えない）

const NAV = '<header id="navbar">Amazon</header>' // ふつうの画面には必ずある帯

const AMAZON_ORDERS = `<html><body>${NAV}
<h1>注文履歴</h1>
<label class="time-filter__label"><b>2件</b></label>
<div class="order-card">
  2026年4月10日
  <a href="https://www.amazon.co.jp/your-orders/order-details?orderID=249-1234567-1234567">注文の詳細</a>
</div>
<div class="order-card">
  2026年4月12日
  <a href="https://www.amazon.co.jp/your-orders/order-details?orderID=249-7654321-7654321">注文の詳細</a>
</div>
</body></html>`

const AMAZON_ORDERS_EMPTY = `<html><body>${NAV}<h1>注文履歴</h1><p>該当する注文はありません</p></body></html>`

const amazonDetail = (total, orderId) => `<html><head><title>注文の詳細</title></head><body>${NAV}
<h1>注文の詳細</h1>
<div data-component="orderId">${orderId}</div>
<div>ご請求額： ￥${total}</div>
<div>配送料・手数料： ￥410</div>
<div>ポイント： −￥100</div>
<span>領収書等</span>
<a href="https://www.amazon.co.jp/documents/download/abc123.pdf">適格請求書</a>
</body></html>`

const AMAZON_INVOICE_TEXT = [
  '内容 数量 価格 税率 税抜 税込',
  'テスト商品A 1 ￥1,264 10% ￥1,390 ￥1,390',
  '小計 ￥1,390',
].join('\n')

describe('amazon × Electron 殻', () => {
  it('一覧→詳細→PDF の 2 注文を処理し、突合OKは orders・NGは failedOrders に分かれる', { timeout: 30_000 }, async () => {
    electron.route('orderID=249-1234567-1234567', amazonDetail('1,700', '249-1234567-1234567')) // 1390+410−100=1700 → 突合OK
    electron.route('orderID=249-7654321-7654321', amazonDetail('9,999', '249-7654321-7654321')) // → 突合NG
    electron.route('startIndex=0', AMAZON_ORDERS)
    electron.route('your-orders/orders', AMAZON_ORDERS_EMPTY) // 2ページ目以降は空＝打ち切り
    const r = await drive(amazon, {
      args: { since: '2026-04-01', until: '2026-04-30' },
      tools: { pdfToText: async () => AMAZON_INVOICE_TEXT },
    })
    expect(r.orders).toHaveLength(1)
    expect(r.orders[0]).toMatchObject({
      orderId: '249-1234567-1234567',
      orderDate: '2026-04-10',
      orderTotal: 1700,
      shipping: 410,
      pointsUsed: 100,
    })
    expect(r.orders[0].lines).toEqual([
      {
        lineNo: 1,
        itemName: 'テスト商品A',
        quantity: 1,
        lineAmount: 1390,
        evidenceRef: 'https://www.amazon.co.jp/your-orders/order-details?orderID=249-1234567-1234567',
      },
    ])
    expect(r.failedOrders).toHaveLength(1)
    expect(r.failedOrders[0].orderId).toBe('249-7654321-7654321')
    expect(r.failedOrders[0].reason).toMatch(/突合NG/)
  })

  const card = (id, day, extra = '') =>
    `<div class="order-card">2026年4月${day}日 ${extra}<a href="/x?orderID=${id}">注文の詳細</a></div>`
  const orderList = (count, ...cards) =>
    `<html><body>${NAV}<h1>注文履歴</h1><label class="time-filter__label"><b>${count}件</b></label>${cards.join('')}</body></html>`

  /** 確認画面。Amazon の帯（ヘッダ）は、確認画面にも出る。 */
  const CHECK = `<html><head><title>Amazon</title></head><body>${NAV}<p>私は人間です</p></body></html>`
  /** 注文が並んだ一覧と、それぞれの詳細を用意する。html を渡せば、その注文の画面を差し替える。 */
  const orders = (entries) => {
    electron.route('startIndex=0', orderList(entries.length, ...entries.map(([id], i) => card(id, i + 1))))
    electron.route('your-orders/orders', AMAZON_ORDERS_EMPTY)
    for (const [id, html] of entries)
      electron.BrowserWindow.routes.push({
        pattern: `orderID=${id}`,
        get html() {
          return (typeof html === 'function' ? html() : html) ?? amazonDetail('1,700', id)
        },
      })
  }
  const [A, B, C] = ['249-1111111-1111111', '249-2222222-2222222', '249-3333333-3333333']
  const read = (over = {}) =>
    drive(amazon, {
      args: { since: '2026-04-01', until: '2026-04-30', ...over.args },
      tools: { pdfToText: async () => AMAZON_INVOICE_TEXT },
      onWaiting: over.onWaiting,
    })
  const idsOf = (list) => list.map((o) => o.orderId)

  it('途中で確認画面が出たら、人が通すのを待って、同じ注文から続ける', { timeout: 30_000 }, async () => {
    let checking = true
    orders([[A], [B, () => (checking ? CHECK : null)], [C]])
    const waiting = []
    const r = await read({
      onWaiting: async (message) => {
        waiting.push(message)
        if (message === null) return
        setTimeout(() => {
          checking = false
          electron.BrowserWindow.created[0].setHtml(amazonDetail('1,700', B)) // 人が通すと、元の注文へ戻る
        }, 50)
      },
    })
    expect(waiting).toEqual([expect.stringContaining('確認画面'), null])
    expect(electron.BrowserWindow.created[0].focused).toBe(true)
    expect(idsOf(r.orders)).toEqual([A, B, C])
    expect(r.failedOrders).toEqual([])
  })

  it('確認を通した直後に別の注文の画面が出ていても、頼んだ注文として読まない', { timeout: 30_000 }, async () => {
    // B を開いたのに、A の画面が出続ける（検算は A の画面の中で合うので、番号を見ないと気づけない）
    orders([[A], [B, amazonDetail('1,700', A)], [C]])
    const r = await read()
    expect(idsOf(r.orders)).toEqual([A, C])
    expect(r.failedOrders).toEqual([{ orderId: B, orderDate: '2026-04-02', reason: expect.stringContaining('注文の詳細') }])
  })

  it('確認と分からない画面でも、続けて開けなければ、人に見てもらう', { timeout: 30_000 }, async () => {
    let broken = true
    const odd = `<html><head><title>見慣れない画面</title></head><body>${NAV}</body></html>`
    orders([[A, odd], [B, () => (broken ? odd : null)], [C]])
    const waiting = []
    const r = await read({
      onWaiting: async (message) => {
        waiting.push(message)
        broken = false
        if (message !== null) setTimeout(() => electron.BrowserWindow.created[0].setHtml(amazonDetail('1,700', B)), 50)
      },
    })
    expect(waiting).toHaveLength(2)
    expect(idsOf(r.orders)).toEqual([B, C])
    expect(r.failedOrders).toEqual([{ orderId: A, orderDate: '2026-04-01', reason: expect.stringContaining('見慣れない画面') }])
  })

  it('確認を通せないまま時間切れなら、読めた分を残して止まり、残りは開きにいかない', { timeout: 30_000 }, async () => {
    orders([[A], [B, CHECK], [C]])
    const r = await read({ args: { loginTimeout: '0' } })
    expect(idsOf(r.orders)).toEqual([A])
    expect(r.failedOrders.map((o) => [o.orderId, o.reason])).toEqual([
      [B, expect.stringContaining('時間切れ')],
      [C, expect.stringContaining('時間切れ')],
    ])
    expect(electron.BrowserWindow.created[0]._url).toContain(B)
  })

  it('証跡の画像が撮れなくても、読めた注文は活かす', async () => {
    const saved = []
    const evidence = { enabled: true, save: async (name) => saved.push(name) }
    await saveShot(evidence, { screenshot: async () => Promise.reject(new Error('UnknownVizError')) }, 'a.png')
    await saveShot(evidence, { screenshot: async () => Buffer.from('png') }, 'b.png')
    expect(saved).toEqual(['b.png'])
  })

  it('取込済みの注文は開かない', { timeout: 30_000 }, async () => {
    orders([[A, CHECK], [B]])
    const r = await read({ args: { skipOrders: [A] } })
    expect(idsOf(r.orders)).toEqual([B])
    expect(r.failedOrders).toEqual([])
  })

  it('一覧の合計と詳細の請求額が違えば知らせる', { timeout: 30_000 }, async () => {
    electron.route('startIndex=0', orderList(1, card(A, 1, '合計 ￥1,234 ')))
    electron.route('your-orders/orders', AMAZON_ORDERS_EMPTY)
    electron.route(`orderID=${A}`, amazonDetail('1,700', A))
    const r = await read()
    expect(r.warnings).toEqual([expect.stringContaining('一覧の合計 1234円と、詳細の請求額 1700円が違います')])
  })

  it('デジタル注文は一覧の商品名と合計から読む。0円は数えず、分けられないものは失敗にする', { timeout: 30_000 }, async () => {
    const title = (t) => `<span class="yohtmlc-product-title">${t}</span>`
    electron.route('startIndex=0', orderList(3, card('D01-1111111-1111111', 3, `合計 ￥800 ${title('小説 上巻 Kindle版')}`), card('D01-2222222-2222222', 2, '合計 ￥0'), card('D01-3333333-3333333', 1, '合計 ￥1,100')))
    electron.route('your-orders/orders', AMAZON_ORDERS_EMPTY)
    const r = await drive(amazon, { args: { since: '2026-04-01', until: '2026-04-30' } })
    expect(r.orders).toEqual([
      {
        orderId: 'D01-1111111-1111111',
        orderDate: '2026-04-03',
        orderTotal: 800,
        shipping: 0,
        pointsUsed: 0,
        lines: [
          {
            lineNo: 1,
            itemName: '小説 上巻 Kindle版',
            quantity: 1,
            lineAmount: 800,
            evidenceRef: 'https://www.amazon.co.jp/your-orders/order-details?orderID=D01-1111111-1111111',
          },
        ],
      },
    ])
    expect(r.failedOrders.map((o) => o.orderId)).toEqual(['D01-3333333-3333333'])
    expect(r.warnings).toEqual([])
  })

  it('一覧に書いてある件数より少なければ、黙って済ませずに知らせる', { timeout: 30_000 }, async () => {
    electron.route('startIndex=0', orderList(5, card('D01-1111111-1111111', 3, '合計 ￥0')))
    electron.route('your-orders/orders', AMAZON_ORDERS_EMPTY)
    const r = await drive(amazon, { args: { since: '2026-04-01', until: '2026-04-30' } })
    expect(r.warnings).toEqual([expect.stringContaining('一覧に5件とありますが、1件しか')])
  })

  it('PDF の代わりにエラー画面が返った注文と、読み取りで落ちた注文だけを失敗にして、残りを取る', { timeout: 30_000 }, async () => {
    const third = orderList(3, card('249-1111111-1111111', 20))
    electron.route('orderID=249-1234567-1234567', amazonDetail('1,700', '249-1234567-1234567').replace('abc123', 'refused'))
    electron.route('orderID=249-7654321-7654321', amazonDetail('1,700', '249-7654321-7654321').replace('abc123', 'broken'))
    electron.route('orderID=249-1111111-1111111', amazonDetail('1,700', '249-1111111-1111111'))
    electron.route('startIndex=0', AMAZON_ORDERS)
    electron.route('startIndex=10', third)
    electron.route('your-orders/orders', AMAZON_ORDERS_EMPTY)
    // Amazon は断るときも HTTP 200 で HTML を返す
    electron.BrowserWindow.respond = (url) => ({ status: 200, text: url.includes('refused') ? '<html>400</html>' : url.includes('broken') ? '%PDF-broken' : '%PDF-1.4' })
    const r = await drive(amazon, {
      args: { since: '2026-04-01', until: '2026-04-30' },
      tools: {
        pdfToText: async (body) => {
          if (body.toString().includes('broken')) throw new Error('Invalid PDF structure.')
          return AMAZON_INVOICE_TEXT
        },
      },
    })
    expect(r.orders.map((o) => o.orderId)).toEqual(['249-1111111-1111111'])
    expect(r.failedOrders.map((o) => [o.orderId, o.reason])).toEqual([
      ['249-1234567-1234567', expect.stringContaining('別の画面が返った')],
      ['249-7654321-7654321', 'Invalid PDF structure.'],
    ])
  })
})

// ---------------------------------------------------------------------------
// rakuten（EC・一覧→詳細。注文日は注文番号由来・価格は number-display 祖先探索）

const RAKUTEN_LIST = `<html><body>
<h1>購入履歴</h1>
<li>
  2026/04/10 テストショップ
  <a href="https://order.my.rakuten.co.jp/purchase/detail?order_number=123456-20260410-00000001">注文詳細を見る</a>
</li>
</body></html>`

const RAKUTEN_DETAIL = `<html><body>
<h1>注文詳細</h1>
<p>注文番号 123456-20260410-00000001</p>
<div>支払い金額 2,000円</div>
<div>送料無料</div>
<div>ポイント利用 100</div>
<div class="item-block">
  <a href="https://item.rakuten.co.jp/testshop/item1/">テスト商品C 100ml</a>
  <div class="number-display">2,100円</div>
  <span>数量:1</span>
</div>
</body></html>`

// 数量2の実注文（ふるさと納税）を近似: number-display は単価・数量は「数量：」ラベル・
// 商品名に「×4」を含む（複合正規表現の最左マッチだとこれを数量と誤読していた）
const RAKUTEN_LIST_QTY2 = `<html><body>
<h1>購入履歴</h1>
<li>
  2026/08/29 テストショップ
  <a href="https://order.my.rakuten.co.jp/purchase/detail?order_number=400028-20260829-00000002">注文詳細を見る</a>
</li>
</body></html>`

const RAKUTEN_DETAIL_QTY2 = `<html><body>
<h1>注文詳細</h1>
<p>注文番号 400028-20260829-00000002</p>
<div>支払い金額 30,000円</div>
<div>送料無料</div>
<div class="item-block">
  <a href="https://item.rakuten.co.jp/testshop/item2/">トイレットペーパー 75m×4ロール×6P</a>
  <div class="number-display">15,000円</div>
  <span>数量： 2</span>
</div>
</body></html>`

describe('rakuten × Electron 殻', () => {
  const no = (n) => `123456-2026041${n}-0000000${n}`
  const detailUrl = (id) => `https://order.my.rakuten.co.jp/purchase/detail?order_number=${id}`
  const detailOf = (id) => RAKUTEN_DETAIL.replace('123456-20260410-00000001', id)
  const orders = (...ids) => {
    for (const id of ids) electron.route(`order_number=${id}`, detailOf(id))
    electron.route(rakuten.DEFAULT_SEL.historyUrl, `<html><body><h1>購入履歴</h1><span>${count ?? ids.length}件</span>${ids.map((id) => `<li>${id} <a href="${detailUrl(id)}">注文詳細を見る</a></li>`).join('')}</body></html>`)
  }
  let count = null // 一覧に書いてある件数（既定は、並べた数と同じ）
  beforeEach(() => (count = null))
  const range = { since: '2026-04-01', until: '2026-04-30' }

  it('クーポンは、商品が1つならその値引きとして引く。注記の番号を金額と読まない', { timeout: 30_000 }, async () => {
    const html = `<html><body><h1>注文詳細</h1><p>注文番号 ${no(1)}</p>
<div>小計 2,000円</div><div>送料 送料無料</div><div>クーポン利用</div><div>※</div><div>1</div><div>-200円</div><div>ポイント利用 -1,800円</div><div>支払い金額 0円</div>
<div><a href="https://item.rakuten.co.jp/shop/a/">技術書</a><div class="number-display">2,000円</div></div></body></html>`
    electron.route(`order_number=${no(1)}`, html)
    orders(no(1))
    const r = await drive(rakuten, { args: range })
    expect(r.failedOrders).toEqual([])
    expect(r.orders[0]).toMatchObject({ orderTotal: 0, pointsUsed: 1800, lines: [{ itemName: '技術書', lineAmount: 1800 }] })
  })

  it('一覧に書いてある件数より少なければ知らせる', { timeout: 30_000 }, async () => {
    count = 3
    orders(no(1))
    const r = await drive(rakuten, { args: range })
    expect(r.warnings).toEqual([expect.stringContaining('一覧に3件とありますが、1件しか')])
  })

  it('途中でログインをやり直すことになったら、人を待って、同じ注文から続ける', { timeout: 30_000 }, async () => {
    let out = true
    const detail = detailOf(no(1))
    electron.BrowserWindow.routes.push({ pattern: `order_number=${no(1)}`, get html() { return out ? '<html><body>楽天ID <input type="password"></body></html>' : detail } })
    orders(no(1), no(2))
    const waiting = []
    const r = await drive(rakuten, {
      args: range,
      onWaiting: async (message) => {
        waiting.push(message)
        if (message !== null) setTimeout(() => { out = false; electron.BrowserWindow.created[0].setHtml(detail) }, 50)
      },
    })
    expect(waiting).toEqual([expect.stringContaining('楽天の確認画面'), null])
    expect(r.orders.map((o) => o.orderId)).toEqual([no(1), no(2)])
    expect(r.failedOrders).toEqual([])
  })

  it('別の注文の番号が出ている画面を、頼んだ注文として読まない。取込済みの注文は開かない', { timeout: 30_000 }, async () => {
    electron.route(`order_number=${no(2)}`, detailOf(no(1)))
    orders(no(1), no(2), no(3))
    const r = await drive(rakuten, { args: { ...range, skipOrders: [no(1)] } })
    expect(r.orders.map((o) => o.orderId)).toEqual([no(3)])
    expect(r.failedOrders.map((o) => o.orderId)).toEqual([no(2)])
  })

  it('一覧→詳細で 1 注文を抽出し、送料無料=0・ポイント利用込みで突合が通る', { timeout: 30_000 }, async () => {
    electron.route('order_number=123456-20260410-00000001', RAKUTEN_DETAIL) // 先勝ち
    electron.route(rakuten.DEFAULT_SEL.historyUrl, RAKUTEN_LIST)
    const r = await drive(rakuten, { args: { since: '2026-04-01', until: '2026-04-30' } })
    expect(r.failedOrders).toEqual([])
    expect(r.orders).toHaveLength(1)
    expect(r.orders[0]).toMatchObject({
      orderId: '123456-20260410-00000001',
      orderDate: '2026-04-10', // 表示日付ではなく注文番号の YYYYMMDD 由来
      orderTotal: 2000,
      shipping: 0,
      pointsUsed: 100,
    })
    expect(r.orders[0].lines).toEqual([
      {
        lineNo: 1,
        itemName: 'テスト商品C 100ml',
        quantity: 1,
        lineAmount: 2100,
        evidenceRef: 'https://order.my.rakuten.co.jp/purchase/detail?order_number=123456-20260410-00000001',
      },
    ])
    expect(r.warnings).toEqual([])
  })

  it('数量2は「数量：」ラベルから取り、lineAmount=単価×数量で突合が通る（商品名の×4に釣られない）', { timeout: 30_000 }, async () => {
    electron.route('order_number=400028-20260829-00000002', RAKUTEN_DETAIL_QTY2) // 先勝ち
    electron.route(rakuten.DEFAULT_SEL.historyUrl, RAKUTEN_LIST_QTY2)
    const r = await drive(rakuten, { args: { since: '2026-08-01', until: '2026-08-31' } })
    expect(r.failedOrders).toEqual([])
    expect(r.orders).toHaveLength(1)
    expect(r.orders[0]).toMatchObject({ orderTotal: 30000, shipping: 0, pointsUsed: 0 })
    expect(r.orders[0].lines).toEqual([
      {
        lineNo: 1,
        itemName: 'トイレットペーパー 75m×4ロール×6P',
        quantity: 2,
        lineAmount: 30000,
        evidenceRef: 'https://order.my.rakuten.co.jp/purchase/detail?order_number=400028-20260829-00000002',
      },
    ])
    expect(r.warnings).toEqual([])
  })
})
