import type { ClosingEntriesState, ClosingStatus, IncomeTaxReturn, OddBalance } from '../api.js'
import { yen } from './format.js'
import { shortCompany } from './labels.js'

/** 決算の手順に出す行（文言はここだけで決める）。 */

/**
 * done=済んだ / todo=これから / warn=合っていない・入れ直しが要る / off=この年度には要らない /
 * option=やるかどうかを選べる / skipped=済ませずに年度を締めた
 */
export type StepState = 'done' | 'todo' | 'warn' | 'off' | 'option' | 'skipped'

export type StepKey =
  | 'opening'
  | 'compared'
  | 'assets'
  | 'entries'
  | 'suspense'
  | 'balances'
  | 'oddBalance'
  | 'invoiceGap'
  | 'openItems'
  | 'stock'
  | 'ownUse'
  | 'depreciation'
  | 'proration'
  | 'allowance'
  | 'consumptionTax'
  | 'incomeTaxFiling'
  | 'consumptionFiling'
  | 'close'

export interface ClosingStep {
  key: StepKey
  state: StepState
  title: string
  detail: string
  /** 元帳で確かめるもの（同じ key の行が並ぶ）。 */
  ledger?: Pick<OddBalance, 'accountId' | 'subAccountId'>
  /** 請求書で確かめるもの。1枚に決まらなければ null。 */
  documentId?: number | null
}

export interface ClosingSteps {
  /** 帳簿の内容がそろっているか。 */
  books: ClosingStep[]
  /** 期末に入れる仕訳。 */
  entries: ClosingStep[]
}

/** 手を動かす必要が残っている行か。 */
export const isPending = (step: ClosingStep): boolean =>
  step.state === 'todo' || step.state === 'warn'

/** まだ入れていない決算の仕訳。所得や税額は、これらを入れると変わる。無ければ null。 */
export function unbookedEntries({
  depreciation,
  proration,
}: Pick<ClosingStatus, 'depreciation' | 'proration'>): string | null {
  const missing = [
    !depreciation.upToDate &&
      depreciation.bookedAmount === null &&
      depreciation.outside.others.length === 0 &&
      '減価償却',
    !proration.upToDate && proration.bookedAmount === null && '家事按分',
  ].filter(Boolean)
  return missing.length > 0 ? `${missing.join('と')}の仕訳` : null
}

/** 所得税の額が、先に納めた分を引いた後だと分かるように添える。引くものが無ければ null。 */
export function prepaidNote({
  withholding,
  estimatedPrepaid,
}: Pick<IncomeTaxReturn, 'withholding' | 'estimatedPrepaid'>): string | null {
  const names = [withholding > 0 && '源泉徴収', estimatedPrepaid > 0 && '予定納税'].filter(Boolean)
  return names.length > 0
    ? `${names.join('と')}の${yen(withholding + estimatedPrepaid)}を引いた後`
    : null
}

/** 締めた年度の手順。もう変えられないので、これからやることとしては出さない。済ませずに締めたことは、そう書く。 */
const past = (steps: ClosingStep[]): ClosingStep[] =>
  steps
    .filter((s) => s.state !== 'option')
    .map((s) =>
      s.state === 'todo'
        ? { ...s, state: 'skipped', detail: `済ませずに締めました。${s.detail}` }
        : s,
    )

/** @param closed 締めた年度。 */
export function closingSteps(status: ClosingStatus, closed = false): ClosingSteps {
  // 開始残高が無ければ残高はどれも合わないので、先に入れてもらう。
  const waiting = !closed && status.opening === 'missing'
  const books = [
    entriesStep(status),
    ...suspenseStep(status),
    ...(waiting || status.checks.includes('noOpening') ? openingStep(status) : []),
    ...(waiting
      ? []
      : [balancesStep(status), ...oddBalanceSteps(status), ...invoiceGapSteps(status)]),
    openItemsStep(status),
  ]
  const entries = [
    stockStep(status),
    ...ownUseStep(status),
    depreciationStep(status),
    prorationStep(status),
    ...allowanceStep(status),
    ...consumptionTaxStep(status),
  ]
  return closed ? { books: past(books), entries: past(entries) } : { books, entries }
}

