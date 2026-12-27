import { describe, expect, it } from 'vitest'
import { partnerKey, phoneNumber, postalCode, registrationNumber } from '../contact.js'

describe('連絡先の書き方をそろえる', () => {
  it('電話番号を、番号の頭から分かる区切りで3つに分ける', () => {
    expect(phoneNumber('0312345678')).toBe('03-1234-5678')
    expect(phoneNumber('０９０１２３４５６７８')).toBe('090-1234-5678')
    expect(phoneNumber('05012345678')).toBe('050-1234-5678')
    expect(phoneNumber('0120123456')).toBe('0120-123-456')
    expect(phoneNumber('08001234567')).toBe('0800-123-4567')
  })

  it('書いてある区切りは、そのまま使う', () => {
    expect(phoneNumber('0422-12-3456')).toBe('0422-12-3456')
    expect(phoneNumber('03(1234)5678')).toBe('03-1234-5678')
    expect(phoneNumber('0422ー12ー3456')).toBe('0422-12-3456')
    expect(phoneNumber('0422-123456')).toBe('0422-12-3456')
  })

  it('市外局番の長さが分からない番号と、桁の足りない番号は分けない', () => {
    expect(phoneNumber('0422123456')).toBeNull()
    expect(phoneNumber('03-1234')).toBeNull()
    expect(phoneNumber('+1 212 555 0100')).toBeNull()
  })

  it('登録番号と郵便番号', () => {
    expect(registrationNumber('ｔ1234567890123')).toBe('T1234567890123')
    expect(registrationNumber('1234-5678-90123')).toBe('T1234567890123')
    expect(registrationNumber('T123')).toBeNull()
    expect(postalCode('１００ー０００１')).toBe('100-0001')
    expect(postalCode('100-00')).toBeNull()
  })
})

describe('partnerKey（取引先の名前が同じか）', () => {
  it('㈱ と 株式会社、全角と半角、空白の違いは同じ名前とみる', () => {
    const key = partnerKey('株式会社ミナト製作所')
    expect(
      ['㈱ミナト製作所', '(株)ミナト製作所', '（株） ミナト製作所', '株式会社　ミナト製作所'].map(
        partnerKey,
      ),
    ).toEqual([key, key, key, key])
    expect(partnerKey('ABC Works')).toBe(partnerKey('ＡＢＣ　ｗｏｒｋｓ'))
  })
  it('法人格や、前後の付け方が違えば、別の相手', () => {
    expect(partnerKey('有限会社ミナト')).not.toBe(partnerKey('株式会社ミナト'))
    expect(partnerKey('ミナト株式会社')).not.toBe(partnerKey('株式会社ミナト'))
  })
})
