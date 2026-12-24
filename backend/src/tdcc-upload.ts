/** 集保股權分散表 CSV 的解析與整週寫入。 */

/** [代號, 分級, 人數, 股數, 比率] */
export type HolderRow = [string, string, number, number, number];

export const BRACKET_LEVEL_MAP: Record<string, string> = { "1-999": "1", "1,000-5,000": "2", "5,001-10,000": "3", "10,001-15,000": "4", "15,001-20,000": "5", "20,001-30,000": "6", "30,001-40,000": "7", "40,001-50,000": "8", "50,001-100,000": "9", "100,001-200,000": "10", "200,001-400,000": "11", "400,001-600,000": "12", "600,001-800,000": "13", "800,001-1,000,000": "14", "more than 1,000,001": "15", "差異數調整（說明4）": "16", "total": "17" };

/** 整週約 7 萬列；遠低於此的檔案不是完整的一週，不可取代既有資料 */
export const MIN_WEEK_ROWS = 1000;
/** 每個 INSERT 的列數；D1 單一參數上限 2 MB，5,000 列約 250 KB */
const ROWS_PER_STATEMENT = 5000;

const compactDate = (raw: string): string => {
  const s = raw.trim();
  return /^\d{8}$/.test(s) ? s : /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.replace(/-/g, "") : "";
};
const cells = (line: string) => line.split(",").map(c => c.trim().replace(/^"|"$/g, ""));

export interface ParsedWeek { date: string; rows: HolderRow[]; total: number; skipped: number }

/**
 * 日期以檔案內容為準；呼叫端指定的日期只用來核對。
 * 集保開放資料只有最新一週，指定舊日期時若照指定的日期刪除，會誤刪該週資料。
 */
export function parseTdccCsv(csv: string, requestedDate: string): ParsedWeek {
  const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) throw new Error("CSV 內容為空");
  const first = cells(lines[0]);
  const isHeader = !/^[0-9A-Za-z]{3,8}$/.test(first[0] || "");
  const header = isHeader ? first.map(h => h.toLowerCase()) : [];
  let col = { date: -1, stock: 0, bracket: 1, holders: 2, shares: 3, ratio: 4 };
  if (isHeader) {
    const find = (names: string[], fallback: number) => {
      for (const n of names) { const i = header.findIndex(h => h.includes(n)); if (i >= 0) return i; }
      return fallback;
    };
    col = {
      date: find(["date", "日期", "scadate"], -1), stock: find(["stock_code", "證券代號", "code", "股票"], 0),
      bracket: find(["bracket", "持股", "分級"], 1), holders: find(["holders", "人數"], 2),
      shares: find(["shares", "股數", "單位數"], 3), ratio: find(["ratio", "比例", "佔", "%"], 4),
    };
  } else if (/^\d{8}$/.test(first[0])) col = { date: 0, stock: 1, bracket: 2, holders: 3, shares: 4, ratio: 5 };

  const minCols = Math.max(...Object.values(col)) + 1;
  const int = (s: string) => parseInt((s || "0").replace(/,/g, ""), 10) || 0;
  const rows: HolderRow[] = [];
  const dates = new Set<string>();
  let skipped = 0;
  const data = isHeader ? lines.slice(1) : lines;
  for (const line of data) {
    let r = cells(line);
    // 分級文字本身含逗號（1,000-5,000）時欄數會變多，併回同一欄
    const extra = isHeader ? r.length - header.length : 0;
    if (extra > 0) r = [...r.slice(0, col.bracket), r.slice(col.bracket, col.bracket + extra + 1).join(","), ...r.slice(col.bracket + extra + 1)];
    const code = (r[col.stock] || "").replace(/\s/g, "");
    if (r.length < minCols || !/^[0-9A-Za-z]{3,8}$/.test(code)) { skipped++; continue; }
    if (col.date >= 0) {
      const d = compactDate(r[col.date] || "");
      if (!d) { skipped++; continue; }
      dates.add(d);
    }
    const raw = (r[col.bracket] || "").trim();
    rows.push([code, (BRACKET_LEVEL_MAP[raw.toLowerCase()] || raw).slice(0, 50), int(r[col.holders]), int(r[col.shares]), parseFloat((r[col.ratio] || "0").replace(/,/g, "")) || 0]);
  }
  if (!rows.length) throw new Error("沒有可匯入的資料");
  if (dates.size > 1) throw new Error(`檔案含有多個日期：${[...dates].sort().slice(0, 5).join("、")}`);
  const requested = compactDate(requestedDate);
  if (requestedDate && !requested) throw new Error(`日期格式不正確：${requestedDate}`);
  const date = [...dates][0] || requested;
  if (!date) throw new Error("檔案沒有日期欄，請指定日期");
  if (requested && requested !== date) throw new Error(`檔案是 ${date} 的資料，與指定的 ${requested} 不符，未寫入`);
  return { date, rows, total: data.length, skipped };
}

export const INSERT_WEEK_SQL = `
  INSERT OR REPLACE INTO distributions (stock_code, date, bracket, holders, shares, ratio)
  SELECT json_extract(value, '$[0]'), ?2, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]')
  FROM json_each(?1)`;

/**
 * 寫入一週的資料。replace 時刪除與寫入在同一個 D1 交易內，失敗會整批還原，不會留下空的或不完整的一週。
 * expectedRows 為整份檔案的列數（分批上傳時由呼叫端提供），明顯少於既有資料時拒絕取代。
 */
export async function saveWeek(db: D1Database, date: string, rows: HolderRow[], opts: { replace: boolean; expectedRows: number }): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  if (opts.replace) {
    if (opts.expectedRows < MIN_WEEK_ROWS) throw new Error(`只有 ${opts.expectedRows} 筆，不是完整的一週，未寫入`);
    const existing = await db.prepare("SELECT COUNT(*) AS n FROM distributions WHERE date = ?").bind(date).first<{ n: number }>();
    if (opts.expectedRows < (existing?.n || 0) / 2) throw new Error(`只有 ${opts.expectedRows} 筆，少於既有 ${existing!.n} 筆的一半，未寫入`);
    stmts.push(db.prepare("DELETE FROM distributions WHERE date = ?").bind(date));
  }
  const insert = db.prepare(INSERT_WEEK_SQL);
  for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) stmts.push(insert.bind(JSON.stringify(rows.slice(i, i + ROWS_PER_STATEMENT)), date));
  await db.batch(stmts);
  return rows.length;
}
