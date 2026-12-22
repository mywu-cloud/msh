import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { buildStaleWeeks, markWeeksDirty, recentWeeks, reconcileWeeks, SUMMARY_VERSION, summaryColumns, weeklySource } from "./weekly-summary";

const MIGRATION = readFileSync(new URL("../migrations/0002_weekly_holder_summary.sql", import.meta.url), "utf8");
type Param = string | number;

// 以 node:sqlite 模擬用到的 D1 介面；batch 與 D1 一樣是交易
function setup(migrate = true) {
  const raw = new DatabaseSync(":memory:");
  raw.exec("CREATE TABLE holder_distribution (stock_code TEXT, date TEXT, bracket TEXT, holders INTEGER, shares INTEGER, ratio REAL)");
  const stmt = (sql: string, args: Param[] = []) => ({
    bind: (...a: Param[]) => stmt(sql, a),
    all: async () => ({ results: raw.prepare(sql).all(...args) }),
    first: async () => raw.prepare(sql).get(...args) ?? null,
    run: async () => { raw.prepare(sql).run(...args); return { success: true }; },
  });
  const db = {
    prepare: (sql: string) => stmt(sql),
    batch: async (list: Array<ReturnType<typeof stmt>>) => {
      raw.exec("BEGIN");
      try { for (const s of list) await s.run(); raw.exec("COMMIT"); } catch (e) { raw.exec("ROLLBACK"); throw e; }
    },
  } as unknown as D1Database;
  const add = (code: string, date: string, big: number, backfill = false) => {
    const ins = raw.prepare("INSERT INTO holder_distribution VALUES (?,?,?,?,?,?)");
    if (backfill) { ins.run(code, date, "10", 0, 0, big); ins.run(code, date, "17", 0, 0, 100); return; }
    ins.run(code, date, "1", 100, (100 - big) * 100, 100 - big); ins.run(code, date, "15", 5, big * 100, big); ins.run(code, date, "17", 105, 10000, 100);
  };
  const W = ["20261204", "20261211", "20261218"];
  for (const [i, d] of W.entries()) { add("1111", d, 40 + i); add("2222", d, 50, i === 1); raw.prepare("INSERT INTO holder_distribution VALUES ('4444',?,'15',0,0,0)").run(d); }
  if (migrate) raw.exec(MIGRATION);
  const read = async (dates = W) => {
    const src = await weeklySource(db, dates);
    const rows = raw.prepare(`SELECT hd.stock_code, hd.date, ${summaryColumns("hd")} FROM ${src} hd WHERE hd.date IN (${dates.map(d => `'${d}'`)}) ORDER BY 1, 2`).all().map(r => ({ ...r }));
    return { table: src === "weekly_holder_summary", rows };
  };
  return { raw, db, add, read, W };
}

test("彙總表與直接加總的結果完全相同（含 backfill 週與全 0 的股票）", async () => {
  const a = await setup(true).read(), b = await setup(false).read();
  assert.equal(a.table, true);
  assert.equal(b.table, false); // 尚未執行 migration 時自動退回
  assert.deepEqual(a.rows, b.rows);
  assert.equal(a.rows.length, 6); // 4444 全為 0，不列入
});

test("只重算過期的週；沒有變更就不重算", async () => {
  const { db, W } = setup();
  assert.deepEqual((await buildStaleWeeks(db, W)).sort(), W);
  assert.deepEqual(await buildStaleWeeks(db, W), []);
  await markWeeksDirty(db, [W[2]]);
  assert.deepEqual(await buildStaleWeeks(db, W), [W[2]]);
});

test("原始資料更新並標記後，讀到的是新值", async () => {
  const { raw, db, read, W } = setup();
  await read();
  raw.prepare("UPDATE holder_distribution SET shares = 9000 WHERE stock_code='1111' AND date=? AND bracket='15'").run(W[2]);
  await markWeeksDirty(db, [W[2]]);
  assert.equal((await read()).rows.find(r => r.stock_code === "1111" && r.date === W[2])?.big_shares, 9000);
});

test("重算期間又有寫入：該週仍視為過期", async () => {
  const { raw, db, W } = setup();
  const real = db.batch.bind(db);
  (db as { batch: unknown }).batch = async (l: D1PreparedStatement[]) => { raw.prepare("UPDATE holder_weeks SET version = version + 1 WHERE date = ?").run(W[0]); return real(l); };
  await buildStaleWeeks(db, W);
  (db as { batch: unknown }).batch = real;
  assert.deepEqual(await buildStaleWeeks(db, W), [W[0]]);
});

test("新的一週會出現；上傳失敗而沒有資料的週不會變成最新週", async () => {
  const { raw, db, add, W } = setup();
  await markWeeksDirty(db, ["20261225"]);
  assert.deepEqual(await recentWeeks(db, 1), [W[2]]);
  add("1111", "20261225", 45);
  await markWeeksDirty(db, ["20261225"]);
  assert.deepEqual(await recentWeeks(db, 2), ["20261225", W[2]]);
  raw.exec("DELETE FROM holder_distribution WHERE date='20261225'");
  await markWeeksDirty(db, ["20261225"]);
  assert.deepEqual(await recentWeeks(db, 1), [W[2]]);
});

test("reconcile 補登漏記的週，不影響已算好的週", async () => {
  const { db, add, read, W } = setup();
  await read();
  add("1111", "20261225", 45);
  await reconcileWeeks(db);
  assert.deepEqual(await buildStaleWeeks(db, [...W, "20261225"]), ["20261225"]);
});

test("口徑版本改變時全部重算；migration 可重複執行", async () => {
  const { raw, db, W } = setup();
  await buildStaleWeeks(db, W);
  raw.exec(MIGRATION);
  assert.deepEqual(await buildStaleWeeks(db, W), []);
  raw.exec(`UPDATE holder_weeks SET summary_version = ${SUMMARY_VERSION - 1}`);
  assert.equal((await buildStaleWeeks(db, W)).length, 3);
});

test("沒有新表時，標記與補登都不出錯；其他錯誤照常拋出", async () => {
  const { raw, db, W } = setup(false);
  await markWeeksDirty(db, W); await reconcileWeeks(db);
  assert.deepEqual(await recentWeeks(db, 1), [W[2]]);
  raw.exec("DROP TABLE holder_distribution; CREATE TABLE holder_distribution (x TEXT)");
  await assert.rejects(recentWeeks(db, 1));
});