/**
 * 前の会計ソフトで申告した年度を、この帳簿に引き継ぐ手順。
 * 家事按分などの決算の仕訳は、移した仕訳にもう入っているので出さない。
 */
export function handoverSteps(status: ClosingStatus, closed = false): ClosingStep[] {
  const entries = entriesStep(status)
  const waiting = status.opening === 'missing'
  const steps = [
    ...(isPending(entries) ? [entries] : []),
    ...openingStep(status),
    comparedStep(status),
    assetsStep(status),
    ...suspenseStep(status),
    ...(!waiting && status.balances.unbalanced.length > 0 ? [balancesStep(status)] : []),
    ...(waiting ? [] : oddBalanceSteps(status)),
  ]
  return closed ? past(steps) : steps
}

function openingStep({ opening, filing: { year } }: ClosingStatus): ClosingStep[] {
  const step = (state: StepState, detail: string): ClosingStep[] => [
    { key: 'opening', state, title: `${year}年1月1日の開始残高を入れる`, detail },
  ]
  if (opening === 'carried') return []
  if (opening === 'entered') return step('done', '開始残高を入れてあります')
  if (opening === 'none') return step('off', 'この年に始めたので、要りません')
  return step('todo', `${year - 1}年分の決算書（貸借対照表）の、期末の額を写します`)
}

function comparedStep({ checks, filing: { year } }: ClosingStatus): ClosingStep {
  const title = '試算表を、前の会計ソフトと見比べる'
  if (checks.includes('compared'))
    return { key: 'compared', state: 'done', title, detail: '前の会計ソフトと同じ額でした' }
  return {
    key: 'compared',
    state: 'todo',
    title,
    detail: `${year}年12月31日の残高と、1年の売上・経費が同じか確かめます。違うときは、書き出したファイルに決算の仕訳が入っているかも見てください`,
  }
}

/** 前の会計ソフトの固定資産を、台帳に入れたか。償却は移した仕訳に入っているので、額が合えば済む。 */
function assetsStep({ depreciation }: ClosingStatus): ClosingStep {
  const { count, amount, bookedAmount, upToDate, unregistered, differing, outside } = depreciation
  const step = (state: StepState, detail: string): ClosingStep => ({
    key: 'assets',
    state,
    title: '固定資産を台帳に入れる',
    detail,
  })
  const moved = outside.others.reduce((sum, e) => sum + e.amount, 0)
  if (moved > 0 && count === 0)
    return step(
      'todo',
      `減価償却費${yen(moved)}のもとになった資産を、前の会計ソフトの台帳から写します。翌年からの償却の計算に使います`,
    )
  if (moved > 0)
    return step(
      'warn',
      `移した減価償却費は${yen(moved)}、台帳の計算は${yen(amount + outside.matched.amount)}で、額が違います。取得日・耐用年数・事業で使う割合を見比べてください`,
    )
  if (unregistered > 0 || differing.length > 0)
    return step(
      'todo',
      `${differing.length > 0 ? `${differing.join('・')}の残高が、台帳の合計と違います` : `固定資産かもしれない購入が${unregistered}件、台帳に入っていません`}。前の会計ソフトの台帳から写します`,
    )
  if (!upToDate)
    return step(
      bookedAmount === null ? 'todo' : 'warn',
      `移した仕訳に、台帳の計算どおりの減価償却費がありません。申告した額と同じなら、台帳から${yen(amount)}を入れます`,
    )
  if (outside.matched.count > 0)
    return step(
      'done',
      `移した減価償却費（${yen(outside.matched.amount)}）は、台帳の計算と同じ額です`,
    )
  return count > 0
    ? step('done', `${count}件・${yen(amount)}を経費に入れました`)
    : step('off', '固定資産も減価償却もありません')
}

function entriesStep({ entries: { confirmed, drafts, unbookedRows } }: ClosingStatus): ClosingStep {
  const step = (state: StepState, detail: string): ClosingStep => ({
    key: 'entries',
    state,
    title: '仕訳を確定する',
    detail,
  })
  const left = [
    drafts > 0 && `確認待ちの仕訳が${drafts}件`,
    unbookedRows > 0 && `仕訳になっていない取込明細が${unbookedRows}件`,
  ].filter(Boolean)
  if (left.length > 0)
    return step('todo', `${left.join('、')}あります。確定するまで決算書に入りません`)
  if (confirmed === 0)
    return step(
      'todo',
      'この年度の仕訳が、まだ1件もありません。明細を取り込むか、仕訳を入力してください',
    )
  return step('done', '確認待ちの仕訳も、仕訳になっていない取込明細もありません')
}

