import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countStreak, getSignals, isCandidate, recentTotal, scoreBreakdown, scoreStock } from './scoring'

const WEEKS = Array.from({ length: 12 }, (_, i) => `w${String(i + 1).padStart(2, '0')}`)

// changes 由舊到新；未滿 12 週的前面補 -0.1，讓連增在該處中斷
function makeRow(changes: (number | null)[], over: { total_change?: number; latest_ratio?: number | null } = {}) {
  const all = [...Array(12 - changes.length).fill(-0.1), ...changes] as (number | null)[]
  return {
    week_changes: Object.fromEntries(WEEKS.map((w, i) => [w, all[i]])),
    total_change: over.total_change ?? 0,
    latest_change: all[11],
    latest_ratio: over.latest_ratio ?? 0,
  }
}

test('6 週累計：× 4，全為增持且分散時不打折', () => {
  const b = scoreBreakdown(makeRow(Array(12).fill(0.5)), WEEKS)
  assert.deepEqual(b, { accumulation: 12, upWeeks: 30, latest: 2.5 }) // 3.0×4
  assert.equal(scoreStock(makeRow(Array(12).fill(0.5)), WEEKS), 44.5)
})

test('6 週以前的變動不影響分數，但 12 週累計不變', () => {
  const recent = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1]
  const row = makeRow([5, 5, 5, ...recent], { total_change: 15.6 })
  assert.equal(recentTotal(row, WEEKS), 0.6)
  assert.equal(scoreStock(row, WEEKS), scoreStock(makeRow(recent), WEEKS))
})

test('淨增比：來回進出被打折', () => {
  // 淨 +1、總變動 7：1×4×(1/7) = 0.571
  const b = scoreBreakdown(makeRow([0, 2, -3, 2, 0, 0]), WEEKS)
  assert.ok(Math.abs(b.accumulation - 4 / 7) < 1e-9)
})

test('單週占比超過 70% 累計分減半，剛好 70% 不減', () => {
  assert.equal(scoreBreakdown(makeRow([0, 0, 0, 0, 0, 7.8]), WEEKS).accumulation, 7.8 * 4 / 2)
  assert.ok(Math.abs(scoreBreakdown(makeRow([0, 0, 0, 0.3, 0.7, 0]), WEEKS).accumulation - 4) < 1e-9)
})

test('增持週數：>= 0.05 才計，不要求連續', () => {
  assert.equal(scoreBreakdown(makeRow([0.05, 0.04, -0.2, 0.5, 0, 0.5]), WEEKS).upWeeks, 15)
})

test('null 的週：不計入累計與增持週數，且中斷連增', () => {
  const row = makeRow([0.5, 0.5, 0.5, null, 0.5, 0.5])
  assert.equal(recentTotal(row, WEEKS), 2.5)
  assert.equal(scoreBreakdown(row, WEEKS).upWeeks, 25)
  assert.equal(countStreak(row, WEEKS), 2)
})

test('最新一週為負或 null：該項 0 分，不倒扣', () => {
  assert.equal(scoreBreakdown(makeRow([1, 1, 1, 1, 1, -2]), WEEKS).latest, 0)
  assert.equal(scoreBreakdown(makeRow([1, 1, 1, 1, 1, null]), WEEKS).latest, 0)
})

test('6 週累計為 0、為負或全部無資料：累計分 0，不出現 NaN', () => {
  for (const c of [[0, 0, 0, 0, 0, 0], [1, -3, 0, 0, 0, 0], Array(6).fill(null)]) {
    const row = makeRow(c, { latest_ratio: 50 })
    assert.equal(scoreBreakdown(row, WEEKS).accumulation, 0)
    assert.ok(Number.isFinite(scoreStock(row, WEEKS)))
    assert.equal(isCandidate(row, WEEKS), false)
  }
})

test('入選條件：6 週累計 > 0 且持股比 > 10%；持股比不影響分數', () => {
  const up = Array(6).fill(0.2)
  assert.equal(isCandidate(makeRow(up, { latest_ratio: 10 }), WEEKS), false)
  assert.equal(isCandidate(makeRow(up, { latest_ratio: null }), WEEKS), false)
  assert.equal(isCandidate(makeRow(up, { latest_ratio: 10.01 }), WEEKS), true)
  assert.equal(scoreStock(makeRow(up, { latest_ratio: 11 }), WEEKS), scoreStock(makeRow(up, { latest_ratio: 95 }), WEEKS))
})

test('各項上限：40 + 30 + 10 = 80', () => {
  assert.equal(scoreStock(makeRow(Array(12).fill(10)), WEEKS), 80)
})

const labels = (changes: (number | null)[], total_change: number) => getSignals(makeRow(changes, { total_change }), WEEKS).map(s => s.label)

test('標籤：持續買進需連增 >= 3 週且近 6 週累計 > 2，與 12 週累計無關', () => {
  assert.deepEqual(labels([0, 0, 0, 0.7, 0.7, 0.61], 0), ['大股東持續買進'])
  assert.deepEqual(labels([0, 0, 0, 0.7, 0.7, 0.6], 99), []) // 剛好 2.0
  assert.deepEqual(labels([0, 3, 0, 0, 0.7, 0.7], 5), [])    // 連增只有 2 週
  // 8114 於 20261218：12 週 +15.24，近 6 週只有 +0.35
  assert.deepEqual(labels([-0.28, -0.23, -0.04, 0.15, 0.12, 0.63], 15.24), [])
})

test('標籤：單週 >= 1 個百分點、連增 >= 8 週、減持、null', () => {
  assert.deepEqual(labels([1], 1), ['單週大增，留意漲幅已反映'])
  assert.deepEqual(labels([0.99], 1), [])
  assert.deepEqual(labels(Array(8).fill(0.1), 0.8), ['連增過久'])
  assert.deepEqual(labels(Array(7).fill(0.1), 0.7), [])
  assert.deepEqual(labels([-1.01], 5), ['大股東減持警示'])
  assert.deepEqual(labels([null], 5), [])
})
