// sites 5本で字面一致していた巡回骨格の共通ステップ（issue #164）。
// ここに置くのは「どのサイトでも同じでなければならない定型」だけで、
// サイト固有の判断（遷移経路・待ち方の特殊条件・検算）は各 sites/*.mjs に残す。
import { ScrapeError } from './errors.mjs'
import { failedOrder } from './ecOrder.mjs'
import { settle, waitFor, waitForHumanLogin } from './page.mjs'

/** ログイン待ちの既定タイムアウト（秒）。args.loginTimeout で上書き（6箇所に散っていた '480'）。 */
export const DEFAULT_LOGIN_TIMEOUT_SEC = 480

/** args.loginTimeout（文字列）→ 秒数。 */
export function loginTimeoutSec(args) {
  return parseInt(args.loginTimeout ?? String(DEFAULT_LOGIN_TIMEOUT_SEC), 10)
}

/**
 * SEL の正規表現キーを一括コンパイル（`new RegExp(sel.x)` の定型を畳む）。
 * @param {Record<string, unknown>} sel
 * @param {string[]} keys
 * @returns {Record<string, RegExp>}
 */
export function compileSel(sel, keys) {
  return Object.fromEntries(keys.map((k) => [k, new RegExp(sel[k])]))
}

/** 既存の先頭タブ（無ければ新規タブ）を診断対象として登録して返す。 */
export async function firstPage(context, run) {
  const page = context.pages()[0] ?? (await context.newPage())
  run.setPage(page)
  return page
}

/** 「URL を開いて落ち着くまで待つ」ステップ（open-login / open-orders / open-history の定型）。 */
export async function openAndSettle(run, page, url, stepName = 'open-login') {
  await run.step(stepName, async () => {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await settle(page)
  })
}

/**
 * 人のログインを待つステップ（10行中9行が同一だった定型）。
 * 判定は `loggedInRe`（本文テキストの正規表現）か、複合条件なら `isLoggedIn` コールバックで渡す。
 */
export async function waitLoginStep(run, page, { loggedInRe, isLoggedIn, message, args, log, onWaiting, isAborted }) {
  const check = isLoggedIn ?? (async (p) => loggedInRe.test(await p.locator('body').innerText()))
  await run.step('wait-login', () =>
    waitForHumanLogin(page, {
      isLoggedIn: check,
      message,
      timeoutSec: loginTimeoutSec(args),
      log,
      onWaiting,
      isAborted,
    })
  )
}

/** 人の操作による中断をループ先頭で検査する（5箇所同一だった定型）。 */
export function throwIfAborted(isAborted, step) {
  if (isAborted?.()) throw new ScrapeError(step, '人の操作で中断された')
}

/** 同じ画面で確認が続けて出たら、それ以上は開きにいかない回数。 */
const CHECKS_LIMIT = 3
const NOTHING = { orderId: null, isOrder: false, isCheck: false, title: '' }

/** 同じ場所か（`?` より後ろは見ない）。確認画面へは、別の場所へ移されることがある。 */
function samePath(a, b) {
  try {
    const [x, y] = [new URL(a), new URL(b)]
    return x.origin === y.origin && x.pathname === y.pathname
  } catch {
    return false
  }
}

/**
 * 画面を開き、**欲しい画面（isIt）が出たことを確かめてから**戻る `open` と、いまの画面を見る `look` を作る。
 *
 * 途中でサインインのやり直しや「人間ですか」の確認が挟まったら、人が通すのを待って開き直す。確認にアプリは答えない。
 * 出ている画面を確かめずに読むと、確認を通した直後に、前の注文の画面を次の注文として読む
 * （同じ画面の中では検算が合うので気づけない。2026-12-28 に Amazon で実際に取り違えた）。
 *
 * @param {object} p
 * @param {string} p.site 案内に出す名前（Amazon・楽天）
 * @param {() => Promise<{orderId: string|null, isOrder: boolean, isCheck: boolean, title: string}>} p.see
 *   いま出ている画面。isOrder は注文の画面か一覧、isCheck はログインや確認らしい画面
 * @param {number} p.waitMs 欲しい画面が出るまで待つ上限
 */
