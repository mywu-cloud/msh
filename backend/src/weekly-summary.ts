/**
 * 每週大股東彙總（weekly_holder_summary）。
 *
 * 排行查詢原本每次都要把約 13 週 × 17 個分級的原始資料重新加總，容易讓 D1 過載。
 * 這裡把每檔每週加總成一列，排行只讀這張小表。
 *
 * - 存的是「加總後的原料」（列數、股數、比率和），不是最終比率；
 *   大股東口徑與 null 規則仍只在 holder-groups.ts 定義。
 * - 原始資料仍是唯一依據。任何寫入 distributions 的程式都必須呼叫 markWeeksDirty，
 *   下次讀取該週時會自動重算。
 * - 尚未執行 migration（表不存在）時自動退回直接加總原始資料，結果相同、只是較慢。
 */
import { bigHolderColumns } from "./holder-groups";

/** 彙總內容的版本。holder-groups.ts 的分級範圍改變時必須 +1，既有各週才會重算。 */
export const SUMMARY_VERSION = 1;

const COLUMNS = [
  "stock_code", "date", "big_rows", "big_shares", "big_ratio_sum", "mega_rows", "mega_shares", "mega_ratio_sum",
  "total_holders", "total_shares", "has_data",
];

/** 查詢彙總欄位用；alias 為 weeklySource 的別名。 */
export function summaryColumns(alias: string): string {
  return COLUMNS.slice(2).map(c => `${alias}.${c}`).join(", ");
}

function isMissingTable(e: unknown): boolean {
  return /no such table/i.test(String(e instanceof Error ? `${e.message} ${(e as { cause?: unknown }).cause ?? ""}` : e));
}

function dateList(dates: string[]): string {
  for (const d of dates) if (!/^[\d-]{8,10}$/.test(d)) throw new Error(`Invalid date: ${d}`);
  return dates.map(d => `'${d}'`).join(",");
}

// 全部為 0 的列（例如已下市）沒有資訊，不存；查詢端本來就會略過。
function aggregateSql(dates: string[]): string {
  return `SELECT r.stock_code, r.date, ${bigHolderColumns("r")}
    FROM holder_distribution r WHERE r.date IN (${dateList(dates)})
    GROUP BY r.stock_code, r.date HAVING has_data = 1`;
}

/** 最近 n 個資料週（新到舊）。 */
export async function recentWeeks(db: D1Database, n: number): Promise<string[]> {
  const dates = (r: D1Result) => (r.results || []).map(x => (x as { date: string }).date);
  try {
    const weeks = dates(await db.prepare("SELECT date FROM holder_weeks ORDER BY date DESC LIMIT ?").bind(n).all());
    if (weeks.length) return weeks;
  } catch (e) { if (!isMissingTable(e)) throw e; }
  return dates(await db.prepare("SELECT DISTINCT date FROM holder_distribution ORDER BY date DESC LIMIT ?").bind(n).all());
}

/** 重算指定週中已過期的部分，回傳實際重算的週。 */
export async function buildStaleWeeks(db: D1Database, dates: string[]): Promise<string[]> {
  if (!dates.length) return [];
  // 先記下版本再重算：重算期間若又有寫入，version 會更大，該週仍視為過期，下次會再算一次
  const res = await db.prepare(
    `SELECT date, version FROM holder_weeks WHERE date IN (${dateList(dates)}) AND (built_version < version OR summary_version != ${SUMMARY_VERSION})`
  ).all();
  const stale = (res.results || []) as unknown as Array<{ date: string; version: number }>;
  if (!stale.length) return [];
  const target = stale.map(s => s.date);
  await db.batch([
    db.prepare(`DELETE FROM weekly_holder_summary WHERE date IN (${dateList(target)})`),
    db.prepare(`INSERT INTO weekly_holder_summary (${COLUMNS.join(", ")}) ${aggregateSql(target)}`),
    ...stale.map(s => db.prepare("UPDATE holder_weeks SET built_version = ?, summary_version = ? WHERE date = ?").bind(s.version, SUMMARY_VERSION, s.date)),
  ]);
  return target;
}

/** 回傳可放在 FROM 後面的來源（已含 dates 範圍的最新彙總）。 */
export async function weeklySource(db: D1Database, dates: string[]): Promise<string> {
  try {
    await buildStaleWeeks(db, dates);
    const known = await db.prepare(`SELECT COUNT(*) as n FROM holder_weeks WHERE date IN (${dateList(dates)})`).first() as { n: number } | null;
    if (known?.n === new Set(dates).size) return "weekly_holder_summary";
  } catch (e) { if (!isMissingTable(e)) throw e; }
  return `(${aggregateSql(dates)})`;
}

/**
 * 標記這些週的原始資料已變更。寫入 distributions 之後一定要呼叫；
 * 失敗時會拋出錯誤，避免資料已更新、排行卻停在舊值而沒有人發現。
 * 沒有任何原始資料的週（例如上傳失敗）會移除，否則排行會把空的一週當成最新週。
 */
export async function markWeeksDirty(db: D1Database, dates: Iterable<string>): Promise<void> {
  const list = [...new Set(dates)];
  if (!list.length) return;
  const json = JSON.stringify(list);
  const gone = (t: string) => `DELETE FROM ${t} WHERE date IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM holder_distribution h WHERE h.date = ${t}.date)`;
  try {
    await db.batch([
      db.prepare(
        `INSERT INTO holder_weeks (date) SELECT value FROM json_each(?) WHERE EXISTS (SELECT 1 FROM holder_distribution h WHERE h.date = value)
         ON CONFLICT(date) DO UPDATE SET version = version + 1`
      ).bind(json),
      db.prepare(gone("weekly_holder_summary")).bind(json),
      db.prepare(gone("holder_weeks")).bind(json),
    ]);
  } catch (e) { if (!isMissingTable(e)) throw e; }
}

/** 補登漏記的週、移除已無原始資料的週（需掃描整張原始表，只在排程執行）。 */
export async function reconcileWeeks(db: D1Database): Promise<void> {
  try {
    const res = await db.prepare("SELECT DISTINCT date FROM holder_distribution").all();
    const actual = (res.results || []).map(r => (r as { date: string }).date);
    if (!actual.length) return;
    const json = JSON.stringify(actual);
    await db.batch([
      db.prepare("INSERT INTO holder_weeks (date) SELECT value FROM json_each(?) WHERE true ON CONFLICT(date) DO NOTHING").bind(json),
      db.prepare("DELETE FROM weekly_holder_summary WHERE date NOT IN (SELECT value FROM json_each(?))").bind(json),
      db.prepare("DELETE FROM holder_weeks WHERE date NOT IN (SELECT value FROM json_each(?))").bind(json),
    ]);
  } catch (e) { if (!isMissingTable(e)) throw e; }
}
