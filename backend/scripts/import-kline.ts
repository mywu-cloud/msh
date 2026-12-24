/**
 * 從 FinMind 匯入股價歷史到 D1（經 /api/kline-history）。由 .github/workflows/import-kline.yml 執行：
 *   FINMIND_TOKEN=... PER_HOUR=360 npx tsx scripts/import-kline.ts
 *
 * 每檔一個請求。FinMind 額度每小時 600 次，與網站及其他工作共用，所以勻速匯入（PER_HOUR），一次執行到完成。
 * 額度用完時等 10 分鐘再繼續；超過 MAX_MINUTES 就結束，下次接續。單檔失敗只略過該檔。
 */
import { createHash } from "node:crypto";
import { toTuples } from "../src/kline";
import type { FinMindPriceRow } from "../src/kline";

const API = process.env.MSH_API_URL || "https://msh-api.tw-mywu.workers.dev";
const TOKEN = process.env.FINMIND_TOKEN || "";
const PER_HOUR = Math.min(Math.max(parseInt(process.env.PER_HOUR || "360", 10) || 360, 1), 500);
const MAX_MINUTES = parseFloat(process.env.MAX_MINUTES || "330");
const QUOTA_WAIT_MS = parseInt(process.env.QUOTA_WAIT_MS || "600000", 10);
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
  const deadline = Date.now() + MAX_MINUTES * 60000;
  const info = await api(`/api/kline-pending?limit=3000&before=${BEFORE}`) as { pending: number; codes: string[]; start_date: string; db_mb: number };
  console.log(`待匯入 ${info.pending} 檔，每小時 ${PER_HOUR} 檔；資料庫 ${info.db_mb} MB`);
  if (info.db_mb > MAX_DB_MB) throw new Error(`資料庫已達 ${info.db_mb} MB，接近免費方案上限，停止匯入`);

  const queue = [...info.codes];
  const failed: string[] = [], empty: string[] = [];
  let saved = 0, waits = 0, logged = 0;
  while (queue.length && Date.now() < deadline) {
    const started = Date.now();
    const codes = queue.splice(0, BATCH);
    const stocks: Record<string, string> = {};
    const retry: string[] = [];
    await Promise.all(codes.map(async code => {
      try {
        const rows = toTuples(await fetchPrice(code, info.start_date));
        if (!rows.length) empty.push(code);
        stocks[code] = JSON.stringify(rows);
      } catch (e) {
        if (e instanceof QuotaError) retry.push(code);
        else failed.push(`${code}（${e instanceof Error ? e.message : e}）`);
      }
    }));
    if (Object.keys(stocks).length) {
      const r = await api("/api/kline-history", { method: "POST", headers: { "Content-Type": "application/json", "X-Relay-Key": key }, body: JSON.stringify({ stocks }) }) as { saved: number; rejected: string[] };
      saved += r.saved;
      failed.push(...r.rejected.map(c => `${c}（格式不符）`));
    }
    if (saved - logged >= 100) { logged = saved; console.log(`已完成 ${saved} 檔`); }
    if (retry.length) {
      queue.unshift(...retry);
      waits++;
      console.log(`FinMind 額度用完，等待後繼續（第 ${waits} 次）`);
      await sleep(Math.min(QUOTA_WAIT_MS, Math.max(0, deadline - Date.now())));
    } else if (queue.length) {
      await sleep(Math.max(0, started + codes.length * 3600000 / PER_HOUR - Date.now()));
    }
  }
  console.log(`完成 ${saved} 檔，未處理 ${queue.length} 檔，等待額度 ${waits} 次`);
  if (queue.length) console.log("::warning::已達時間上限，下次接續");
  if (empty.length) console.log(`::warning::FinMind 沒有資料：${empty.join("、")}`);
  if (failed.length) console.log(`::warning::失敗，下次重試：${failed.join("、")}`);
  if (info.codes.length && !saved && !waits) throw new Error("沒有任何一檔成功");
}

main().catch(e => { console.log(`::error::${e instanceof Error ? e.message : e}`); process.exit(1); });
