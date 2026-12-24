import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { parseTdccCsv, saveWeek } from "./tdcc-upload";
import type { HolderRow } from "./tdcc-upload";

const HEAD = "資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%";

test("解析集保 CSV：BOM、代號空白、無效列", () => {
  const p = parseTdccCsv(`\uFEFF${HEAD}\r\n20261218,2330  ,1,100,5000,0.02\r\n20261218,0050,17,9,"8",100.00\r\n20261218,,1,1,1,1\r\n`, "20261218");
  assert.deepEqual(p, { date: "20261218", total: 3, skipped: 1, rows: [["2330", "1", 100, 5000, 0.02], ["0050", "17", 9, 8, 100]] });
});

test("解析：分級為文字且含逗號、沒有標題列、沒有日期欄", () => {
  assert.deepEqual(parseTdccCsv("stock_code,bracket,holders,shares,ratio\n2330,1,000-5,000,10,20,0.5", "2026-12-18").rows, [["2330", "2", 10, 20, 0.5]]);
  assert.deepEqual(parseTdccCsv("20261218,2330,15,1,2,3.5", ""), { date: "20261218", total: 1, skipped: 0, rows: [["2330", "15", 1, 2, 3.5]] });
  assert.throws(() => parseTdccCsv("stock_code,bracket,holders,shares,ratio\n2330,1,1,1,1", ""), /請指定日期/);
});

test("解析：指定日期與檔案不符、多個日期時拒絕", () => {
  assert.throws(() => parseTdccCsv(`${HEAD}\n20261218,2330,1,1,1,1`, "20260522"), /與指定的 20260522 不符/);
  assert.throws(() => parseTdccCsv(`${HEAD}\n20261218,2330,1,1,1,1\n20261211,2330,1,1,1,1`, ""), /多個日期/);
  assert.throws(() => parseTdccCsv(`${HEAD}\n`, ""), /沒有可匯入/);
});

/** 以 node:sqlite 模擬 D1（batch 為交易） */
function fakeD1() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("CREATE TABLE distributions (stock_code TEXT, date TEXT, bracket TEXT, holders INTEGER, shares INTEGER, ratio REAL CHECK (ratio < 1000))");
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => raw.prepare(sql).get(...args as string[]),
    run: () => raw.prepare(sql).run(...args as string[]),
  });
  const db = {
    prepare: (sql: string) => stmt(sql),
    batch: async (s: Array<{ run(): unknown }>) => {
      raw.exec("BEGIN");
      try { s.forEach(x => x.run()); raw.exec("COMMIT"); } catch (e) { raw.exec("ROLLBACK"); throw e; }
    },
  } as unknown as D1Database;
  const count = (d: string) => (raw.prepare("SELECT COUNT(*) n FROM distributions WHERE date=?").get(d) as { n: number }).n;
  return { db, raw, count };
}
const week = (n: number, ratio = 1.5): HolderRow[] => Array.from({ length: n }, (_, i) => [String(1000 + i), "15", i, i * 1000, ratio]);

test("整週取代：不影響其他週，重傳不會重複", async () => {
  const { db, raw, count } = fakeD1();
  await saveWeek(db, "20261211", week(2000), { replace: true, expectedRows: 2000 });
  await saveWeek(db, "20261218", week(12000), { replace: true, expectedRows: 12000 });
  await saveWeek(db, "20261218", week(12000), { replace: true, expectedRows: 12000 });
  assert.deepEqual([count("20261211"), count("20261218")], [2000, 12000]);
  assert.deepEqual({ ...raw.prepare("SELECT * FROM distributions WHERE date='20261218' AND stock_code='1003'").get() }, { stock_code: "1003", date: "20261218", bracket: "15", holders: 3, shares: 3000, ratio: 1.5 });
});

test("整週取代：寫入失敗時保留原資料；筆數過少時拒絕", async () => {
  const { db, count } = fakeD1();
  await saveWeek(db, "20261218", week(6000), { replace: true, expectedRows: 6000 });
  const bad = week(6000); bad[5999] = ["2330", "15", 1, 1, 9999];
  await assert.rejects(saveWeek(db, "20261218", bad, { replace: true, expectedRows: 6000 }));
  assert.equal(count("20261218"), 6000);
  await assert.rejects(saveWeek(db, "20261218", week(500), { replace: true, expectedRows: 500 }), /不是完整的一週/);
  await assert.rejects(saveWeek(db, "20261218", week(2500), { replace: true, expectedRows: 2500 }), /一半/);
  assert.equal(count("20261218"), 6000);
});

test("分批上傳：第一批取代，之後接續", async () => {
  const { db, count } = fakeD1();
  await saveWeek(db, "20261218", week(3000), { replace: true, expectedRows: 5000 });
  await saveWeek(db, "20261218", week(2000), { replace: false, expectedRows: 5000 });
  assert.equal(count("20261218"), 5000);
});