export function pageOpener({ page, site, see, waitMs, args, log, onWaiting, isAborted }) {
  // 画面が切り替わる途中で読めなければ、何も出ていないものとする
  const look = async () => ({ ...NOTHING, ...(await see().catch(() => null)) })
  let unopened = 0 // 確認画面とは分からないまま、続けて開けなかった数
  const open = async (url, isIt) => {
    for (let checks = 0, again = false; ; ) {
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      await settle(page)
      let now = NOTHING
      const settled = async () => {
        now = await look()
        return isIt(now) || now.isCheck
      }
      await waitFor(page, settled, { timeout: waitMs })
      if (isIt(now)) {
        unopened = 0
        return
      }
      // 別の場所へ移された・確認らしい画面が出ている・続けて開けない、のどれかなら、人に見てもらう
      if (!(now.isCheck || !samePath(page.url(), url) || unopened > 0)) {
        if (!again) {
          again = true
          continue
        }
        unopened++
        throw new ScrapeError('order-page', `注文の画面が開かない（開いた画面:「${now.title}」）`)
      }
      if (checks++ === CHECKS_LIMIT)
        throw new ScrapeError(
          'human-check',
          `${site}の確認画面が続くので、ここで止めました`,
          '時間をおいてから、もう一度取り込む'
        )
      await waitForHumanLogin(page, {
        isLoggedIn: async () => {
          const s = await look()
          return s.isOrder && !s.isCheck
        },
        message: `${site}の確認画面が出ています。開いている窓で、注文の画面が出るまで進めてください`,
        timeoutSec: loginTimeoutSec(args),
        log,
        onWaiting,
        isAborted,
      }).catch((e) => {
        if (e.step !== 'login' || isAborted?.()) throw e
        throw new ScrapeError('human-check', `${site}の確認画面が通らないまま、時間切れになりました`)
      })
    }
  }
  return { open, look }
}

/**
 * 注文を1件ずつ読む。1件の失敗はその注文だけのことにして、残りを読み続ける。
 * 確認画面を通せずに止まったら、残りは開きにいかない（読めた分は残る）。
 */
export async function readOrders(heads, { run, isAborted, failedOrders, read }) {
  let stopped = null
  for (const head of heads) {
    throwIfAborted(isAborted, 'order-detail')
    if (stopped) {
      failedOrders.push(failedOrder(head, stopped))
      continue
    }
    await run
      .step(`order-${head.orderId}`, () => read(head))
      .catch((e) => {
        // 窓を閉じられたら続けられない
        if (e.step === 'window' || isAborted?.()) throw e
        if (e.step === 'human-check') stopped = e.message
        failedOrders.push(failedOrder(head, e.message))
      })
  }
}

/** 期間内の注文のうち、まだ取り込んでいないもの。取込済みは開かない（開く数が減れば、確認画面も出にくい）。 */
export function freshOrders(list, args, log) {
  const known = new Set(args.skipOrders)
  const fresh = list.filter((h) => !known.has(h.orderId))
  log(`  期間内 ${list.length} 件（うち取込済み ${list.length - fresh.length} 件）`)
  return fresh
}

/** 証跡スクリーンショット（有効時のみ・fullPage）。補助なので、撮れなくても（窓が隠れているときなど）読み取りは活かす。 */
export async function saveShot(evidence, page, name) {
  if (!evidence.enabled) return
  const shot = await page.screenshot({ fullPage: true }).catch(() => null)
  if (shot) await evidence.save(name, shot)
}

/**
 * ページ送りリンク（role=link・可視のみ）。無ければ null。
 * 進め方（clickThrough＋settle / click のみ 等）はサイト固有なので呼び出し側が行う。
 */
export async function visibleNextLink(page, nextRe) {
  const next = page.getByRole('link', { name: nextRe }).first()
  if (!(await next.count()) || !(await next.isVisible().catch(() => false))) return null
  return next
}
