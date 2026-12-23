import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aggregate, buildPoints, calcKD, calcMA, calcMACD, formatLots, parseCode, toBars } from './kline'
import type { Bar } from './kline'

const bar = (date: string, o: number, h: number, l: number, c: number, v = 1000): Bar => ({ date, open: o, high: h, low: l, close: c, volume: v })
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`)

test('週 K、月 K：跨年同一週合併，不改動原始日 K', () => {
  const days = [bar('20261230', 10, 12, 9, 11), bar('20261231', 11, 15, 10, 14), bar('20270104', 14, 16, 13, 15)]
  assert.deepEqual(aggregate(days, 'W'), [bar('20261231', 10, 15, 9, 14, 2000), bar('20270104', 14, 16, 13, 15)])
  assert.deepEqual(aggregate(days, 'M').map(b => b.date), ['20261231', '20270104'])
  assert.deepEqual(aggregate([bar('20261231', 1, 2, 1, 2), bar('20270101', 2, 3, 2, 3)], 'W').length, 1)
  assert.equal(days[0].close, 11)
})

test('均線：根數不足為 null', () => {
  const bars = [1, 2, 3, 4].map((c, i) => bar(`2026120${i + 1}`, c, c, c, c))
  assert.deepEqual(calcMA(bars, 3), [null, null, 2, 3])
})

test('KD：手算值；價格不動時維持 50', () => {
  const [a, b] = calcKD([bar('20261221', 10, 12, 8, 12), bar('20261222', 12, 12, 8, 8)])
  near(a.k, 200 / 3); near(a.d, (100 + 200 / 3) / 3)
  near(b.k, 400 / 9)
  assert.deepEqual(calcKD([bar('20261221', 5, 5, 5, 5)]), [{ k: 50, d: 50 }])
})

test('MACD：柱狀圖為 DIF − MACD，不乘 2', () => {
  const m = calcMACD([bar('20261221', 100, 100, 100, 100), bar('20261222', 110, 110, 110, 110)])
  const dif = 10 * (2 / 13) - 10 * (2 / 27)
  near(m[1].dif, dif); near(m[1].macd, dif * 0.2); near(m[1].hist, dif * 0.8)
})

test('漲跌、代號與張數格式', () => {
  const p = buildPoints(toBars([['20261221', 100, 100, 100, 100, 1], ['20261222', 100, 110, 100, 110, 1]]), 'D')
  assert.equal(p[0].change, null)
  assert.deepEqual([p[1].change, p[1].changePct], [10, 10])
  assert.equal(parseCode(' 00980a '), '00980A')
  assert.equal(parseCode('../x'), null)
  assert.equal(parseCode(null), null)
  assert.equal(formatLots(72804411), '72,804')
  assert.equal(formatLots(1500), '1.5')
})
