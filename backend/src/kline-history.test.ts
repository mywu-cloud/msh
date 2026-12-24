import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { CREATE_HISTORY_SQL, isHistoryJson, parseHistory, PENDING_SQL, SAVE_HISTORY_SQL, SELECT_HISTORY_SQL, sortPending } from "./kline-history";
import { CREATE_SQL } from "./official-kline";

const ROWS = JSON.stringify([["20261221", 101, 105.5, 100, 103.5, 67490909, 101.5], ["20261222", 102, 110, 101.5, 104, 72804411, null]]);

test("D1：匯入、覆蓋、空資料不覆蓋既有歷史", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(CREATE_HISTORY_SQL);
  const save = (rows: string, d: string) => db.prepare(SAVE_HISTORY_SQL).run("2344", rows, d);
  const get = () => (db.prepare(SELECT_HISTORY_SQL).get("2344") as { rows: string }).rows;
  save("[]", "20261220"); assert.equal(get(), "[]");
  save(ROWS, "20261223"); assert.equal(parseHistory(get()).length, 2);
  save("[]", "20261224"); assert.equal(get(), ROWS);
});

test("待匯入：排除已匯入，依最近一日成交金額排序", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(CREATE_SQL); db.exec(CREATE_HISTORY_SQL);
  const add = (c: string, m: string, rows: object) => db.prepare("INSERT INTO official_kline VALUES (?,?,?)").run(c, m, JSON.stringify(rows));
  add("1101", "202612", { "21": [1, 1, 1, 9999, 9999, 1], "22": [1, 1, 1, 10, 10, 1] });
  add("2330", "202611", { "30": [1, 1, 1, 1, 1, 1] });
  add("2330", "202612", { "22": [1, 1, 1, 2000, 1000, 1] });
  add("2344", "202612", { "22": [1, 1, 1, 100, 1000, 1] });
  add("9999", "202610", { "22": [1, 1, 1, 1, 1, 1] });
  db.prepare(SAVE_HISTORY_SQL).run("2344", ROWS, "20261223");
  const q = (before: string) => sortPending(db.prepare(PENDING_SQL).all("202611", before) as Parameters<typeof sortPending>[0]);
  assert.deepEqual(q(""), ["2330", "1101"]);
  assert.deepEqual(q("20261224"), ["2330", "2344", "1101"]);
});

test("匯入格式檢查", () => {
  assert.equal(isHistoryJson(ROWS), true);
  assert.equal(isHistoryJson("[]"), true);
  assert.equal(isHistoryJson('[["20261223",10,11,9,10,1000,10]]'), true, "剛上市只有一天");
  assert.equal(isHistoryJson('[["20261223",10,11,9,10,1000,10],]'), false);
  for (const bad of [null, "", "{}", "[[1,2]]", '[["20261222",1,2,3,4,5]]', ROWS.slice(0, -2)]) assert.equal(isHistoryJson(bad), false, String(bad));
});
