import { test } from 'node:test'
import assert from 'node:assert/strict'
import { heatClass, heatmapRows, heatText } from './heatmap'

const WEEKS = Array.from({ length: 12 }, (_, i) => `w${String(i + 1).padStart(2, '0')}`)
// 數值取自 20261218 的實際資料
const row = (code: string, w: (number | null)[]) => ({
  code,
  week_changes: Object.fromEntries(WEEKS.map((d, i) => [d, w[i]])),
  total_change: Math.round(w.reduce<number>((s, v) => s + (v ?? 0), 0) * 100) / 100,
  latest_change: w[11], latest_ratio: 60,
})
const jump = row('8114', [0.1, 15.3, -0.1, 0, 0.4, -0.8, -0.28, -0.23, -0.04, 0.15, 0.12, 0.63])
const steady = row('1477', [-0.2, 0.7, 0.5, 0.8, -0.7, 0.6, 0.49, 1.58, 1.35, 3.05, 0.71, 1.21])
const exit = row('4916', [0.4, 0.7, -0.1, 1.8, 3.6, -1.2, 5.8, 3.2, -3.1, 5.5, 0.3, -6.7])
const codes = (sort: 'recent' | 'total' | 'score') => heatmapRows([jump, steady, exit], WEEKS, sort).map(r => r.code)

test('預設依近 3 週累計：舊的單次跳升與近期賣出不再排前面', () => {
  assert.deepEqual(codes('recent'), ['1477', '8114', '4916'])
  assert.deepEqual(heatmapRows([jump, steady, exit], WEEKS, 'recent').map(r => r.recent), [4.97, 0.9, -0.9])
})

test('可切換為 12 週累計或評分', () => {
  assert.deepEqual(codes('total'), ['8114', '4916', '1477'])
  assert.equal(codes('score')[0], '1477')
})

test('無資料的週不計入近 3 週累計', () => {
  const r = row('1', [0, 0, 0, 0, 0, 0, 0, 0, 5, null, 0.5, 0.5])
  assert.equal(heatmapRows([r], WEEKS, 'recent')[0].recent, 1)
})

test('最多 30 檔', () => {
  assert.equal(heatmapRows(Array.from({ length: 50 }, (_, i) => row(String(i), Array(12).fill(0.1))), WEEKS, 'recent').length, 30)
})

test('色階與文字：持平、無資料分開，不出現 -0.0', () => {
  assert.deepEqual([null, 0, 0.04, -0.04, 0.05, -0.5, 1, -1.99, 2, -3.1].map(heatClass),
    ['heat-none', 'heat-flat', 'heat-flat', 'heat-flat', 'heat-up-1', 'heat-down-2', 'heat-up-3', 'heat-down-3', 'heat-up-4', 'heat-down-4'])
  assert.deepEqual([null, 0, -0.04, 0.05, -0.05, 15.3].map(heatText), ['—', '·', '·', '+0.1', '-0.1', '+15.3'])
})
