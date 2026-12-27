import {
  assetKindOf,
  type JournalAccountTarget,
  type JournalImportAccount,
  type JournalImportEntry,
  type JournalImportPlan,
  type JournalImportPreview,
  type JournalImportReading,
  type JournalImportResult,
  type JournalImportView,
  type JournalImportYear,
  type JournalLayout,
} from '@kanean/shared'
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm'
import {
  accounts,
  attachments,
  counterparties,
  departments,
  fiscalYears,
  fixedAssets,
  importBatches,
  journalEntries,
  journalLines,
  openingBalances,
  prorationPayees,
  prorationSettings,
  statementItems,
  subAccounts,
  type ImportMade,
} from '../db/data/schema.js'
import { closedYearMessage, localToday } from '../db/lookups.js'
import { setClosingCheck } from '../closing/checks.js'
import { hasFirstOpening } from '../closing/openingBalances.js'
import type { DataDb } from '../db/router.js'
import { adoptDirectMethod } from '../fixedAssets/outside.js'
import { removeEntries } from '../journal/audit.js'
import { lineTaxResolver } from '../journal/lineTax.js'
import { createAccount } from '../masters/accounts.js'
import { setRecordMethod } from '../masters/businessSettings.js'
import { createCounterparty } from '../masters/counterparties.js'
import { createDepartment } from '../masters/departments.js'
import { createSubAccount, getOrCreateCounterpartySubAccount } from '../masters/subAccounts.js'
import { detectJournalLayout, journalLayoutFrom, lackingColumns } from './columns.js'
import { learnFromJournals } from './learn.js'
import { bodyStart, journalRows, readJournal, type ReadEntry } from './read.js'
import { readBook, resolver, type Book, type Ref, type ResolvedLine } from './resolve.js'
import { addYears, bookYears, planYears } from './years.js'

/**
 * ほかの会計ソフトが書き出した仕訳帳（CSV）を、この帳簿に取り込む（csv-format §9）。
 *
 * 試し読みと取り込みは同じ手順を通る。違いは、最後に書き込むかどうかだけ。
 * 取り込んだ仕訳は確定済みで入り、手入力の仕訳と同じように直せる。まとめて取り消すこともできる。
 */

/** journal_entries.source と import_batches.source_type。source_ref は「取込の id:中身から作った印」。 */
export const JOURNAL_CSV = 'journal_csv'

const SAMPLE_ROWS = 6
const SAMPLE_ENTRIES = 6
const SAMPLE_ERRORS = 50

interface Planned extends ReadEntry {
  /** 入れ先の決まらない科目があれば null。 */
  resolved: ResolvedLine[] | null
}

interface Prepared extends Omit<JournalImportPreview, 'reading'> {
  reading: JournalImportReading | null
  /** いまの選び方で取り込む仕訳。 */
  entries: Planned[]
  book: Book
}

