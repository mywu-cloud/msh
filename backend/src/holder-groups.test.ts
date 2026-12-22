import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { bigHolderColumns, bigHolderRatio, megaHolderRatio, ratioChange, summarizeWeek } from "./holder-groups";
import type { BigHolderSqlRow, BracketLike } from "./holder-groups";

// 同一份資料同時走 SQL 與 TS 兩條路徑，確保口徑一致
function viaSql(rows: BracketLike[]): { big: number | null; mega: number | null; has_data: number } {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE hd (bracket TEXT, holders INTEGER, shares INTEGER, ratio REAL)");
  const ins = db.prepare("INSERT INTO hd VALUES (?,?,?,?)");
  for (const r of rows) ins.run(String(r.bracket), r.holders, r.shares, r.ratio);
  const row = db.prepare(`SELECT ${bigHolderColumns("hd")} FROM hd`).get() as unknown as BigHolderSqlRow;
  db.close();
  return { big: bigHolderRatio(row), mega: megaHolderRatio(row), has_data: row.has_data };
}

const row = (bracket: number, shares: number, ratio: number, holders = 1): BracketLike => ({ bracket: String(bracket), shares, ratio, holders });

// 各級都是 1% 且第 16 級有值，用來確認分組邊界
const full: BracketLike[] = [
  ...Array.from({ length: 15 }, (_, i) => row(i + 1, i === 14 ? 8500 : 100, i === 14 ? 85 : 1)),
  row(16, 100, 1), row(17, 10000, 100),
];

test("分組邊界：大股東 12～15，第 16、17 級不計入任何分組", () => {
  assert.deepEqual(summarizeWeek(full), { small: 3, mid: 6, upper: 2, big: 88, mega: 85, adjustment: 1 });
  assert.deepEqual(viaSql(full), { big: 88, mega: 85, has_data: 1 });
});

test("有股數時以股數計算，不累積比率欄的捨入誤差", () => {
  const rows = [row(12, 333, 3.33), row(13, 334, 3.33), row(14, 334, 3.33), row(15, 5004, 50.03), row(17, 10000, 100)];
  assert.equal(summarizeWeek(rows).big, 60.05); // 比率相加會是 60.02
  assert.equal(viaSql(rows).big, 60.05);
});

test("沒有股數的舊資料退回比率相加", () => {
  const rows = [row(12, 0, 2), row(15, 0, 50.5), row(17, 0, 100)];
  assert.equal(summarizeWeek(rows).big, 52.5);
  assert.deepEqual(viaSql(rows), { big: 52.5, mega: 50.5, has_data: 1 });
});

test("只有分級 10 與 17 的 backfill 週：全部為 null，不是 0", () => {
  const rows = [row(10, 0, 89.3, 0), row(17, 0, 100, 0)];
  assert.deepEqual(summarizeWeek(rows), { small: null, mid: null, upper: null, big: null, mega: null, adjustment: null });
  assert.deepEqual(viaSql(rows), { big: null, mega: null, has_data: 1 });
});

test("真正的 0 要保留為 0", () => {
  const rows = [row(1, 10000, 100), row(12, 0, 0), row(13, 0, 0), row(14, 0, 0), row(15, 0, 0), row(17, 10000, 100)];
  assert.equal(summarizeWeek(rows).big, 0);
  assert.equal(viaSql(rows).big, 0);
});

test("週增減：任一週無資料即為 null", () => {
  assert.equal(ratioChange(86.82, 86.88), -0.06);
  assert.equal(ratioChange(86.82, null), null);
  assert.equal(ratioChange(null, 86.88), null);
  assert.equal(ratioChange(0, 1.5), -1.5);
});
