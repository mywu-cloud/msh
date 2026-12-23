/**
 * 從 FinMind 匯入股價歷史到 D1（經 /api/kline-history）。由 .github/workflows/import-kline.yml 執行：
 *   FINMIND_TOKEN=... LIMIT=300 npx tsx scripts/import-kline.ts
 *
 * 每檔一個請求。額度與網站及其他工作共用，所以每次只匯入 LIMIT 檔；額度用完就停止，下次接續。
 */
import { createHash } from "node:crypto";
import { toTuples } from "../src/kline";
import type { FinMindPriceRow } from "../src/kline";

const API = process.env.MSH_API_URL || "https://msh-api.tw-mywu.workers.dev";
const TOKEN = process.env.FINMIND_TOKEN || "";
const LIMIT = parseInt(process.env.LIMIT || "300", 10);
const BEFORE = process.env.BEFORE || "";
const BATCH = 5;
/** 匯入全部約 100 MB；D1 免費方案單一資料庫上限 500 MB */
const MAX_DB_MB = 420;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

class QuotaError extends Error {}

async function fetchPrice(code: string, start: string): Promise<FinMindPriceRow[]> {
  const res = await fetch(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&data_id=${code}&start_date=${start}`, {
    headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(30000),
  });
  const json = await res.json().catch(() => ({})) as { status?: number; msg?: string; data?: FinMindPriceRow[] };
  if (res.status === 402 || json.status === 402) throw new QuotaError();
  if (json.status !== 200 || !Array.isArray(json.data)) throw new Error(`HTTP ${res.status} ${json.msg || ""}`);
  return json.data;
}

async function api(path: string, init?: RequestInit) {
  for (let i = 0; ; i++) {
    const res = await fetch(API + path, init);
    if (res.ok) return res.json();
    const text = (await res.text()).slice(0, 200);
    if (res.status < 500 || i >= 2) throw new Error(`${path.split("?")[0]} HTTP ${res.status}: ${text}`);
    await sleep(5000);
  }
}

async function main() {
  if (!TOKEN) throw new Error("缺少 FINMIND_TOKEN");
  const key = createHash("sha256").update(`msh-price-relay:${TOKEN}`).digest("hex");
  const info = await api(`/api/kline-pending?limit=${LIMIT}&before=${BEFORE}`) as { pending: number; codes: string[]; start_date: string; db_mb: number };
  console.log(`待匯入 ${info.pending} 檔，這次處理 ${info.codes.length} 檔；資料庫 ${info.db_mb} MB`);
  if (info.db_mb > MAX_DB_MB) throw new Error(`資料庫已達 ${info.db_mb} MB，接近免費方案上限，停止匯入`);

  let saved = 0, quota = false;
  const failed: string[] = [], empty: string[] = [];
  for (let i = 0; i < info.codes.length && !quota; i += BATCH) {
    const stocks: Record<string, string> = {};
    await Promise.all(info.codes.slice(i, i + BATCH).map(async code => {
      try {
        const rows = toTuples(await fetchPrice(code, info.start_date));
        if (!rows.length) empty.push(code);
        stocks[code] = JSON.stringify(rows);
      } catch (e) {
        if (e instanceof QuotaError) quota = true;
        else failed.push(`${code}（${e instanceof Error ? e.message : e}）`);
      }
    }));
    const n = Object.keys(stocks).length;
    if (n) {
      await api("/api/kline-history", { method: "POST", headers: { "Content-Type": "application/json", "X-Relay-Key": key }, body: JSON.stringify({ stocks }) });
      saved += n;
    }
    await sleep(400);
  }
  console.log(`完成 ${saved} 檔，還剩 ${info.pending - saved} 檔`);
  if (quota) console.log("::warning::FinMind 額度用完，下次接續");
  if (empty.length) console.log(`::warning::FinMind 沒有資料：${empty.join("、")}`);
  if (failed.length) console.log(`::warning::失敗，下次重試：${failed.join("、")}`);
  if (info.codes.length && !saved && !quota) throw new Error("沒有任何一檔成功");
}

main().catch(e => { console.log(`::error::${e instanceof Error ? e.message : e}`); process.exit(1); });
