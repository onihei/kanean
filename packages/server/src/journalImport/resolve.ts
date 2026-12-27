import {
  FOOD_RATE_CUT,
  foldSearch,
  partnerKey,
  type Account,
  type Counterparty,
  type Department,
  type JournalAccountTarget,
  type JournalImportAccount,
  type JournalImportPlan,
  type JournalImportSub,
  type JournalImportTax,
  type SubAccount,
} from '@kanean/shared'
import { taxCategories } from '../db/data/schema.js'
import type { DataDb } from '../db/router.js'
import { foldBankText, foldName } from '../journal/bankText.js'
import { listAccounts } from '../masters/accounts.js'
import { listCounterparties } from '../masters/counterparties.js'
import { listDepartments } from '../masters/departments.js'
import { listSubAccounts } from '../masters/subAccounts.js'
import { foldAccount, shapeOf, taxCodeOf, usualName } from './names.js'
import type { ReadLine, Side } from './read.js'

/**
 * ファイルに書いてある名前（科目・補助科目・取引先・部門・税区分）を、この帳簿のものに結びつける（csv-format §9.3）。
 * 帳簿に無いものは id を null にしておき、取り込むときに作る。
 */

export interface Ref {
  /** null は、取り込むときにこの名前で作る。 */
  id: number | null
  name: string
}

export interface ResolvedLine {
  side: Side
  amount: number
  account: Ref
  sub: Ref | null
  partner: Ref | null
  department: Ref | null
  /** null は、科目の既定に従う。 */
  taxCategoryId: number | null
}

export interface Book {
  accounts: Account[]
  subs: SubAccount[]
  partners: Counterparty[]
  departments: Department[]
  taxes: (typeof taxCategories.$inferSelect)[]
}

export const readBook = (db: DataDb): Book => ({
  accounts: listAccounts(db, true),
  subs: listSubAccounts(db, { includeInactive: true }),
  partners: listCounterparties(db, true),
  departments: listDepartments(db, true),
  taxes: db.select().from(taxCategories).all(),
})

/**
 * 取引先の名前を比べる形。法人格の有無と、取引先の登録で同じ名前とみなす違い（かな・記号など。{@link partnerKey}）をそろえる。
 * 法人格はカタカナでも書いてあるので、先にひらがなをカタカナにする。
 */
const foldPartner = (name: string): string =>
  foldSearch(
    partnerKey(
      foldName(name.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))),
    ),
  )

/** 取引先ごとに補助科目を分ける科目。請求書や入金の照合と、同じ補助科目を使う。 */
const BY_PARTNER = ['売掛金', '買掛金']
/** 口座やカードを補助科目にする分類・科目。 */
const holdsAccounts = (a: Account): boolean => a.category === '現金及び預金' || a.name === '未払金'

/** 使わないことにしたもの（ほかにまとめた取引先など）より、使っているものを先に見る。 */
const activeFirst = <T extends { isActive: boolean }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => Number(b.isActive) - Number(a.isActive))

/** 名前から引く表。同じ名前とみなすものが2つあれば、先のもの。 */
function lookup<T extends { name: string }>(
  rows: readonly T[],
  fold: (name: string) => string,
): (name: string) => T | undefined {
  const map = new Map<string, T>()
  for (const row of rows) if (!map.has(fold(row.name))) map.set(fold(row.name), row)
  return (name) => map.get(fold(name))
}

/** 帳簿にあるものを名前で引く。無ければ、はじめて出てきた書き方の名前で作ることにする。 */
function refs<T extends { id: number; name: string }>(
  rows: readonly T[],
  fold: (name: string) => string,
) {
  const find = lookup(rows, fold)
  const fresh = new Map<string, Ref>()
  return {
    fresh,
    of: (name: string): Ref => {
      const known = find(name)
      if (known) return { id: known.id, name: known.name }
      const key = fold(name)
      if (!fresh.has(key)) fresh.set(key, { id: null, name })
      return fresh.get(key)!
    },
  }
}

export interface Names {
  accounts: JournalImportAccount[]
  subs: JournalImportSub[]
  taxes: JournalImportTax[]
  partners: string[]
  departments: string[]
}

