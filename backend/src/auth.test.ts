import { test } from "node:test";
import assert from "node:assert/strict";
import { checkWriteAccess } from "./auth";
import { relayKey } from "./prices";

const env = { FINMIND_TOKEN: "tok", ADMIN_KEY: "correct-horse-battery" };
const check = (h: Record<string, string>, e: object = env) => checkWriteAccess(new Headers(h), e).then(r => r?.status ?? "ok");

test("寫入驗證：自動化金鑰與管理金鑰", async () => {
  assert.equal(await check({ "X-Relay-Key": await relayKey("tok") }), "ok");
  assert.equal(await check({ "X-Admin-Key": "correct-horse-battery" }), "ok");
  assert.equal(await check({}), 401);
  assert.equal(await check({ "X-Relay-Key": "tok" }), 401);
  assert.equal(await check({ "X-Admin-Key": "wrong" }), 401);
});

test("寫入驗證：未設定或過短的密鑰一律拒絕", async () => {
  assert.equal(await check({ "X-Admin-Key": "x" }, {}), 503);
  assert.equal(await check({ "X-Admin-Key": "short" }, { ADMIN_KEY: "short" }), 503);
  assert.equal(await check({ "X-Relay-Key": await relayKey("undefined") }, {}), 401);
  assert.equal(await check({ "X-Relay-Key": await relayKey("") }, { FINMIND_TOKEN: "" }), 401);
});
