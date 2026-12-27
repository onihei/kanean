import {
  isDate,
  phoneNumber,
  type BusinessCategory,
  type BusinessSettingsView,
  type BusinessSettingsPatch,
  type RecordMethod,
} from '@kanean/shared'
export type { BusinessSettingsView, BusinessSettingsPatch }
import { eq } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { businessSettings } from '../db/data/schema.js'
import { normalizeInvoiceRegNo, normalizePhone, normalizePostalCode } from './normalize.js'

/**
 * 事業者設定（business_settings 単一行）の取得・更新。
 * 屋号・住所・経理方式など、年によらない設定。年分ごとに決まる申告のしかた（青色か白色か・消費税の
 * 計算方法）は年度が持つ（taxreturn/profile）。
 */

/** 1行も無いとき（初期状態）に返す既定値（schema の default と一致）。 */
const DEFAULTS: BusinessSettingsView = {
  configured: false,
  businessName: null,
  ownerName: null,
  ownerNameKana: null,
  phone: null,
  postalCode: null,
  address: null,
  email: null,
  taxOffice: null,
  invoiceRegNo: null,
  bankAccount: null,
  entityType: 'individual',
  filingForm: null,
  industry: null,
  prefecture: null,
  openedOn: null,
  ebookStorage: false,
  evidenceCapture: false,
  accountingMethod: 'tax_included',
  roundingSales: 'floor',
  roundingPurchase: 'floor',
  depreciationRecordMethod: 'indirect',
}

/** どれかを入れてあれば、事業の情報を入力したとみなす項目。 */
const FILLED_IN = [
  'businessName',
  'ownerName',
  'ownerNameKana',
  'phone',
  'postalCode',
  'address',
  'email',
  'taxOffice',
  'invoiceRegNo',
  'bankAccount',
  'industry',
  'prefecture',
  'openedOn',
] as const

export function getBusinessSettings(db: DataDb): BusinessSettingsView {
  const row = db.select().from(businessSettings).all()[0]
  if (!row) return { ...DEFAULTS }
  return {
    configured: FILLED_IN.some((key) => row[key] !== null),
    businessName: row.businessName ?? null,
    ownerName: row.ownerName ?? null,
    ownerNameKana: row.ownerNameKana ?? null,
    // ハイフンを入れるように求める前に保存した番号も、区切って出す（申告書では3つの欄に分けて書く）。
    phone: row.phone && (phoneNumber(row.phone) ?? row.phone),
    postalCode: row.postalCode ?? null,
    address: row.address ?? null,
    email: row.email ?? null,
    taxOffice: row.taxOffice ?? null,
    invoiceRegNo: row.invoiceRegNo ?? null,
    bankAccount: row.bankAccount ?? null,
    entityType: row.entityType,
    filingForm: row.filingForm ?? null,
    industry: row.industry ?? null,
    prefecture: row.prefecture ?? null,
    openedOn: row.openedOn ?? null,
    ebookStorage: row.ebookStorage,
    evidenceCapture: row.evidenceCapture,
    accountingMethod: row.accountingMethod,
    roundingSales: row.roundingSales,
    roundingPurchase: row.roundingPurchase,
    depreciationRecordMethod: row.depreciationRecordMethod,
  }
}

/** その年度のうち、事業をしていた期間。開業した年は、開業の日から。 */
export function businessPeriod(
  db: DataDb,
  { startDate, endDate }: { startDate: string; endDate: string },
): { from: string; to: string } {
  const { openedOn } = getBusinessSettings(db)
  return {
    from: openedOn !== null && openedOn > startDate && openedOn <= endDate ? openedOn : startDate,
    to: endDate,
  }
}

/** 「第N種」（税区分マスタと同じ表記）→ 事業区分の番号。 */
export function businessCategoryOf(label: string | null): BusinessCategory | null {
  const m = /^第([1-6])種$/.exec(label ?? '')
  return m ? (Number(m[1]) as BusinessCategory) : null
}

/** 自由記入の文字項目（前後の空白を落とし、空なら未設定にする）。 */
const TEXT_FIELDS = [
  'businessName',
  'ownerName',
  'ownerNameKana',
  'address',
  'email',
  'filingForm',
  'industry',
  'prefecture',
  'bankAccount',
] as const satisfies readonly (keyof BusinessSettingsPatch)[]

const blankToNull = (v: string | null): string | null => v?.trim() || null

function openingDay(value: string | null): string | null {
  const day = blankToNull(value)
  if (day !== null && !isDate(day)) throw new Error('開業日は、実在する日付で入れてください')
  return day
}

const ACCOUNTING_METHODS = new Set(['tax_included', 'tax_excluded'])

/** 減価償却の仕訳の貸方を、減価償却累計額（間接法）にするか、資産の科目（直接法）にするか。 */
export function setRecordMethod(db: DataDb, depreciationRecordMethod: RecordMethod): void {
  const now = new Date().toISOString()
  const existing = db.select({ id: businessSettings.id }).from(businessSettings).get()
  if (existing)
    db.update(businessSettings)
      .set({ depreciationRecordMethod, updatedAt: now })
      .where(eq(businessSettings.id, existing.id))
      .run()
  else
    db.insert(businessSettings)
      .values({ depreciationRecordMethod, createdAt: now, updatedAt: now })
      .run()
}

/** 単一行を upsert（送られたフィールドのみ反映）。区分系は許容値を検証。 */
export function updateBusinessSettings(db: DataDb, patch: BusinessSettingsPatch): void {
  if (patch.accountingMethod !== undefined && !ACCOUNTING_METHODS.has(patch.accountingMethod))
    throw new Error('accountingMethod が不正（tax_included/tax_excluded）')

  const now = new Date().toISOString()
  // updatedAt は必須（notNull）。Partial だと挿入時に undefined 許容となり型が合わないため必須で固定する。
  const set: Partial<typeof businessSettings.$inferInsert> & { updatedAt: string } = {
    updatedAt: now,
  }
  for (const k of TEXT_FIELDS) {
    const v = patch[k]
    if (v !== undefined) set[k] = blankToNull(v)
  }
  if (patch.postalCode !== undefined) set.postalCode = normalizePostalCode(patch.postalCode)
  if (patch.phone !== undefined) set.phone = normalizePhone(patch.phone)
  if (patch.taxOffice !== undefined)
    set.taxOffice = blankToNull(patch.taxOffice)?.replace(/税務署$/, '') || null
  if (patch.invoiceRegNo !== undefined) set.invoiceRegNo = normalizeInvoiceRegNo(patch.invoiceRegNo)
  if (patch.openedOn !== undefined) set.openedOn = openingDay(patch.openedOn)
  if (patch.ebookStorage !== undefined) set.ebookStorage = patch.ebookStorage
  if (patch.evidenceCapture !== undefined) set.evidenceCapture = patch.evidenceCapture
  if (patch.accountingMethod !== undefined) set.accountingMethod = patch.accountingMethod

  const existing = db.select({ id: businessSettings.id }).from(businessSettings).all()[0]
  if (existing) {
    db.update(businessSettings).set(set).where(eq(businessSettings.id, existing.id)).run()
  } else {
    db.insert(businessSettings)
      .values({ ...set, createdAt: now })
      .run()
  }
}