function suspenseStep({ entries: { suspense } }: ClosingStatus): ClosingStep[] {
  if (!suspense) return []
  const { accountId, amount } = suspense
  return [
    {
      key: 'suspense',
      state: 'warn',
      title: '未確定勘定をなくす',
      detail: `${yen(Math.abs(amount))}残っています。使い途に合う科目へ直してください`,
      ledger: { accountId, subAccountId: null },
    },
  ]
}

function balancesStep({ balances: { checked, unbalanced, short } }: ClosingStatus): ClosingStep {
  const title = '口座の残高を合わせる'
  if (unbalanced.length > 0) {
    const each = unbalanced.map((a) =>
      a.difference === 0
        ? `${a.label}（明細に抜けが${a.gaps}か所）`
        : `${a.label}（${yen(Math.abs(a.difference))}の差）`,
    )
    return {
      key: 'balances',
      state: 'warn',
      title,
      detail: `明細と帳簿の残高が合っていません: ${each.join('、')}`,
    }
  }
  if (checked === 0)
    return {
      key: 'balances',
      state: 'off',
      title,
      detail: '残高の載った明細がまだ無いので、通帳の12月31日の残高と貸借対照表を見比べてください',
    }
  if (short.length > 0) {
    const each = short.map(
      (a) => `${a.label}は${Number(a.lastDate.slice(5, 7))}月${Number(a.lastDate.slice(8))}日まで`,
    )
    return {
      key: 'balances',
      state: 'todo',
      title,
      detail: `明細が年末まで届いていません（${each.join('、')}）。年が明けてから、12月31日までの明細を取り込みます。取引の無かった口座も、もう一度取り込むと済みになります`,
    }
  }
  return {
    key: 'balances',
    state: 'done',
    title,
    detail: `${checked > 1 ? `${checked}つの口座とも、` : ''}明細の残高と帳簿の残高が同じです`,
  }
}

function oddBalanceSteps({ oddBalances }: ClosingStatus): ClosingStep[] {
  return oddBalances.map(({ accountId, subAccountId, title, detail }) => ({
    key: 'oddBalance',
    state: 'warn',
    title,
    detail,
    ledger: { accountId, subAccountId },
  }))
}

function invoiceGapSteps({ invoiceGaps }: ClosingStatus): ClosingStep[] {
  return invoiceGaps.map(({ name, short, documentId }) => ({
    key: 'invoiceGap',
    state: 'warn',
    title: `${shortCompany(name)}の売掛金が、入金待ちの請求書より${yen(short)}少なくなっています`,
    detail:
      '入金の仕訳があるのに、請求書が入金待ちのままかもしれません。請求書の「入金を記録」から、その仕訳と結び付けられます',
    documentId,
  }))
}

function openItemsStep({ checks }: ClosingStatus): ClosingStep {
  return {
    key: 'openItems',
    state: checks.includes('openItems') ? 'done' : 'todo',
    title: '年をまたぐ売上と支払いを入れる',
    detail:
      '12月までに終えた仕事で入金が年明けのものは売掛金に、買ったけれど支払いが年明けのものは未払金に入れます',
  }
}

function stockStep({ stock, checks, filing: { year } }: ClosingStatus): ClosingStep {
  const step = (state: StepState, detail: string): ClosingStep => ({
    key: 'stock',
    state,
    title: '在庫を数える（棚卸）',
    detail,
  })
  const total = (pick: 'opening' | 'closing') => stock.items.reduce((s, i) => s + (i[pick] ?? 0), 0)
  if (stock.manual) return step('done', '期首・期末の棚卸高は、仕訳入力で入っています')
  if (stock.outdated)
    return step(
      'warn',
      `期首の在庫が変わりました。入っている期首${yen(stock.outdated.bookedOpening)}を、${yen(total('opening'))}に入れ直してください（期末は${yen(total('closing'))}のまま）`,
    )
  if (stock.items.some((i) => i.closing !== null))
    return step('done', `期首 ${yen(total('opening'))} → 期末 ${yen(total('closing'))}`)
  if (checks.includes('stock')) return step('done', '期末の在庫はありません')
  if (stock.purchases === 0 && total('opening') === 0)
    return step('off', `${year}年の仕入も期首の在庫もないので、要りません`)
  const basis = [
    total('opening') > 0 && `期首の在庫 ${yen(total('opening'))}`,
    stock.purchases > 0 && `${year}年の仕入 ${yen(stock.purchases)}`,
  ].filter(Boolean)
  return step(
    'todo',
    `12月31日に残っている商品を数えて、仕入れた値段で入れます（${basis.join('・')}）`,
  )
}

