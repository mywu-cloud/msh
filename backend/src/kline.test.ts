import { test } from "node:test";
import assert from "node:assert/strict";
import { klineStartDate, taipeiDate, toTuples } from "./kline";
import type { FinMindPriceRow } from "./kline";

const tw = (s: string) => Date.parse(`${s}+08:00`);
const api = (date: string, close = 104): FinMindPriceRow => ({ date, open: 103, max: 105, min: 102, close, Trading_Volume: 72804411, spread: 0.5 });

test("轉換：去除無成交日並排序", () => {
  const rows = toTuples([api("2026-12-22"), { ...api("2026-12-21"), open: 0, max: 0, min: 0 }, api("2026-12-18", 100)]);
  assert.deepEqual(rows, [["20261218", 103, 105, 102, 100, 72804411, 99.5], ["20261222", 103, 105, 102, 104, 72804411, 103.5]]);
});

test("日期以台灣時間計算", () => {
  assert.equal(klineStartDate(tw("2026-12-23T01:00:00")), "2023-12-23");
  assert.equal(taipeiDate(tw("2026-12-23T01:00:00")), "20261223");
});
