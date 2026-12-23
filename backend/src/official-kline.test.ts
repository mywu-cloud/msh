import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { CREATE_SQL, fromRows, parseOfficial, SELECT_SQL, toPayload, UPSERT_SQL } from "./official-kline";
import { adjustSplits, mergeRows } from "./kline";
import type { PricedTuple } from "./kline";

// 櫃買樣本取自 2026-12-22 實際回應
const TPEX = [
  { Date: "1151222", SecuritiesCompanyCode: "6488", Close: "550.00", Change: "-19.00 ", Open: "583.00", High: "583.00", Low: "544.00", Average: "564.79", TradingShares: "10825229" },
  { Date: "1151222", SecuritiesCompanyCode: "006201", Close: "30.53", Change: "-0.59 ", Open: "30.80", High: "31.90", Low: "30.40", Average: "31.17", TradingShares: "814923" },
  { Date: "1151222", SecuritiesCompanyCode: "712345", Close: "1.00", Change: "0", Open: "1", High: "1", Low: "1", Average: "1", TradingShares: "1000" },
  { Date: "1151222", SecuritiesCompanyCode: "9999", Close: "---", Change: "---", Open: "---", High: "---", Low: "---", Average: "---", TradingShares: "0" },
];
const TWSE = [{ Date: "1151222", Code: "2344", TradeVolume: "72804411", OpeningPrice: "102.00", HighestPrice: "110.00", LowestPrice: "101.50", ClosingPrice: "104.00", Change: "0.5000" }];
const parse = (m: "twse" | "tpex", rows: unknown, today = "20261223") => parseOfficial(m, JSON.stringify(rows), 1, today);

test("解析官方日行情：含參考價，排除權證與無成交", () => {
  const d = parse("tpex", TPEX);
  assert.equal(d.date, "20261222");
  assert.deepEqual([...d.quotes.keys()], ["6488", "006201"]);
  assert.deepEqual(d.quotes.get("6488"), ["20261222", 583, 583, 544, 550, 10825229, 569]);
  assert.deepEqual(parse("twse", TWSE).quotes.get("2344"), ["20261222", 102, 110, 101.5, 104, 72804411, 103.5]);
});

test("拒收：成交量不完整的櫃買端點、檔數過少、未來日期", () => {
  assert.throws(() => parse("tpex", TPEX.map(({ Average, ...r }) => r)), /Average/);
  assert.throws(() => parseOfficial("twse", JSON.stringify(TWSE), 800, "20261223"), /只有 1 檔/);
  assert.throws(() => parse("twse", TWSE, "20261221"), /日期異常/);
  assert.throws(() => parse("twse", []), /沒有資料/);
});

test("D1：逐日累積、同日覆蓋、重複寫入不算異動", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(CREATE_SQL);
  const save = (rows: unknown) => { const { payload, month } = toPayload(parse("twse", rows)); return db.prepare(UPSERT_SQL).run(payload, month).changes; };
  const day = (Date: string, ClosingPrice: string) => [{ ...TWSE[0], Date, ClosingPrice }];
  assert.equal(save(day("1151130", "100")), 1);
  assert.equal(save(day("1151222", "104")), 1);
  assert.equal(save(day("1151221", "103")), 1);
  assert.equal(save(day("1151221", "103")), 0);
  assert.equal(save(day("1151222", "105")), 1);
  const rows = db.prepare(SELECT_SQL).all("2344", "202611") as Array<{ month: string; rows: string }>;
  assert.equal(rows.length, 2);
  assert.deepEqual(fromRows(rows).map(r => [r[0], r[4]]), [["20261130", 100], ["20261221", 103], ["20261222", 105]]);
});

const p = (date: string, c: number, ref: number | null, v = 1000): PricedTuple => [date, c, c, c, c, v, ref];

test("合併：同一天以官方為準", () => {
  assert.deepEqual(mergeRows([p("20261221", 1, 1), p("20261222", 2, 1)], [p("20261222", 9, 1), p("20261223", 10, 9)]).map(r => r[4]), [1, 9, 10]);
});

test("分割：0050 於 2025/06/18 一拆四（實際數字），之前的價量一併調整", () => {
  const { rows, splits } = adjustSplits([p("20250609", 183.7, 181.95), p("20250610", 188.65, 183.7, 4000), p("20250618", 47.57, 47.16), p("20250619", 47.1, 47.57)]);
  assert.deepEqual(splits, [{ date: "20250618", factor: 0.25 }]);
  assert.deepEqual(rows.map(r => r[4]), [45.92, 47.16, 47.57, 47.1]);
  assert.equal(rows[1][5], 16001);
});

test("減資：3064 於 2024/02/05 恢復買賣（參考價 35.5）", () => {
  const { rows, splits } = adjustSplits([p("20240124", 10.65, 10.65), p("20240205", 36, 35.5)]);
  assert.deepEqual([splits[0].factor, rows[0][4]], [3.3333, 35.5]);
});

test("恢復買賣日漲跌記為 0：國巨 2025/08/25 一拆四（實際數字）", () => {
  assert.equal(adjustSplits([p("20250813", 546, 542), p("20250825", 143, 143)]).splits[0].factor, 0.25);
  assert.equal(adjustSplits([p("20250813", 100, 100), p("20250825", 330, 330)]).splits[0].factor, 3);
});

test("不誤判：除權息、漲跌停、暫停交易、連假、缺少參考價", () => {
  const none = (rows: PricedTuple[]) => assert.deepEqual(adjustSplits(rows).splits, []);
  none([p("20260720", 100, 100), p("20260721", 82, 80)]);   // 除權當日，沒有停止買賣
  none([p("20260720", 100, 100), p("20260803", 110, 100)]); // 暫停交易後漲停
  none([p("20260213", 100, 100), p("20260223", 91, 91)]);   // 春節後除息，漲跌記為 0
  none([p("20260720", 100, 100), p("20260803", 50, null)]);
});

test("多次分割：倍數累乘", () => {
  const { rows, splits } = adjustSplits([p("20250101", 400, 400), p("20250110", 100, 101), p("20250113", 200, 100), p("20250122", 101, 100)]);
  assert.equal(splits.length, 2);
  assert.deepEqual(rows.map(r => r[4]), [50.5, 50, 100, 101]);
});
