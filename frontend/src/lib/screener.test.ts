import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSnapshot, filterPool, scorePool, shouldInclude, topRows } from './screener'
import type { ScreenerRow } from './screener'
import { SCORE_VERSION } from './scoring'

const W = ['20261113', '20261120', '20261127', '20261204', '20261211', '20261218']
const row = (code: string, change: number, over: Partial<ScreenerRow> = {}): ScreenerRow => ({
  stock_code: code, stock_name: '測試', industry: '半導體業', latest_ratio: 60, latest_change: change, total_change: change * 6,
  week_changes: Object.fromEntries(W.map(w => [w, change])), ...over,
})
const all = { industry: '', minRatio: 0, maxRatio: 100 }

test('排除 ETF、創新板、特別股、疑似減資、無產業別', () => {
  assert.equal(shouldInclude(row('2330', 1)), true)
  for (const r of [row('0050', 1, { industry: 'ETF' }), row('6999', 1, { stock_name: '某某-創' }), row('2881A', 1),
    row('1111', 1, { capital_reduction_suspected: true }), row('2222', 1, { industry: ' ' })]) assert.equal(shouldInclude(r), false, r.stock_code)
})

test('產業與持有% 篩選', () => {
  const rows = [row('1', 1), row('2', 1, { industry: '航運業' }), row('3', 1, { latest_ratio: null }), row('4', 1, { latest_ratio: 90 })]
  assert.deepEqual(filterPool(rows, { industry: '半導體業', minRatio: 0, maxRatio: 80 }).map(r => r.stock_code), ['1'])
})

test('依分數取前 20 檔，技術加分會影響名次', () => {
  const rows = Array.from({ length: 30 }, (_, i) => row(String(1000 + i), 0.1 + i * 0.01))
  const scored = scorePool(filterPool([...rows, row('9999', -1)], all), W)
  assert.equal(scored.length, 30)
  const plain = topRows(scored, () => ({ bonus: 0, extra: {} }))
  assert.deepEqual([plain.length, plain[0].stock_code], [20, '1029'])
  assert.equal(topRows(scored, r => ({ bonus: r.stock_code === '1000' ? 30 : 0, extra: {} }))[0].stock_code, '1000')
})

test('快照：累計取 6 週、股價優先用最新收盤價', () => {
  const top = topRows(scorePool([row('2330', 0.5, { price: { close: 1, change_pct: 1 } }), row('2317', 0.4, { price: { close: 2, change_pct: 2 } })], W), () => ({ bonus: 0, extra: {} }))
  const s = buildSnapshot(top, '20261218', 'twse', { '2330': { close: 1500, change_pct: 0.5 } })
  assert.deepEqual([s.snapshot_date, s.market, s.score_version], ['20261218', 'twse', SCORE_VERSION])
  assert.deepEqual(s.stocks.map(x => [x.stock_code, Math.round(x.total_change * 10) / 10, x.close_price]), [['2330', 3, 1500], ['2317', 2.4, 2]])
})
