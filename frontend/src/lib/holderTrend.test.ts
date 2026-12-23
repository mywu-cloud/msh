import { test } from 'node:test'
import assert from 'node:assert/strict'
import { holderTrend } from './holderTrend'

const W = ['1106', '1113', '1120', '1127', '1204', '1211', '1218']
const rows = (v: (number | null)[]) => W.map((date, i) => ({ date, big: v[i] }))

test('單週與近 6 週累計（1477 於 20261218 的實際比率）', () => {
  // 週增減 0.49 1.58 1.35 3.05 0.71 1.21
  assert.deepEqual(holderTrend(rows([60.93, 61.42, 63, 64.35, 67.4, 68.11, 69.32]), W, 'big'), { week: 1.21, recent: 8.39 })
})

test('無資料的週不計入，也不把跨週差距當成單週', () => {
  assert.deepEqual(holderTrend(rows([10, 11, 12, 13, 14, null, 20]), W, 'big'), { week: null, recent: 4 })
  assert.deepEqual(holderTrend(rows([10, 11, 12, 13, 14, 15, 16]).filter(r => r.date !== '1211'), W, 'big'), { week: null, recent: 4 })
})

test('完全沒有資料為 null，不是 0', () => {
  assert.deepEqual(holderTrend([], W, 'big'), { week: null, recent: null })
})
