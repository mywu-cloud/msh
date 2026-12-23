import { test } from "node:test";
import assert from "node:assert/strict";
import { isFresh, klineKey, klineStartDate, lastPublish, loadKline, toTuples } from "./kline";
import type { FinMindPriceRow, PricedTuple } from "./kline";

const tw = (s: string) => Date.parse(`${s}+08:00`);
const row = (date: string): PricedTuple => [date, 1, 2, 1, 2, 1000, null];
const api = (date: string, close = 104): FinMindPriceRow => ({ date, open: 103, max: 105, min: 102, close, Trading_Volume: 72804411, spread: 0.5 });

test("最近公布日：17:30 前算前一交易日，週末退回週五", () => {
  assert.equal(lastPublish(tw("2026-12-23T10:00:00")).date, "20261222");
  assert.equal(lastPublish(tw("2026-12-23T17:30:00")).date, "20261223");
  assert.equal(lastPublish(tw("2026-12-26T20:00:00")).date, "20261225");
  assert.equal(lastPublish(tw("2026-12-28T09:00:00")).date, "20261225");
  assert.equal(lastPublish(tw("2026-12-23T17:30:00")).at, tw("2026-12-23T17:30:00"));
});

test("快取：有最新交易日即有效；延遲時每小時重試；休市 6 小時後不再重試", () => {
  const e = (last: string, at: string) => ({ rows: [row(last)], fetched_at: tw(at) });
  assert.equal(isFresh(e("20261222", "2026-12-22T18:00:00"), tw("2026-12-23T17:00:00")), true);
  assert.equal(isFresh(e("20261222", "2026-12-22T18:00:00"), tw("2026-12-23T17:31:00")), false);
  assert.equal(isFresh(e("20261222", "2026-12-23T17:20:00"), tw("2026-12-23T17:31:00")), false, "更新前抓的不算");
  assert.equal(isFresh(e("20261222", "2026-12-23T17:40:00"), tw("2026-12-23T18:00:00")), true);
  assert.equal(isFresh(e("20261222", "2026-12-23T17:40:00"), tw("2026-12-23T18:41:00")), false);
  assert.equal(isFresh(e("20261222", "2026-12-23T23:31:00"), tw("2026-12-24T12:00:00")), true);
});

test("轉換：去除無成交日並排序", () => {
  const rows = toTuples([api("2026-12-22"), { ...api("2026-12-21"), open: 0, max: 0, min: 0 }, api("2026-12-18", 100)]);
  assert.deepEqual(rows, [["20261218", 103, 105, 102, 100, 72804411, 99.5], ["20261222", 103, 105, 102, 104, 72804411, 103.5]]);
  assert.equal(klineStartDate(tw("2026-12-23T01:00:00")), "2023-12-23");
});

test("loadKline：存檔、命中、失敗沿用舊資料、查無資料也快取", async () => {
  const kv = new Map<string, string>();
  const store = { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); } };
  let calls = 0;
  const ok = async () => { calls++; return [api("2026-12-22")]; };
  const bad = async () => { calls++; throw new Error("402"); };
  const now = tw("2026-12-23T10:00:00");

  assert.equal((await loadKline("2344", store, ok, now)).cache, "MISS");
  assert.equal((await loadKline("2344", store, ok, now)).cache, "HIT");
  assert.equal(calls, 1);

  const later = tw("2026-12-23T18:00:00");
  const stale = await loadKline("2344", store, bad, later);
  assert.deepEqual([stale.stale, stale.entry.rows.length], [true, 1]);
  const empty = await loadKline("2344", store, async () => [], later);
  assert.deepEqual([empty.stale, empty.entry.rows.length], [true, 1]);
  await assert.rejects(loadKline("1101", store, bad, now));

  calls = 0;
  const none = async () => { calls++; return []; };
  const t = tw("2026-12-22T18:00:00");
  await loadKline("9999", store, none, t); await loadKline("9999", store, none, t + 60000);
  assert.equal(calls, 1);
  assert.ok(kv.has(klineKey("9999")));
});