function prepare(db: DataDb, buf: Buffer, plan: JournalImportPlan): Prepared {
  const rows = journalRows(buf)
  const layout = plan.layout ? journalLayoutFrom(plan.layout) : detectJournalLayout(rows)
  const lacking = lackingColumns(layout.roles)
  const start = bodyStart(layout, rows)
  const sample = rows
    .slice(start)
    .filter((r) => r.some((c) => c.trim() !== ''))
    .slice(0, SAMPLE_ROWS)
  const book = readBook(db)
  if (lacking.length > 0) return { layout, sample, lacking, reading: null, entries: [], book }

  const { entries: read, errors } = readJournal(layout, rows)
  const yearOf = (e: ReadEntry) => Number(e.date.slice(0, 4))
  const counts = new Map<number, number>()
  for (const e of read) counts.set(yearOf(e), (counts.get(yearOf(e)) ?? 0) + 1)
  const years = planYears(counts, bookYears(db), localToday(), plan)
  const chosen = new Set(years.filter((y) => y.chosen).map((y) => y.year))

  // 前に取り込んだ仕訳は飛ばす。名前の入れ先を聞くのも、これから入れる仕訳に出てくるものだけ。
  const taken = takenHashes(db)
  const wanted = read.filter((e) => chosen.has(yearOf(e)))
  const known = new Set(wanted.filter((e) => taken.has(e.hash)).map((e) => e.hash))
  const fresh = wanted.filter((e) => !known.has(e.hash))
  const { resolve, names } = resolver(
    book,
    plan,
    fresh.flatMap((e) => e.lines),
    hasSharedTax(layout),
  )
  const planned = fresh.map((e): Planned => {
    const resolved = e.lines.map((l) => resolve(l, e.date))
    return { ...e, resolved: resolved.includes(null) ? null : (resolved as ResolvedLine[]) }
  })
  const { same, others } = compareWithBook(db, planned, known)
  const entries = plan.keepSame ? planned : planned.filter((e) => !same.has(e))
  const dates = read.map((e) => e.date).sort()
  const { taxes: taxNames, ...rest } = names()
  const reading: JournalImportReading = {
    total: read.length,
    count: entries.length,
    from: dates[0] ?? '',
    to: dates.at(-1) ?? '',
    amount: entries.reduce(
      (s, e) => s + e.lines.reduce((t, l) => (l.side === 'debit' ? t + l.amount : t), 0),
      0,
    ),
    years,
    ...rest,
    taxes: taxNames,
    entries: entries.slice(0, SAMPLE_ENTRIES).map((e) => toView(e, book)),
    known: wanted.length - fresh.length,
    same: same.size,
    existing: others,
    taxExcluded: rest.accounts.some((a) => /^仮[払受]消費税/.test(a.name)),
    errors: errors.slice(0, SAMPLE_ERRORS),
    errorCount: errors.length,
  }
  return { layout, sample, lacking, reading, entries, book }
}

/** 税区分の列が、借方と貸方に共通か。 */
const hasSharedTax = ({ roles }: JournalLayout): boolean =>
  roles.includes('tax') && roles.includes('debit.account')

const labelOf = (book: Book, line: ResolvedLine): string | null =>
  book.taxes.find((t) => t.id === line.taxCategoryId)?.label ?? null

const toView = (e: Planned, book: Book): JournalImportEntry => ({
  rowNo: e.rowNo,
  date: e.date,
  slipNo: e.slip,
  description: e.text,
  lines: e.lines.map((l, i) => {
    const r = e.resolved?.[i]
    return {
      side: l.side,
      account: r?.account.name ?? l.account,
      sub: r ? (r.sub?.name ?? null) : l.sub || null,
      partner: r ? (r.partner?.name ?? null) : l.partner || null,
      tax: r ? labelOf(book, r) : null,
      amount: l.amount,
    }
  }),
})

/** 同じ日・同じ科目・同じ金額か（摘要や補助科目の書き方は、会計ソフトによって変わる）。 */
const contentKey = (
  date: string,
  lines: readonly { side: string; accountId: number; amount: number }[],
): string => [date, ...lines.map((l) => `${l.side}/${l.accountId}/${l.amount}`).sort()].join(' ')

const hashOf = (ref: string): string => ref.slice(ref.indexOf(':') + 1)

/** 前に取り込んで、いまも帳簿にある仕訳の印。 */
const takenHashes = (db: DataDb): Set<string> =>
  new Set(
    db
      .select({ ref: journalEntries.sourceRef })
      .from(journalEntries)
      .where(and(eq(journalEntries.source, JOURNAL_CSV), isNotNull(journalEntries.sourceRef)))
      .all()
      .map((r) => hashOf(r.ref!)),
  )

