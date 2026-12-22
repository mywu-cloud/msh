import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countStreak, getSignals, scoreStock, streakScore } from './scoring'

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

for (const [weeks, points] of [[2, 10], [3, 15], [10, 15]] as const) {
  test(`連增 ${weeks} 週得 ${points} 分`, () => {
    const row = makeRow(Array(weeks).fill(0.1))
    assert.equal(countStreak(row, WEEKS), weeks)
    assert.equal(streakScore(countStreak(row, WEEKS)), points)
    // 最新一週 0.1 × 3 = 0.3，其餘項目為 0
    assert.equal(scoreStock(row, WEEKS), points + 0.3)
  })
}

test('null 的週中斷連增，且不貢獻分數', () => {
  const row = makeRow([0.1, 0.1, 0.1, null, 0.1, 0.1])
  assert.equal(countStreak(row, WEEKS), 2)
  assert.equal(scoreStock(row, WEEKS), 10.3)
})

test('最新一週為 null：連增 0 週、最新一週 0 分', () => {
  const row = makeRow([0.5, 0.5, 0.5, null], { total_change: 1.5, latest_ratio: 50 })
  assert.equal(countStreak(row, WEEKS), 0)
  assert.equal(scoreStock(row, WEEKS), 13) // 1.5×2 + 50×0.2
})

test('最新一週為負：不倒扣，連增歸零', () => {
  const row = makeRow([1, 1, 1, -2], { total_change: 1, latest_ratio: 50 })
  assert.equal(countStreak(row, WEEKS), 0)
  assert.equal(scoreStock(row, WEEKS), 12) // 1×2 + 50×0.2
})

test('最新一週為 0：連增中斷', () => {
  assert.equal(countStreak(makeRow([1, 1, 0]), WEEKS), 0)
})

test('各項上限：30 + 15 + 20 + 15 = 80', () => {
  assert.equal(scoreStock(makeRow(Array(12).fill(10), { total_change: 120, latest_ratio: 95 }), WEEKS), 80)
})

const labels = (changes: (number | null)[], total_change: number) => getSignals(makeRow(changes, { total_change }), WEEKS).map(s => s.label)

test('標籤：持續買進需連增 >= 3 週且累計 > 2', () => {
  assert.deepEqual(labels([0.5, 0.5, 0.5], 2.01), ['大股東持續買進'])
  assert.deepEqual(labels([0.5, 0.5, 0.5], 2), [])
  assert.deepEqual(labels([0.5, 0.5], 5), [])
})

test('標籤：單週 >= 1 個百分點、連增 >= 8 週、減持、null', () => {
  assert.deepEqual(labels([1], 1), ['單週大增，留意漲幅已反映'])
  assert.deepEqual(labels([0.99], 1), [])
  assert.deepEqual(labels(Array(8).fill(0.1), 0.8), ['連增過久'])
  assert.deepEqual(labels(Array(7).fill(0.1), 0.7), [])
  assert.deepEqual(labels([-1.01], 5), ['大股東減持警示'])
  assert.deepEqual(labels([null], 5), [])
})
