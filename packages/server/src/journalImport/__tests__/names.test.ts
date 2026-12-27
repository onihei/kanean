import { describe, expect, it } from 'vitest'
import { ACCOUNTS_CHART_CSV } from '../../db/data/seed/accountsChart.js'
import { foldAccount, shapeOf, taxCodeOf, usualName } from '../names.js'

describe('taxCodeOf', () => {
  it.each([
    ['課税売上 10%', 'SALE_10'],
    ['課売 10% 五種', 'SALE_10_C5'],
    ['課税売上 (軽)8% 二種', 'SALE_8_C2'],
    ['課税売上込五10%', 'SALE_10_C5'],
    ['課税売上込一軽減8%', 'SALE_8_C1'],
    ['課税売上込10%', 'SALE_10'],
    ['簡売五10%', 'SALE_10_C5'],
    ['簡売不10%', 'SALE_10'],
    ['簡返四10%', 'SALE_10_C4_RET'],
    ['課税売上10%五種', 'SALE_10_C5'],
    ['課税売上-返還等 10% 五種', 'SALE_10_C5_RET'],
    ['課税売返込10%', 'SALE_10_RET'],
    ['課税売返込五軽減8%', 'SALE_8_C5_RET'],
    ['課売-貸倒 10%', 'SALE_10_BAD'],
    ['課税売倒込10%', 'SALE_10_BAD'],
    ['輸出売上 0%', 'SALE_0'],
    ['輸売-返還 0%', 'SALE_0_RET'],
    ['輸出売返', 'SALE_0_RET'],
    ['非課税売上', 'NONTAX_SALE'],
    ['非売', 'NONTAX_SALE'],
    ['非課売上', 'NONTAX_SALE'],
    ['有価譲渡', 'NONTAX_SALE'],
    ['課税仕入 10%', 'PUR_10'],
    ['課仕 (軽)8%', 'PUR_8'],
    ['課対仕入込10%', 'PUR_10'],
    ['課対仕入内軽減8%区分80%', 'PUR_8'],
    ['課対仕入（控80）10%', 'PUR_10'],
    ['共-課仕 10%', 'PUR_10'],
    ['共対仕入込軽減8%', 'PUR_8'],
    ['非課税対応仕入 10%', 'PUR_10'],
    ['非-課仕 10%', 'PUR_10'],
    ['非対仕入込10%', 'PUR_10'],
    ['課対仕返込10%', 'PUR_10_RET'],
    ['課仕-返還 (軽)8%', 'PUR_8_RET'],
    ['非課税仕入', 'NONTAX_PUR'],
    ['非課仕入', 'NONTAX_PUR'],
    ['非仕', 'NONTAX_PUR'],
    ['対象外', 'OUT'],
    ['不課税', 'OUT'],
    ['対象外売上', 'OUT'],
    ['対象外仕入', 'OUT_PUR'],
    ['対外仕入', 'OUT_PUR'],
    ['対象外仕', 'OUT_PUR'],
    ['課税仕入 1%', 'PUR_1'],
  ])('%s → %s', (name, code) => expect(taxCodeOf(name)).toBe(code))

  it.each([
    '',
    '不明',
    '課税売上 5%',
    '課税売上-貸倒回収 10%',
    '輸入仕入-本体 10%',
    '課対輸本7.8%',
    '地消貨割2.2%',
    '特定課税仕入 10%',
  ])('「%s」は読み替えない', (name) => expect(taxCodeOf(name)).toBeUndefined())
})

describe('usualName', () => {
  const own = new Set(
    ACCOUNTS_CHART_CSV.split('\n')
      .slice(1)
      .map((l) => l.split(',')[3]),
  )

  it.each([
    ['外注費', '外注工賃'],
    ['支払利息', '利子割引料'],
    ['車輌費', '車両費'],
    ['建物付属設備', '附属設備'],
    ['工具・器具及び備品', '工具器具備品'],
    ['未払消費税等', '未払消費税'],
    ['売上', '売上高'],
    ['ソフトウエア', undefined],
  ])('%s → %s', (name, expected) => expect(usualName(name)).toBe(expected))

  it('小さい字や「等」の違いは、同じ名前とみなす', () => {
    expect(foldAccount('ソフトウエア')).toBe(foldAccount('ソフトウェア'))
    expect(foldAccount('家事消費')).toBe(foldAccount('家事消費等'))
    expect(foldAccount('車輌運搬具')).toBe(foldAccount('車両運搬具'))
  })

  it('読み替えた先は、どれも標準の科目にある', () => {
    for (const name of [
      '外注費',
      '支払利息',
      '貸倒損失',
      '仕入値引高',
      '売上返品',
      '敷金・保証金',
      '預り保証金',
      '青色専従者給与',
      '不明',
    ]) {
      expect(own, name).toContain(usualName(name))
    }
  })
})

describe('shapeOf', () => {
  it.each([
    ['三井住友銀行（事業用）', { sub: '普通預金' }],
    ['青葉信用金庫', { sub: '普通預金' }],
    ['ゆうちょ', { sub: '普通預金' }],
    ['楽天カード', { sub: '未払金' }],
    ['モバイルSuica', { sub: 'その他の預金' }],
    ['コンサルティング収入', { item: '売上高' }],
    ['諸会費', { item: 'expense' }],
    ['税理士報酬', { item: 'expense' }],
    ['ソフトウェア仮勘定', null],
  ])('%s', (name, expected) => expect(shapeOf(name)).toEqual(expected))
})