/**
 * 科目の入れ先を決め、行を帳簿のものに直す関数を返す。入れ先が決まらない科目の行は null。
 * sharedTax は、税区分の列が借方と貸方に共通の形。
 */
export function resolver(
  book: Book,
  plan: JournalImportPlan,
  lines: readonly ReadLine[],
  sharedTax: boolean,
) {
  const accountById = new Map(book.accounts.map((a) => [a.id, a]))
  const subsOf = (accountId: number) => book.subs.filter((s) => s.accountId === accountId)
  const byName = lookup(activeFirst(book.accounts), foldAccount)

  const valid = (t: JournalAccountTarget | undefined): boolean => {
    if (!t) return false
    if (t.kind === 'new') return true
    return (
      accountById.has(t.accountId) &&
      (t.kind === 'sub' ||
        t.subAccountId === null ||
        subsOf(t.accountId).some((s) => s.id === t.subAccountId))
    )
  }
  const guess = (name: string): Pick<JournalImportAccount, 'target' | 'by'> => {
    const use = (a: Account, subAccountId: number | null = null) =>
      ({ kind: 'use', accountId: a.id, subAccountId }) as const
    const same = byName(name)
    if (same) return { target: use(same), by: 'same' }
    const usual = byName(usualName(name) ?? '')
    if (usual) return { target: use(usual), by: 'word' }
    const shape = shapeOf(name)
    if (!shape) return { target: null, by: null }
    if ('item' in shape)
      return {
        target: {
          kind: 'new',
          statementItemId:
            shape.item === 'expense' ? null : (byName(shape.item)?.statementItemId ?? null),
        },
        by: 'guess',
      }
    const parent = byName(shape.sub)
    if (!parent) return { target: null, by: null }
    const sub = similarSub(name, subsOf(parent.id))
    return {
      target: sub ? use(parent, sub.id) : { kind: 'sub', accountId: parent.id },
      by: 'guess',
    }
  }

  const accounts = new Map<string, JournalImportAccount>()
  for (const { account: name, side, amount } of lines) {
    if (!accounts.has(name)) {
      const chosen = plan.accounts?.[name]
      accounts.set(name, {
        name,
        count: 0,
        debit: 0,
        credit: 0,
        ...(valid(chosen) ? { target: chosen!, by: 'chosen' } : guess(name)),
      })
    }
    const a = accounts.get(name)!
    a.count++
    a[side] += amount
  }

  const partnerRefs = refs(activeFirst(book.partners), foldPartner)
  const departmentRefs = refs(book.departments, foldBankText)
  const subs = new Map<string, JournalImportSub>()
  const freshSubs = new Map<string, Ref>()
  const taxes = new Map<string, JournalImportTax>()

  /** 補助科目。帳簿に無ければ作る。 */
  const subRef = (accountKey: string, name: string, own: readonly SubAccount[]): Ref => {
    const known = own.find((s) => foldBankText(s.name) === foldBankText(name))
    if (known) return { id: known.id, name: known.name }
    const key = `${accountKey}\n${foldBankText(name)}`
    if (!freshSubs.has(key)) freshSubs.set(key, { id: null, name })
    return freshSubs.get(key)!
  }
  /** 名前の違う補助科目。人が選んだもの → 口座やカードなら、よく似た名前のもの → 同じ名前で作る。 */
  const subOf = (line: ReadLine, account: Account): Ref => {
    const own = subsOf(account.id)
    const same = own.find((s) => foldBankText(s.name) === foldBankText(line.sub))
    if (same) return { id: same.id, name: same.name }
    const key = `${line.account}\n${line.sub}`
    let row = subs.get(key)
    if (!row) {
      const chosen = plan.subs?.[line.account]?.[line.sub]
      const usable = chosen === null || own.some((s) => s.id === chosen)
      row = {
        account: line.account,
        name: line.sub,
        count: 0,
        accountId: account.id,
        subAccountId: usable
          ? chosen!
          : holdsAccounts(account)
            ? (similarSub(line.sub, own)?.id ?? null)
            : null,
      }
      subs.set(key, row)
    }
    row.count++
    const picked = own.find((s) => s.id === row.subAccountId)
    return picked ? { id: picked.id, name: picked.name } : subRef(String(account.id), line.sub, own)
  }

  const taxOf = (line: ReadLine, account: Account | undefined, date: string): number | null => {
    if (line.tax === '') return null
    if (
      sharedTax &&
      account?.reportType === 'BS' &&
      book.taxes.find((t) => t.id === account.defaultTaxCategoryId)?.code === 'OUT'
    )
      return null
    let row = taxes.get(line.tax)
    if (!row) {
      const code = taxCodeOf(line.tax)
      const id = book.taxes.find((t) => t.code === code)?.id ?? null
      const chosen = plan.taxes?.[line.tax]
      const usable = chosen === null || book.taxes.some((t) => t.id === chosen)
      row = { name: line.tax, count: 0, taxCategoryId: usable ? chosen! : id, unknown: id === null }
      taxes.set(line.tax, row)
    }
    row.count++
    const rate = book.taxes.find((t) => t.id === row.taxCategoryId)?.rate
    return rate === 1 && date < FOOD_RATE_CUT.from ? null : row.taxCategoryId
  }

  const resolve = (line: ReadLine, date: string): ResolvedLine | null => {
    const target = accounts.get(line.account)?.target
    if (!target) return null
    const account = target.kind === 'new' ? undefined : accountById.get(target.accountId)
    const byPartner = account !== undefined && BY_PARTNER.includes(account.name)
    // 売掛金の補助科目は得意先の名前なので、取引先としても登録する。
    const who =
      line.partner ||
      (byPartner && target.kind === 'use' && target.subAccountId === null ? line.sub : '')
    const partner = who === '' ? null : partnerRefs.of(who)
    const base = {
      side: line.side,
      amount: line.amount,
      account: { id: account?.id ?? null, name: account?.name ?? line.account },
      partner,
      department: line.department === '' ? null : departmentRefs.of(line.department),
      taxCategoryId: taxOf(line, account, date),
    }
    if (target.kind === 'sub')
      return {
        ...base,
        sub: subRef(String(target.accountId), line.account, subsOf(target.accountId)),
      }
    if (target.kind === 'new')
      return { ...base, sub: line.sub === '' ? null : subRef(`new\n${line.account}`, line.sub, []) }
    if (target.subAccountId !== null) {
      const { id, name } = book.subs.find((s) => s.id === target.subAccountId)!
      return { ...base, sub: { id, name } }
    }
    if (
      byPartner &&
      partner &&
      (line.sub === '' || foldPartner(line.sub) === foldPartner(partner.name))
    ) {
      const own = subsOf(account.id)
      const known =
        (partner.id === null ? undefined : own.find((s) => s.counterpartyId === partner.id)) ??
        own.find((s) => foldPartner(s.name) === foldPartner(partner.name))
      return {
        ...base,
        sub: known
          ? { id: known.id, name: known.name }
          : subRef(String(account.id), partner.name, own),
      }
    }
    return { ...base, sub: line.sub === '' ? null : subOf(line, account!) }
  }

  const names = (): Names => ({
    accounts: [...accounts.values()].sort((a, b) => b.count - a.count),
    subs: [...subs.values()].sort((a, b) => b.count - a.count),
    taxes: [...taxes.values()].sort((a, b) => b.count - a.count),
    partners: [...partnerRefs.fresh.values()].map((p) => p.name),
    departments: [...departmentRefs.fresh.values()].map((d) => d.name),
  })
  return { resolve, names }
}

/** 「三菱UFJ銀行」と「三菱UFJ銀行 新宿支店」のように、片方がもう片方を含む補助科目。1つに決まるときだけ返す。 */
function similarSub(name: string, subs: readonly SubAccount[]): SubAccount | undefined {
  const text = foldBankText(name)
  const hits = subs.filter((s) => {
    const own = foldBankText(s.name)
    return own.length >= 3 && text.length >= 3 && (own.includes(text) || text.includes(own))
  })
  return (
    hits.find((s) => foldBankText(s.name) === text) ?? (hits.length === 1 ? hits[0] : undefined)
  )
}
