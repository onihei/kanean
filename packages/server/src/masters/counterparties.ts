import { partnerKey, phoneNumber, type Counterparty, type CounterpartyInput } from '@kanean/shared'
import {
  definedEntries,
  getByIdOrThrow,
  setActiveById,
  trimToNull as t,
} from '../db/crudHelpers.js'
import { asc, eq } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { counterparties } from '../db/data/schema.js'
import { foldName } from '../journal/bankText.js'
import { normalizeInvoiceRegNo, normalizePostalCode } from './normalize.js'

/**
 * 取引先マスタ CRUD（data-model §2.5 / roadmap Phase1）。
 * journal_lines.counterparty_id・documents.counterparty_id・sub_accounts.counterparty_id の参照元。
 * 削除は論理削除（is_active=false。D-8 帳簿訂正履歴要件）。参照されていても安全に無効化できる。
 */

export type CounterpartyRow = typeof counterparties.$inferSelect

/** 支払条件の月（0=当月・1=翌月…）と日（31=月末）。どちらも整数の文字列で持つ。 */
function paymentTerm(
  value: string | null | undefined,
  label: string,
  min: number,
  max: number,
): string | null {
  const v = t(value)
  if (v !== null && !(/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max))
    throw new Error(`支払条件の${label}が正しくありません`)
  return v
}

/** 入力を検証し、永続化する列値（id/is_active/timestamps を除く）へ整形。 */
function buildFields(input: CounterpartyInput) {
  const name = (input.name ?? '').trim()
  if (!name) throw new Error('取引先名は必須です')

  return {
    name,
    nameKana: t(input.nameKana),
    honorific: t(input.honorific),
    customerCode: t(input.customerCode),
    invoiceRegNo: normalizeInvoiceRegNo(input.invoiceRegNo),
    peppolId: t(input.peppolId),
    paymentTermMonth: paymentTerm(input.paymentTermMonth, '月', 0, 12),
    paymentTermDay: paymentTerm(input.paymentTermDay, '日', 1, 31),
    holidayAdjustment: t(input.holidayAdjustment),
    zip: normalizePostalCode(input.zip),
    prefecture: t(input.prefecture),
    address1: t(input.address1),
    address2: t(input.address2),
    // 海外の番号など、分け方の決まらないものは書いたままにする。
    phone: phoneNumber(input.phone ?? '') ?? t(input.phone),
    email: t(input.email),
    ccEmail: t(input.ccEmail),
    contactName: t(input.contactName),
    contactTitle: t(input.contactTitle),
    memo: t(input.memo),
  }
}

const japanese = new Intl.Collator('ja')

/** 取引先一覧（五十音順。フリガナが無ければ、株式会社などを除いた名前で並べる）。既定は有効のみ。 */
export function listCounterparties(db: DataDb, includeInactive = false): Counterparty[] {
  const base = db.select().from(counterparties)
  return (includeInactive ? base : base.where(eq(counterparties.isActive, true)))
    .orderBy(asc(counterparties.id))
    .all()
    .map((row) => ({ row, key: foldName(row.nameKana ?? row.name) }))
    .sort((a, b) => japanese.compare(a.key, b.key))
    .map(({ row }) => row)
}

export function getCounterparty(db: DataDb, id: number): CounterpartyRow {
  return getByIdOrThrow(db, counterparties, id, '取引先')
}

/** 所在地（都道府県＋住所1、建物名は空けて続ける）。登録が無ければ null。 */
export function counterpartyAddress(
  c: Pick<CounterpartyRow, 'prefecture' | 'address1' | 'address2'> | undefined,
): string | null {
  return (
    [[c?.prefecture, c?.address1].filter(Boolean).join(''), c?.address2]
      .filter(Boolean)
      .join(' ') || null
  )
}

/** 同じ名前の取引先を2つ作ると、売掛金の残高も入金の突き合わせも分かれてしまうので、断る。 */
function requireNewName(db: DataDb, name: string): void {
  const key = partnerKey(name)
  const same = db
    .select({ name: counterparties.name, isActive: counterparties.isActive })
    .from(counterparties)
    .all()
    .filter((c) => partnerKey(c.name) === key)
  const active = same.find((c) => c.isActive)
  if (active)
    throw new Error(
      `取引先「${active.name}」は、もうあります。別の相手なら、支店名などを足して見分けられる名前にしてください`,
    )
  if (same.length > 0)
    throw new Error(
      `使わないことにした取引先に「${same[0].name}」があります。設定の「取引先」で、また使うように戻せます`,
    )
}

export function createCounterparty(db: DataDb, input: CounterpartyInput): number {
  const fields = buildFields(input)
  requireNewName(db, fields.name)
  const now = new Date().toISOString()
  return db
    .insert(counterparties)
    .values({ ...fields, isActive: true, createdAt: now, updatedAt: now })
    .returning()
    .all()[0].id
}

export function updateCounterparty(db: DataDb, id: number, input: CounterpartyInput): void {
  const existing = getCounterparty(db, id)
  // 入力で undefined のキーは現状維持（部分更新でのフィールド消失を防ぐ）。
  // existing は同名カラムを全て持つので、buildFields が拾う入力キーを上書きできる。
  const fields = buildFields({ ...existing, ...definedEntries(input) } as CounterpartyInput)
  if (partnerKey(fields.name) !== partnerKey(existing.name)) requireNewName(db, fields.name)
  db.update(counterparties)
    .set({ ...fields, updatedAt: new Date().toISOString() })
    .where(eq(counterparties.id, id))
    .run()
}

export function setCounterpartyActive(db: DataDb, id: number, isActive: boolean): void {
  setActiveById(db, counterparties, id, isActive, '取引先', { touchUpdatedAt: true })
}