/** これから入れる仕訳と同じ内容のものが、もう帳簿にあるか。known は、このファイルから前に取り込んだ仕訳の印。 */
function compareWithBook(db: DataDb, entries: readonly Planned[], known: ReadonlySet<string>) {
  const same = new Set<Planned>()
  if (entries.length === 0) return { same, others: 0 }
  const dates = entries.map((e) => e.date).sort()
  const booked = new Map<
    number,
    {
      date: string
      ref: string | null
      lines: { side: string; accountId: number; amount: number }[]
    }
  >()
  for (const { id, date, ref, ...line } of db
    .select({
      id: journalEntries.id,
      date: journalEntries.entryDate,
      ref: journalEntries.sourceRef,
      side: journalLines.side,
      accountId: journalLines.accountId,
      amount: journalLines.amount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(gte(journalEntries.entryDate, dates[0]), lte(journalEntries.entryDate, dates.at(-1)!)),
    )
    .all()) {
    const entry = booked.get(id) ?? { date, ref, lines: [] }
    entry.lines.push(line)
    booked.set(id, entry)
  }
  const left = new Map<string, number>()
  let others = 0
  for (const { date, ref, lines } of booked.values()) {
    if (ref !== null && known.has(hashOf(ref))) continue
    others++
    const key = contentKey(date, lines)
    left.set(key, (left.get(key) ?? 0) + 1)
  }
  for (const e of entries) {
    if (!e.resolved || e.resolved.some((l) => l.account.id === null)) continue
    const key = contentKey(
      e.date,
      e.resolved.map((l) => ({ side: l.side, accountId: l.account.id!, amount: l.amount })),
    )
    const n = left.get(key) ?? 0
    if (n === 0) continue
    left.set(key, n - 1)
    same.add(e)
    others--
  }
  return { same, others }
}

/** 試しに読む。書き込まない。 */
export function previewJournal(
  db: DataDb,
  buf: Buffer,
  plan: JournalImportPlan,
): JournalImportPreview {
  const { layout, sample, lacking, reading } = prepare(db, buf, plan)
  return { layout, sample, lacking, reading }
}

/** 取り込む。途中で止まったら、何も残さない。 */
export function importJournal(
  db: DataDb,
  buf: Buffer,
  fileName: string,
  plan: JournalImportPlan,
): JournalImportResult {
  const { reading, entries, lacking, book } = prepare(db, buf, plan)
  if (!reading) throw new Error(`${lacking.join('と')}の列を選んでください`)
  const undecided = reading.accounts.filter((a) => a.target === null)
  if (undecided.length > 0)
    throw new Error(
      `「${undecided[0].name}」${undecided.length > 1 ? `など${undecided.length}個の科目` : ''}の入れ先を選んでください`,
    )
  if (entries.length === 0) throw new Error('取り込む仕訳がありません')
  const chosen = reading.years.filter((y) => y.chosen)

  return db.transaction(() => {
    const importedAt = new Date().toISOString()
    const years = addYears(
      db,
      chosen.map((y) => y.year),
    )
    const maker = masterMaker(db, reading.accounts, book, entries)
    const [{ id }] = db
      .insert(importBatches)
      .values({
        sourceType: JOURNAL_CSV,
        fileName,
        importedAt,
        rowCount: entries.length,
        errorCount: reading.errorCount,
      })
      .returning({ id: importBatches.id })
      .all()
    writeEntries(db, id, importedAt, entries, maker)
    markFiled(db, chosen)
    const directMethod = adoptDirectMethod(db)
    const made: ImportMade = { years, ...maker.made(), directMethod }
    db.update(importBatches).set({ made }).where(eq(importBatches.id, id)).run()
    const learned = learnFromJournals(db)

    const counts = new Map<number, number>()
    for (const e of entries)
      counts.set(Number(e.date.slice(0, 4)), (counts.get(Number(e.date.slice(0, 4))) ?? 0) + 1)
    const { hasOpening, years: all } = bookYears(db)
    return {
      id,
      count: entries.length,
      years: [...counts]
        .sort(([a], [b]) => a - b)
        .map(([year, count]) => {
          const plan = chosen.find((y) => y.year === year)
          return { year, count, isNew: plan?.state === 'new', filed: plan?.filed === true }
        }),
      made: {
        accounts: made.accounts.length,
        subAccounts: made.subAccounts.length,
        partners: made.partners.length,
        departments: made.departments.length,
      },
      learned,
      needsOpening: !hasOpening && counts.has(all[0].year),
      hasAssets: usesAssets(entries, book),
      directMethod,
    }
  })
}

/** 前の会計ソフトで申告ずみとした年度に、印を付ける（外したものは外す）。 */
function markFiled(db: DataDb, years: readonly JournalImportYear[]): void {
  const ids = new Map(
    db
      .select({ id: fiscalYears.id, startDate: fiscalYears.startDate })
      .from(fiscalYears)
      .all()
      .map((y) => [Number(y.startDate.slice(0, 4)), y.id]),
  )
  for (const { year, filed } of years)
    if (filed !== null) setClosingCheck(db, ids.get(year)!, 'elsewhere', filed)
}

/** 固定資産の科目か、減価償却費を使っているか。 */
function usesAssets(entries: readonly Planned[], book: Book): boolean {
  const ids = new Set(
    book.accounts
      .filter((a) => assetKindOf(a) !== null || a.name === '減価償却費')
      .map((a) => a.id),
  )
  return entries.some((e) =>
    e.resolved!.some((l) => l.account.id !== null && ids.has(l.account.id)),
  )
}

/** ファイルの科目ごとに、いちばん多く使っている税区分。新しく作る科目の既定にする。 */
function usualTaxes(entries: readonly Planned[]): Map<string, number> {
  const uses = new Map<string, Map<number, number>>()
  for (const e of entries) {
    for (const [i, { account }] of e.lines.entries()) {
      const tax = e.resolved?.[i].taxCategoryId
      if (tax == null) continue
      const counts = uses.get(account) ?? new Map<number, number>()
      counts.set(tax, (counts.get(tax) ?? 0) + 1)
      uses.set(account, counts)
    }
  }
  return new Map(
    [...uses].map(([name, counts]) => [name, [...counts].sort((a, b) => b[1] - a[1])[0][0]]),
  )
}

/** 帳簿に無い科目・補助科目・取引先・部門を、はじめて使うときに作る。 */
function masterMaker(
  db: DataDb,
  targets: readonly JournalImportAccount[],
  book: Book,
  entries: readonly Planned[],
) {
  const made: Omit<ImportMade, 'years' | 'directMethod'> = {
    items: [],
    accounts: [],
    subAccounts: [],
    partners: [],
    departments: [],
  }
  const byRef = new Map<Ref, number>()
  const byAccount = new Map<string, number>()
  const byName = new Map(targets.map((t) => [t.name, t]))
  const taxes = usualTaxes(entries)

  const accountId = (fileName: string, account: Ref): number => {
    const target = byName.get(fileName)!.target as JournalAccountTarget
    if (account.id !== null) return account.id
    const known = byAccount.get(fileName)
    if (known !== undefined) return known
    const { statementItemId } = target as Extract<JournalAccountTarget, { kind: 'new' }>
    const id = createAccount(db, {
      name: fileName,
      statementItemId,
      defaultTaxCategoryId: taxes.get(fileName) ?? null,
    })
    made.accounts.push(id)
    if (statementItemId === null)
      made.items.push(
        db.select({ id: accounts.statementItemId }).from(accounts).where(eq(accounts.id, id)).get()!
          .id,
      )
    byAccount.set(fileName, id)
    return id
  }
  const once = (ref: Ref, make: () => number): number => {
    if (ref.id !== null) return ref.id
    if (!byRef.has(ref)) byRef.set(ref, make())
    return byRef.get(ref)!
  }
  const partnerId = (partner: Ref): number =>
    once(partner, () => {
      const id = createCounterparty(db, { name: partner.name })
      made.partners.push(id)
      return id
    })
  const subId = (sub: Ref, account: number, partner: Ref | null): number =>
    once(sub, () => {
      // 売掛金・買掛金の取引先ごとの補助科目は、請求書や入金の照合と同じものを使う。
      const own =
        partner?.name === sub.name &&
        ['売掛金', '買掛金'].includes(book.accounts.find((a) => a.id === account)?.name ?? '')
      const id = own
        ? getOrCreateCounterpartySubAccount(db, account, partnerId(partner!))
        : createSubAccount(db, { accountId: account, name: sub.name })
      made.subAccounts.push(id)
      return id
    })
  const departmentId = (department: Ref): number =>
    once(department, () => {
      const id = createDepartment(db, department.name)
      made.departments.push(id)
      return id
    })
  /** 使わないことにしていた科目に仕訳が入るなら、また使えるようにする。 */
  const reopened = book.accounts
    .filter(
      (a) =>
        !a.isActive &&
        targets.some((t) => t.target && t.target.kind !== 'new' && t.target.accountId === a.id),
    )
    .map((a) => a.id)
  if (reopened.length > 0)
    db.update(accounts).set({ isActive: true }).where(inArray(accounts.id, reopened)).run()
  return { accountId, partnerId, subId, departmentId, made: () => made }
}

function writeEntries(
  db: DataDb,
  batchId: number,
  at: string,
  entries: readonly Planned[],
  maker: ReturnType<typeof masterMaker>,
): void {
  const yearIds = new Map(
    db
      .select()
      .from(fiscalYears)
      .all()
      .map((y) => [y.startDate.slice(0, 4), y.id]),
  )
  const taxOf = lineTaxResolver(db)
  const p = sql.placeholder
  const addEntry = db
    .insert(journalEntries)
    .values({
      fiscalYearId: p('year'),
      entryDate: p('date'),
      slipNo: p('slip'),
      description: p('text'),
      memo: p('memo'),
      source: JOURNAL_CSV,
      sourceRef: p('ref'),
      status: 'confirmed',
      createdAt: at,
      updatedAt: at,
    })
    .returning({ id: journalEntries.id })
    .prepare()
  const addLine = db
    .insert(journalLines)
    .values({
      entryId: p('entry'),
      lineNo: p('no'),
      side: p('side'),
      accountId: p('account'),
      subAccountId: p('sub'),
      departmentId: p('department'),
      counterpartyId: p('partner'),
      amount: p('amount'),
      taxCategoryId: p('tax'),
      taxAmount: p('taxAmount'),
    })
    .prepare()
  for (const e of entries) {
    const { id: entry } = addEntry.get({
      year: yearIds.get(e.date.slice(0, 4))!,
      date: e.date,
      slip: e.slip || null,
      text: e.text || null,
      memo: e.memo || null,
      ref: `${batchId}:${e.hash}`,
    })
    for (const [i, line] of e.resolved!.entries()) {
      const account = maker.accountId(e.lines[i].account, line.account)
      const sub = line.sub && maker.subId(line.sub, account, line.partner)
      const tax = taxOf({
        accountId: account,
        subAccountId: sub,
        taxCategoryId: line.taxCategoryId,
        amount: line.amount,
        date: e.date,
      })
      addLine.run({
        entry,
        no: i + 1,
        side: line.side,
        account,
        sub,
        department: line.department && maker.departmentId(line.department),
        partner: line.partner && maker.partnerId(line.partner),
        amount: line.amount,
        tax: tax.taxCategoryId,
        taxAmount: tax.taxAmount,
      })
    }
  }
}

const ofBatch = (id: number) =>
  and(eq(journalEntries.source, JOURNAL_CSV), sql`${journalEntries.sourceRef} like ${`${id}:%`}`)

/** これまでに取り込んだ仕訳帳（新しい順）。 */
export function listJournalImports(db: DataDb): JournalImportView[] {
  return db
    .select({
      id: importBatches.id,
      fileName: importBatches.fileName,
      importedAt: importBatches.importedAt,
    })
    .from(importBatches)
    .where(eq(importBatches.sourceType, JOURNAL_CSV))
    .orderBy(desc(importBatches.id))
    .all()
    .map(({ id, fileName, importedAt }) => {
      const [rest] = db
        .select({
          count: sql<number>`count(*)`,
          from: sql<string | null>`min(${journalEntries.entryDate})`,
          to: sql<string | null>`max(${journalEntries.entryDate})`,
          edited: sql<number>`coalesce(sum(${journalEntries.updatedAt} <> ${journalEntries.createdAt}), 0)`,
          closed: sql<number>`coalesce(sum(${fiscalYears.status} = 'closed'), 0)`,
        })
        .from(journalEntries)
        .innerJoin(fiscalYears, eq(journalEntries.fiscalYearId, fiscalYears.id))
        .where(ofBatch(id))
        .all()
      return {
        id,
        fileName: fileName ?? '',
        importedAt: importedAt ?? '',
        ...rest,
        closed: rest.closed > 0,
      }
    })
}

/**
 * 取り込みを取り消す。仕訳は、変更の記録に残して消す。証憑を付けた仕訳は、証憑ごと残す。
 * この取り込みのために作って、ほかで使っていない年度・科目・取引先なども消す。
 */
export function undoJournalImport(db: DataDb, id: number): { removed: number; kept: number } {
  const batch = db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.id, id), eq(importBatches.sourceType, JOURNAL_CSV)))
    .get()
  if (!batch) throw new Error('この取り込みは、もう取り消してあります')
  const rows = db
    .select({
      id: journalEntries.id,
      status: fiscalYears.status,
      startDate: fiscalYears.startDate,
      evidence: sql<number>`exists (select 1 from ${attachments} where ${attachments.targetType} = 'journal_entry' and ${attachments.targetId} = ${journalEntries.id})`,
    })
    .from(journalEntries)
    .innerJoin(fiscalYears, eq(journalEntries.fiscalYearId, fiscalYears.id))
    .where(ofBatch(id))
    .orderBy(asc(journalEntries.id))
    .all()
  const closed = rows.find((r) => r.status !== 'open')
  if (closed) throw new Error(closedYearMessage(closed.startDate))
  const ids = rows.filter((r) => !r.evidence).map((r) => r.id)
  const kept = rows.length - ids.length
  db.transaction((tx) => {
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500)
      tx.update(fixedAssets)
        .set({ purchaseEntryId: null })
        .where(inArray(fixedAssets.purchaseEntryId, part))
        .run()
      removeEntries(tx, part, '仕訳帳の取り込みを取り消したため')
    }
    learnFromJournals(db)
    if (kept === 0) tx.delete(importBatches).where(eq(importBatches.id, id)).run()
    if (batch.made) removeUnused(db, batch.made)
    if (batch.made?.directMethod) setRecordMethod(db, 'indirect')
  })
  return { removed: ids.length, kept }
}