/** 仕入れた商品を家で使った人だけがすること。仕入の無い人には出さない。 */
function ownUseStep({ stock, checks }: ClosingStatus): ClosingStep[] {
  const step = (state: StepState, detail: string): ClosingStep[] => [
    { key: 'ownUse', state, title: '家で使った商品を売上に入れる（家事消費）', detail },
  ]
  if (stock.ownUse > 0) return step('done', `${yen(stock.ownUse)}を家事消費等に入れました`)
  if (stock.purchases === 0) return []
  if (checks.includes('ownUse'))
    return step('done', '家で使ったり、人にあげたりした商品はありません')
  return step(
    'todo',
    '自分や家族で使った商品、人にあげた商品があれば、仕入れた値段か売値の7割の、高いほうで入れます（借方 事業主貸・貸方 家事消費等）',
  )
}

/** 計算して入れる仕訳の、入り具合。 */
function bookedState({
  count,
  bookedAmount,
  upToDate,
}: ClosingEntriesState): 'done' | 'todo' | 'warn' | 'off' {
  if (upToDate) return count === 0 ? 'off' : 'done'
  return bookedAmount === null ? 'todo' : 'warn'
}

function depreciationStep({ depreciation, filing: { year } }: ClosingStatus): ClosingStep {
  const { count, amount, bookedAmount, skipped, unregistered, differing, outside } = depreciation
  const state = bookedState(depreciation)
  const matched =
    outside.matched.count > 0 &&
    `もう入っている仕訳（${yen(outside.matched.amount)}）は、台帳の計算と同じ額です`
  const detail = {
    off: matched || 'この年度に償却する固定資産はありません',
    done: `${count}件・${yen(amount)}を経費に入れました`,
    todo: `固定資産${count}件ぶん、${yen(amount)}が${year}年の経費になります`,
    warn:
      bookedAmount === amount
        ? `入っている仕訳の科目が、いまの台帳の計算と違います。入れ直してください（経費の${yen(amount)}は変わりません）`
        : `固定資産の内容が変わりました。入っている${yen(bookedAmount ?? 0)}を、${yen(amount)}に入れ直してください`,
  }[state]
  const others = outside.others.reduce((sum, e) => sum + e.amount, 0)
  const left = [
    ...(others > 0
      ? [
          count === 0
            ? `減価償却費の仕訳が${yen(others)}ありますが、もとになった資産が台帳にありません。決算書の「減価償却費の計算」に載るように、台帳に追加してください`
            : `台帳から作ったのではない減価償却費の仕訳が、${outside.others.length}件・${yen(others)}あります。二重にならないように、固定資産の画面で確かめてください`,
        ]
      : []),
    ...(unregistered > 0
      ? [`固定資産かもしれない購入が${unregistered}件、台帳に入っていません`]
      : []),
    // 台帳に無い購入や、二重の償却があれば残高も違ってくるので、そちらだけを言う。
    ...(others === 0 && unregistered === 0 && differing.length > 0
      ? [`${differing.join('・')}の残高が、台帳の合計と違います`]
      : []),
    ...skipped.map((s) => `${s.name}は入れられません: ${s.reason}`),
  ]
  return {
    key: 'depreciation',
    state: left.length > 0 ? 'warn' : state === 'off' && matched ? 'done' : state,
    title: '減価償却費を入れる',
    detail: [...left, ...(others > 0 && state !== 'done' ? [] : [detail])].join('。'),
  }
}

