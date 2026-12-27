import type { BookBackups } from '@kanean/shared'
import type { DueInvoice, HomeFiling, HomeSummary, McpLinkStatus } from '../api.js'
import { ledgerRoute, type Route } from '../nav/route.js'
import type { IconName } from '../ui/Icon.js'
import { dateText, daysBetween, deadlineText, slashDate, todayIso } from './date.js'
import { yen } from './format.js'
import { SUSPENSE } from './review.js'

/** ホームの「やること」と、はじめの設定に出す行（文言はここだけで決める）。 */

export interface TodoItem {
  /** 並べる中で重ならない名前。 */
  key: string
  icon: IconName
  /** 期限を過ぎた・合っていないなど、放っておけないもの。 */
  urgent?: boolean
  title: string
  detail?: string
  action: string
  /** 開く画面。無ければ、その場で行う操作（年度を始める）。 */
  route?: Route
}

/** 「12/5」。今日と違う年なら「2027/3/15」。 */
const dayText = (iso: string, today: string): string =>
  iso.slice(0, 4) === today.slice(0, 4)
    ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8))}`
    : slashDate(iso).replaceAll('/0', '/')
const andMore = (n: number): string => (n > 1 ? ` ほか${n - 1}件` : '')

/** 控えの置き場所につながらないまま、この日数を過ぎたら知らせる。外付けのディスクは、ふだん外しておくもの。 */
const AWAY_DAYS = 7

/** 控えを取れていないことの知らせ。要らなければ null。 */
export function backupItem(
  { folder, lastAt, failure, copies }: BookBackups,
  today: string,
): TodoItem | null {
  if (!failure) return null
  const lastDay = lastAt && todayIso(new Date(lastAt))
  if (copies === null && lastDay && daysBetween(lastDay, today) < AWAY_DAYS) return null
  return {
    key: 'backup',
    icon: 'warn',
    urgent: true,
    title: lastDay
      ? `${dayText(lastDay, today)} のあと、控えを取れていません`
      : '控えを取れていません',
    detail: copies === null ? `置き場所の「${folder.label}」につながりません` : failure,
    action: '控えを見る',
    route: { tab: 'settings', settingsSection: 'data' },
  }
}

/** shownYear は画面で選んでいる年度。ほかの年度のことには、どの年度かを書き、開くときもその年度にする。 */
export function todoItems(
  { today, todo, setup, receivables }: HomeSummary,
  dueInvoices: readonly DueInvoice[] = [],
  shownYear?: number,
  backups?: BookBackups,
): TodoItem[] {
  const lost = backups && backupItem(backups, today)
  const items: TodoItem[] = lost ? [lost] : []
  const inYear = (year: number) =>
    year === shownYear ? { prefix: '', at: {} } : { prefix: `${year}年度の`, at: { year } }
  if (todo.nextYear !== null) {
    items.push({
      key: 'nextYear',
      icon: 'calendar',
      urgent: true,
      title: `${todo.nextYear}年度をまだ始めていません`,
      detail: `${todo.nextYear}年の取引を取り込んだり入力したりできるようになります`,
      action: `${todo.nextYear}年度を始める`,
    })
  }
  if (todo.drafts > 0)
    items.push({
      key: 'drafts',
      icon: 'inbox',
      title: `確認待ちの仕訳が${todo.drafts}件あります`,
      detail: '確定すると帳簿に入ります',
      action: '確認する',
      route: { tab: 'services' },
    })
  for (const { year, count } of todo.unbookedRows) {
    const { prefix, at } = inYear(year)
    items.push({
      key: `unbooked ${year}`,
      icon: 'list',
      title: `仕訳になっていない${prefix}取込明細が${count}件あります`,
      action: '明細を見る',
      route: { tab: 'raw', ...at },
    })
  }
  for (const { year, accountId, amount } of todo.suspense) {
    const { prefix, at } = inYear(year)
    items.push({
      key: `suspense ${year}`,
      icon: 'warn',
      title: `${prefix}${SUSPENSE}に${yen(amount)}残っています`,
      detail: '科目を決めていない仕訳です。元帳から開いて、使い途に合う科目へ直してください',
      action: '元帳を見る',
      route: { ...ledgerRoute('home', { accountId, subAccountId: null }), ...at },
    })
  }
  // 開始残高を入れるまでは必ず合わないので、先にそちらを案内する。
  if (setup.opening) {
    for (const { year, label, difference, gaps } of todo.unbalanced) {
      const { prefix, at } = inYear(year)
      items.push({
        key: `unbalanced ${year} ${label}`,
        icon: 'warn',
        urgent: true,
        title:
          difference === 0
            ? `${prefix}${label}の明細に抜けがあるようです`
            : `${prefix}${label}の残高が帳簿と合っていません`,
        detail:
          difference === 0
            ? `残高がつながらないところが${gaps}か所あります`
            : `差は${yen(Math.abs(difference))}です`,
        action: '差を調べる',
        route: { tab: 'reconcile', ...at },
      })
    }
    for (const { year, accountId, subAccountId, title, detail } of todo.oddBalances) {
      const { prefix, at } = inYear(year)
      items.push({
        key: `odd ${year} ${accountId}/${subAccountId ?? ''}`,
        icon: 'warn',
        urgent: true,
        title: prefix + title,
        detail,
        action: '元帳を見る',
        route: { ...ledgerRoute('home', { accountId, subAccountId }), ...at },
      })
    }
  }
  const overdue = receivables.filter((r) => r.dueDate !== null && r.dueDate < today)
  if (overdue.length > 0) {
    items.push({
      key: 'overdue',
      icon: 'invoice',
      urgent: true,
      title: `支払期限を過ぎた請求書が${overdue.length}件あります`,
      detail: `${overdue[0].counterpartyName ?? overdue[0].docNo ?? '請求書'} ${yen(overdue[0].amount)}（期限 ${dayText(overdue[0].dueDate!, today)}）${andMore(overdue.length)}`,
      action: '請求書を見る',
      route: {
        tab: 'invoices',
        ...(overdue.length === 1 && { documentId: overdue[0].documentId }),
      },
    })
  }
  if (dueInvoices.length > 0) {
    const [first] = dueInvoices
    items.push({
      key: 'dueInvoices',
      icon: 'invoice',
      title: `いつもの請求書のうち、${dueInvoices.length}件をまだ作っていません`,
      detail: `${first.counterpartyName}${first.subject ? `「${first.subject}」` : ''}${andMore(dueInvoices.length)}`,
      action: '下書きを作る',
      route: { tab: 'invoices' },
    })
  }
  if (todo.staleImports.length > 0) {
    const [first] = todo.staleImports
    items.push({
      key: 'stale',
      icon: 'download',
      title: 'しばらく明細を取り込んでいません',
      detail: `${first.name}（最後は${dayText(first.lastImportedOn, today)}）${andMore(todo.staleImports.length)}`,
      action: '取り込む',
      route: { tab: 'services' },
    })
  }
  if (todo.handovers.length > 0) {
    const [first] = todo.handovers
    items.push({
      key: 'handover',
      icon: 'closing',
      title: `${todo.handovers.map((year) => `${year}年度`).join('と')}の引き継ぎを終える`,
      detail: '前の会計ソフトと数字を見比べて、年度を締めます',
      action: '引き継ぎを進める',
      route: { tab: 'closing', year: first },
    })
  }
  // 前の会計ソフトから何年分も移した帳簿では、過ぎた年度の申告が続く。年度の数だけ並べず、1行にまとめる。
  const passed = todo.filings.filter(
    (f) => !f.closed && f.incomeTax.due < today && !f.incomeTax.filed && !f.consumption?.filed,
  )
  if (passed.length < 2) return [...items, ...todo.filings.flatMap((f) => filingItems(f, today))]
  const [first, last] = [passed[0].year, passed.at(-1)!.year]
  return [
    ...items,
    {
      key: 'filing passed',
      icon: 'send',
      urgent: true,
      title: `${first}年分から${last}年分までの決算と確定申告`,
      detail: '期限を過ぎています。提出済みなら、古い年度から順に締めてください',
      action: `${first}年度を締める`,
      route: { tab: 'closing', year: first },
    },
    ...todo.filings.filter((f) => !passed.includes(f)).flatMap((f) => filingItems(f, today)),
  ]
}

function filingItems(
  { year, closed, incomeTax, consumption }: HomeFiling,
  today: string,
): TodoItem[] {
  const taxes = [
    { name: '所得税', ...incomeTax },
    ...(consumption ? [{ name: '消費税', ...consumption }] : []),
  ]
  const changed = taxes.flatMap(({ name, difference }): TodoItem[] =>
    difference
      ? [
          {
            key: `changed ${year} ${name}`,
            icon: 'warn',
            urgent: true,
            title: `提出した後に、${year}年分の${name}が変わっています`,
            detail: `提出したとき ${yen(difference.filed)} → いまの帳簿 ${yen(difference.now)}`,
            action: '直し方を見る',
            route: { tab: 'filing', year },
          },
        ]
      : [],
  )
  const left = taxes.filter((t) => !t.filed)
  if (left.length === 0) return changed
  const urgent = left.some((t) => t.due < today)
  // 締めた年度は、もう額が決まっている。
  const named = (t: (typeof left)[number]) =>
    t.amount == null
      ? t.name
      : `${t.name} ${yen(Math.abs(t.amount))}${t.amount < 0 ? '（戻る額）' : ''}`
  const file = urgent || closed || incomeTax.filed
  const due: TodoItem = {
    key: `filing ${year}`,
    icon: 'send',
    urgent,
    title:
      left.length === 1 && incomeTax.filed
        ? `${year}年分の消費税の申告`
        : closed
          ? `${year}年分の確定申告`
          : `${year}年分の決算と確定申告`,
    detail: urgent
      ? `期限を過ぎています（${left.map((t) => `${t.name} ${dateText(t.due)}`).join('・')}）。提出済みなら記録してください`
      : left.map((t) => `${named(t)}は${deadlineText(t.due)}まで`).join('・'),
    action: file ? '申告へ進む' : '決算を進める',
    route: { tab: file ? 'filing' : 'closing', year },
  }
  return [...changed, due]
}

export interface SetupItem {
  /** 案内を消したときに覚えておく名前。 */
  key: string
  done: boolean
  title: string
  detail: string
  action: string
  route: Route
  /** 事業によっては要らないので、案内を消せる。そのボタンの名前。 */
  skip?: string
}

/** firstYear は帳簿のいちばん古い年度。開始残高は、ここに入れれば後の年度まで決まる。backups は、置き場所を選べるとき（デスクトップ版）だけ渡す。 */
export function setupItems(
  { setup }: HomeSummary,
  link: McpLinkStatus | null,
  firstYear: number,
  backups?: BookBackups,
): SetupItem[] {
  const ai = mcpLinkItem(link)
  return [
    {
      key: 'business',
      done: setup.business,
      title: '事業の情報を入力する',
      detail: '屋号・青色か白色か・消費税の計算方法',
      action: '入力する',
      route: { tab: 'settings', settingsSection: 'business' },
    },
    // 仕訳を付け始めた帳簿では、もう要らない。
    ...(setup.entries
      ? []
      : [
          {
            key: 'journal',
            done: false,
            title: 'いままでの仕訳帳を取り込む',
            detail: 'ほかの会計ソフトで付けた帳簿を、CSV で移せます',
            action: '取り込む',
            route: { tab: 'settings', settingsSection: 'data' },
            skip: '使わない',
          } as const,
        ]),
    {
      key: 'service',
      done: setup.service,
      title: '口座やカードを追加する',
      detail: '明細を取り込んで、仕訳を作れます',
      action: '追加する',
      route: { tab: 'services' },
      skip: '使わない',
    },
    {
      key: 'opening',
      done: setup.opening,
      title: '開始残高を入力する',
      detail: `${firstYear - 1}年から続けているなら、決算書の期末の額を写します`,
      action: '入力する',
      route: { tab: 'settings', settingsSection: 'opening', year: firstYear },
      skip: `${firstYear}年に始めたので不要`,
    },
    ...(backups
      ? [
          {
            key: 'backup',
            done: backups.folder.chosen,
            title: '控えの置き場所を選ぶ',
            detail:
              'いまは Mac の中だけにあります。iCloud Drive などに置くと、Mac が壊れても帳簿が残ります',
            action: '選ぶ',
            route: { tab: 'settings', settingsSection: 'data' },
            skip: 'このままにする',
          } as const,
        ]
      : []),
    ...(ai ? [ai] : []),
  ]
}

/**
 * AI 連携の疎通の案内。要らなければ null。
 *
 * アプリからは、相手が入っているかどうかは分からない。書けるのは観測できた到達と版の一致だけなので、
 * 「入っていない」「いま古い版が入っている」とは書かず、過去の観測として書く。
 * 同梱している版が分からないとき（ブラウザで開いているとき）は、比べようがないので何も言わない。
 */
export function mcpLinkItem(status: McpLinkStatus | null): SetupItem | null {
  if (!status || status.bundledVersion === null || status.matches) return null
  const base = {
    done: false,
    route: { tab: 'settings', settingsSection: 'ai' },
    skip: '使わない',
  } as const
  if (!status.seen) {
    return {
      ...base,
      key: 'ai',
      title: 'Claude Desktop とつなぐ',
      detail: '連携はまだ確認できていません。つなぐと、取込明細の科目分けを任せられます',
      action: '連携を確認する',
    }
  }
  const used =
    status.lastVersion === 'unknown' ? '版を名乗らない拡張' : `拡張 ${status.lastVersion}`
  const when = status.lastSeenAt ? `${slashDate(todayIso(new Date(status.lastSeenAt)))} に` : ''
  return {
    ...base,
    key: `ai-${status.bundledVersion}`,
    title: 'Claude Desktop の拡張を入れ直す',
    detail: `${when}${used} が使われました（同梱は ${status.bundledVersion}）`,
    action: '連携ファイルを書き出す',
  }
}