/** 取り込みのために作った行のうち、ほかから使われていないものを消す。使われていれば、参照の制約で消えずに残る。 */
function removeUnused(db: DataDb, made: ImportMade): void {
  const attempt = (work: () => void) => {
    try {
      db.transaction(work)
    } catch (e) {
      if (!/FOREIGN KEY/.test((e as Error).message)) throw e
    }
  }
  // 年度は、帳簿の端にあるものだけ消せる（途中が抜けないようにする）。前の年度から写した開始残高と家事按分の割合は、年度と一緒に消す。
  // 人が入れた開始残高のある年度は残す（取り込み直すときに、また打たなくて済むように）。写した開始残高が補助科目を使っているので、年度から先に消す。
  const removable = (id: number) => {
    const all = db
      .select({ id: fiscalYears.id })
      .from(fiscalYears)
      .orderBy(asc(fiscalYears.startDate))
      .all()
    return all.at(-1)?.id === id
      ? all.length > 1 || !hasFirstOpening(db)
      : all[0]?.id === id && !hasFirstOpening(db)
  }
  for (const id of [...made.years].reverse()) {
    if (!removable(id)) continue
    attempt(() => {
      const settings = db
        .select({ id: prorationSettings.id })
        .from(prorationSettings)
        .where(eq(prorationSettings.fiscalYearId, id))
        .all()
        .map((s) => s.id)
      if (settings.length > 0)
        db.delete(prorationPayees).where(inArray(prorationPayees.settingId, settings)).run()
      db.delete(prorationSettings).where(eq(prorationSettings.fiscalYearId, id)).run()
      db.delete(openingBalances).where(eq(openingBalances.fiscalYearId, id)).run()
      db.delete(fiscalYears).where(eq(fiscalYears.id, id)).run()
    })
  }
  for (const id of made.subAccounts)
    attempt(() => void db.delete(subAccounts).where(eq(subAccounts.id, id)).run())
  for (const id of made.accounts)
    attempt(() => void db.delete(accounts).where(eq(accounts.id, id)).run())
  for (const id of made.items)
    attempt(() => void db.delete(statementItems).where(eq(statementItems.id, id)).run())
  for (const id of made.partners)
    attempt(() => void db.delete(counterparties).where(eq(counterparties.id, id)).run())
  for (const id of made.departments)
    attempt(() => void db.delete(departments).where(eq(departments.id, id)).run())
}
