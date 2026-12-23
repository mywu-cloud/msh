import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isStale, latestPriceDate, priceOf, shortDate } from './price'

const p = (trade_date: string, close = 10) => ({ close, change: 0, change_pct: 0, trade_date })

test('清單日期取清單內最新，而不是全市場最新', () => {
  const map = { '2330': p('20261222'), '6245': p('20261221'), '3105': p('20261218') }
  assert.equal(latestPriceDate([{ stock_code: '6245' }, { stock_code: '3105' }], map), '20261221')
  assert.equal(latestPriceDate([{ stock_code: '9999' }], map), '')
})

test('早於清單日期才標示為舊價格', () => {
  assert.equal(isStale(p('20261221'), '20261222'), true)
  assert.equal(isStale(p('20261222'), '20261222'), false)
  assert.equal(isStale(null, '20261222'), false)
})

test('priceMap 優先，沒有才用列上的價格', () => {
  assert.equal(priceOf({ stock_code: '1', price: p('20261221', 5) }, { '1': p('20261222', 6) })?.close, 6)
  assert.equal(priceOf({ stock_code: '1', price: p('20261221', 5) }, {})?.close, 5)
  assert.equal(priceOf({ stock_code: '1' }, {}), null)
})

test('日期縮寫：兩種格式都轉成 MM/DD', () => {
  assert.deepEqual(['20261218', '2026-12-04', ''].map(shortDate), ['12/18', '12/04', ''])
})
