import { describe, expect, it } from 'vitest'
import { addDays, parseDateInput, parseMonthInput, slashDate, toIso, weekday } from '../date.js'

describe('日付の入力', () => {
  const parse = (text: string) => parseDateInput(text, '2026-12-20')

  it('省いた年と月は、基準の日付から補う', () => {
    expect(parse('5')).toBe('2026-12-05')
    expect(parse('25')).toBe('2026-12-25')
    expect(parse('704')).toBe('2026-07-04')
    expect(parse('1225')).toBe('2026-12-25')
    expect(parse('7/4')).toBe('2026-07-04')
    expect(parse('7月4日')).toBe('2026-07-04')
  })

  it('年まで打てばそのまま', () => {
    expect(parse('20250704')).toBe('2025-07-04')
    expect(parse('250704')).toBe('2025-07-04')
    expect(parse('2025/7/4')).toBe('2025-07-04')
    expect(parse('25-7-4')).toBe('2025-07-04')
    expect(parse('２０２５年７月４日')).toBe('2025-07-04')
  })

  it('和暦でも打てる（車検証や保証書のとおりに）', () => {
    expect(parse('R8/2/14')).toBe('2026-02-14')
    expect(parse('令和8年2月14日')).toBe('2026-02-14')
    expect(parse('h30.12.1')).toBe('2018-12-01')
    expect(parse('平成元年4月1日')).toBe('1989-04-01')
    expect(parse('Ｓ６３－１－７')).toBe('1988-01-07')
    expect(parse('R8/2/30')).toBeNull()
  })

  it('年月', () => {
    for (const t of ['2020/4', '2020-04', '202004', '20/4', 'R2/4', '令和2年4月', '２０２０年４月'])
      expect(parseMonthInput(t), t).toBe('2020-04')
    for (const t of ['4', '2020', '2020/13', '2020/4/1', '四月', ''])
      expect(parseMonthInput(t), t).toBeNull()
  })

  it('無い日付と読めない文字は受け付けない', () => {
    for (const t of ['31/12', '2/30', '0', '12345', 'きのう', '1/2/3/4', ''])
      expect(parse(t), t).toBeNull()
    expect(toIso(2028, 2, 29)).toBe('2028-02-29')
    expect(toIso(2027, 2, 29)).toBeNull()
  })

  it('日の足し引きは月と年をまたぐ', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(slashDate('2026-03-01')).toBe('2026/03/01')
    expect(weekday('2026-12-25')).toBe('金')
  })
})
