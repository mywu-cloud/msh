import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  DELETE_UNQUOTED_SQL, LATEST_PRICES_SQL, loadMarketPrices, loadRelayedTpex, parseTpexOpenApi, parseTradeDate, parseTwseCsv,
  parseTwseMiIndex, parseTwseOpenApi, relayKey, retentionCutoff, UPSERT_PRICES_SQL,
} from "./prices";

// 樣本取自 2026-12-22 各來源的實際回應
const CSV = '日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數\r\n'
  + '"1151222","00625K","富邦上証+R","","","","","","","0.0000",""\r\n'
  + '"1151222","2330","台積電","23705444","51144747147","2165.00","2180.00","2135.00","2145.00","-50.0000","82779"\r\n';
const MI = JSON.stringify({ stat: "OK", date: "20261222", tables: [{ fields: ["指數"], data: [] }, {
  fields: ["證券代號", "證券名稱", "收盤價", "漲跌(+/-)", "漲跌價差"],
  data: [["2330", "台積電", "2,145.00", "<p style= color:green>-</p>", "50.00"], ["1101", "台泥", "23.65", "<p style= color:red>+</p>", "0.30"], ["9999", "無成交", "--", "<p> </p>", "0.00"]],
}] });
const OPENAPI = JSON.stringify([{ Date: "1151221", Code: "2330", ClosingPrice: "2195.00", Change: "70.0000" }]);
const TPEX = JSON.stringify([{ Date: "1151222", SecuritiesCompanyCode: "00411A", Close: "9.68", Change: "-0.21 " }, { Date: "1151222", SecuritiesCompanyCode: "1", Close: "---", Change: "---" }]);

test("日期：民國與西元格式，無法辨識為 null", () => {
  assert.equal(parseTradeDate("1151222"), "20261222");
  assert.equal(parseTradeDate("115/12/22"), "20261222");
  assert.equal(parseTradeDate("2026-12-22"), "20261222");
  for (const bad of ["", undefined, "20261340", "abc"]) assert.equal(parseTradeDate(bad), null);
});

test("各來源解析：日期取自資料、漲跌正負號正確、無成交略過", () => {
  const tsmc = { close: 2145, change: -50, change_pct: -2.28 };
  const csv = parseTwseCsv(CSV);
  assert.deepEqual([csv.date, csv.prices.size, csv.prices.get("2330")], ["20261222", 1, tsmc]);
  const mi = parseTwseMiIndex(MI);
  assert.deepEqual([mi.date, mi.prices.size, mi.prices.get("2330")], ["20261222", 2, tsmc]);
  assert.equal(mi.prices.get("1101")?.change, 0.3);
  assert.equal(parseTwseOpenApi(OPENAPI).date, "20261221");
  assert.deepEqual([...parseTpexOpenApi(TPEX).prices], [["00411A", { close: 9.68, change: -0.21, change_pct: -2.12 }]]);
});

const src = (name: string) => ({ name, url: name, parse: name.startsWith("csv") ? parseTwseCsv : parseTwseOpenApi });
const body = (map: Record<string, string>) => async (url: string) => { if (!(url in map)) throw new Error("HTTP 403"); return map[url]; };

test("OpenAPI 還是前一天的資料時，日期存前一天，不標成今天", async () => {
  const r = await loadMarketPrices([src("csv"), src("api")], 1, "20261222", body({ api: OPENAPI }));
  assert.deepEqual([r.date, r.source, r.errors], ["20261221", "api", ["csv: HTTP 403"]]);
});

test("取日期最新的來源；較舊的來源不覆蓋", async () => {
  const r = await loadMarketPrices([src("api"), src("csv")], 1, "20261223", body({ api: OPENAPI, csv: CSV }));
  assert.deepEqual([r.date, r.source, r.prices.get("2330")?.close], ["20261222", "csv", 2145]);
});

test("HTML、檔數不足、全部失敗：沒有日期並保留原因", async () => {
  const r = await loadMarketPrices([src("api"), src("csv")], 5, "20261222", body({ api: "<!DOCTYPE html>", csv: CSV }));
  assert.equal(r.date, null);
  assert.equal(r.errors.length, 2);
  assert.match(r.errors[1], /低於 5/);
});

test("SQL：無異動不重寫、舊錯價被更正、殘留列清除、每檔取最近一筆", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE stock_prices (stock_code TEXT, trade_date TEXT, close REAL, change REAL, change_pct REAL, updated_at TEXT, PRIMARY KEY (stock_code, trade_date))");
  const ins = db.prepare("INSERT INTO stock_prices VALUES (?,?,?,?,?,NULL)");
  ins.run("2330", "20261222", 2195, 70, 3.29); // 標錯日期的前一天價格
  ins.run("1418", "20261222", 18, 0, 0);       // 當天其實沒有報價
  ins.run("1418", "20261218", 17.5, 0, 0);
  ins.run("6245", "20261221", 100, 1, 1);      // 另一市場的前一天價格
  const payload = JSON.stringify([["2330", 2145, -50, -2.28]]);
  const up = db.prepare(UPSERT_PRICES_SQL);
  assert.equal(up.run(payload, "20261222").changes, 1);
  assert.equal(up.run(payload, "20261222").changes, 0);
  db.prepare(DELETE_UNQUOTED_SQL).run("20261222", JSON.stringify(["2330"]));
  const latest = db.prepare(LATEST_PRICES_SQL).all().map(r => [r.stock_code, r.trade_date, r.close]);
  assert.deepEqual(latest, [["1418", "20261218", 17.5], ["2330", "20261222", 2145], ["6245", "20261221", 100]]);
  db.close();
});

test("保留期限", () => assert.equal(retentionCutoff("20270105"), "20261215"));

test("轉交的櫃買資料：同樣檢查日期與檔數", async () => {
  const rows = (date: string, n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ Date: date, SecuritiesCompanyCode: String(1000 + i), Close: "10", Change: "1" })));
  const ok = await loadRelayedTpex(rows("1151222", 600), "20261222");
  assert.deepEqual([ok.date, ok.source, ok.prices.size], ["20261222", "tpex-relay", 600]);
  for (const bad of [rows("1151222", 10), rows("1151223", 600), "<html>"]) assert.equal((await loadRelayedTpex(bad, "20261222")).date, null);
});

test("轉交金鑰與 workflow 的 sha256sum 算法一致", async () => {
  assert.equal(await relayKey("abc"), createHash("sha256").update("msh-price-relay:abc").digest("hex"));
});