function prorationStep({ proration, checks }: ClosingStatus): ClosingStep {
  const { count, amount, bookedAmount } = proration
  const step = (state: StepState, detail: string): ClosingStep => ({
    key: 'proration',
    state,
    title: '家事分を経費から除く（家事按分）',
    detail,
  })
  switch (bookedState(proration)) {
    case 'done':
      return step('done', `${count}件・${yen(amount)}を経費から除きました`)
    case 'todo':
      return step('todo', `${count}件ぶん、${yen(amount)}を事業主貸に振り替えます`)
    case 'warn':
      return step(
        'warn',
        bookedAmount === amount
          ? '経費の部門か税区分が変わりました。按分の仕訳を入れ直してください'
          : `経費か割合が変わりました。入っている${yen(bookedAmount ?? 0)}を、${yen(amount)}に入れ直してください`,
      )
    default:
      return checks.includes('proration')
        ? step('done', '家事と兼ねている経費はありません')
        : step(
            'todo',
            '自宅の家賃・電気代・電話代など、家事と兼ねているものがあれば、事業で使う割合を決めます',
          )
  }
}

function allowanceStep({ allowance, filing: { year } }: ClosingStatus): ClosingStep[] {
  if (!allowance) return []
  const { receivables, limit, carried, provided, upToDate, manual } = allowance
  const step = (state: StepState, detail: string): ClosingStep[] => [
    { key: 'allowance', state, title: '売掛金の貸倒れに備える（貸倒引当金）', detail },
  ]
  if (manual) return step('done', '貸倒引当金は、仕訳入力で入っています')
  const offer =
    limit > 0 &&
    `年末の売掛金など${yen(receivables)}の5.5%、${yen(limit)}を${year}年の経費にできます。同じ額が、${year + 1}年の収入に戻ります`
  const reversed = carried > 0 && `${year - 1}年の${yen(carried)}は、${year}年の収入に戻しました`
  const join = (...parts: (string | false)[]) => parts.filter(Boolean).join('。')
  if (!upToDate) {
    return provided === null
      ? step(
          'todo',
          join(`${year - 1}年の経費にした${yen(carried)}を、${year}年の収入に戻します`, offer),
        )
      : step(
          'warn',
          `年末の売掛金か、${year - 1}年の額が変わりました。入っている${yen(provided)}を、${yen(limit)}に入れ直してください`,
        )
  }
  if (provided !== null)
    return step('done', join(`${yen(provided)}を${year}年の経費に入れました`, reversed))
  return offer ? step('option', join(reversed, offer)) : step('done', join(reversed))
}

function consumptionTaxStep({ consumptionTax, filing: { year } }: ClosingStatus): ClosingStep[] {
  if (!consumptionTax || (consumptionTax.count === 0 && consumptionTax.upToDate)) return []
  const { amount, bookedAmount, upToDate } = consumptionTax
  const step = (state: StepState, detail: string): ClosingStep[] => [
    { key: 'consumptionTax', state, title: `消費税を${year}年の経費にする`, detail },
  ]
  if (bookedAmount === null)
    return step(
      'option',
      `これから納める${yen(amount)}を、未払として${year}年の経費にできます。入れなければ、納めた年の経費になります`,
    )
  if (!upToDate && amount === 0)
    return step(
      'warn',
      `これから納める消費税が無くなりました。未払に入っている${yen(bookedAmount)}を取り消してください`,
    )
  return upToDate
    ? step('done', `${yen(amount)}を未払消費税に計上しました`)
    : step(
        'warn',
        `消費税の計算が変わりました。入っている${yen(bookedAmount)}を、${yen(amount)}に入れ直してください`,
      )
}

/**
 * 事業で使う割合の入力（%）。「40」のほか、「16/40」のように面積や時間の比でも打てる。
 * 0.1% 未満は切り捨てる。読めない・0〜100% に入らないものは null。
 */
export function parseRatio(text: string): number | null {
  const t = text.normalize('NFKC').replace(/[%\s,]/g, '')
  const [, a, b] = /^(\d+(?:\.\d+)?)(?:[/÷](\d+(?:\.\d+)?))?$/.exec(t) ?? []
  if (a === undefined) return null
  const pct = b === undefined ? Number(a) : (Number(a) / Number(b)) * 100
  // 40/100*100 のような計算で出る端数（39.99999…）を、切り捨てで落とさない。
  return Number.isFinite(pct) && pct <= 100 ? Math.floor(pct * 10 + 1e-6) / 10 : null
}
