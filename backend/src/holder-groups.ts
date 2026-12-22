/**
 * 持股分組的唯一定義，後端（Worker）與前端（Next.js）共用。
 * 請勿在其他檔案另寫分級門檻；要調整口徑時只改這裡，並同步更新 KV 快取 key 版本。
 *
 * TDCC 股權分散表分級（1 張 = 1,000 股）：
 *    1～3   小股東     10 張以下
 *    4～9   中股東     超過 10 張～100 張
 *   10～11  中實戶     超過 100 張～400 張
 *   12～15  大股東     超過 400 張（其中 15 = 千張大戶，超過 1,000 張）
 *   16      差異數調整  不屬於任何持股分組
 *   17      合計       不屬於任何持股分組
 */

export const HOLDER_GROUPS = {
  small: { from: 1, to: 3 },
  mid: { from: 4, to: 9 },
  upper: { from: 10, to: 11 },
  big: { from: 12, to: 15 },
} as const;

export type HolderGroup = keyof typeof HOLDER_GROUPS;

export const MEGA_BRACKET = 15;
export const ADJUSTMENT_BRACKET = 16;
export const TOTAL_BRACKET = 17;

export interface BracketLike {
  bracket: string | number;
  ratio: number;
  shares: number;
  holders: number;
}

interface BracketRange { from: number; to: number }

/** 四捨五入到小數兩位（持股比與週增減的統一精度）。 */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * 持股比（%）。
 * 優先用「該組股數 ÷ 合計股數」：TDCC 的比率欄只有兩位小數，逐級相加會累積捨入誤差
 * （例：2330 於 20261218，比率相加為 86.81，以股數計算為 86.82）。
 * 沒有合計股數的舊 backfill 週才退回比率相加。
 * 該組沒有任何資料列時回傳 null，代表「無資料」，不可當成 0。
 */
export function holderRatio(rowCount: number, shares: number, ratioSum: number, totalShares: number): number | null {
  if (!rowCount) return null;
  if (totalShares > 0) return round2((shares / totalShares) * 100);
  return ratioSum > 0 ? round2(ratioSum) : null;
}

/** 兩週持股比的差（百分點）；任一週無資料就是 null，不可當成 0。 */
export function ratioChange(curr: number | null | undefined, prev: number | null | undefined): number | null {
  if (curr == null || prev == null) return null;
  return round2(curr - prev);
}

function rowsIn(rows: BracketLike[], range: BracketRange): BracketLike[] {
  return rows.filter(r => { const n = Number(r.bracket); return n >= range.from && n <= range.to; });
}

function ratioOf(rows: BracketLike[], range: BracketRange): number | null {
  const hit = rowsIn(rows, range);
  const totalShares = rowsIn(rows, { from: TOTAL_BRACKET, to: TOTAL_BRACKET })[0]?.shares || 0;
  return holderRatio(
    hit.length,
    hit.reduce((s, r) => s + (r.shares || 0), 0),
    hit.reduce((s, r) => s + (r.ratio || 0), 0),
    totalShares,
  );
}

export interface WeekHolderSummary {
  small: number | null;
  mid: number | null;
  upper: number | null;
  big: number | null;
  mega: number | null;
  adjustment: number | null;
}

/**
 * 由單一股票、單一週的分級資料算出各組持股比。
 * 舊 backfill 的部分週只有分級 10 與 17，且分級 10 放的是整包大戶比率，並非真正的
 * 100～200 張；因此沒有分級 12～15 的週，所有分組一律視為無資料（null）。
 */
export function summarizeWeek(rows: BracketLike[]): WeekHolderSummary {
  const big = ratioOf(rows, HOLDER_GROUPS.big);
  if (big === null) return { small: null, mid: null, upper: null, big: null, mega: null, adjustment: null };
  return {
    small: ratioOf(rows, HOLDER_GROUPS.small),
    mid: ratioOf(rows, HOLDER_GROUPS.mid),
    upper: ratioOf(rows, HOLDER_GROUPS.upper),
    big,
    mega: ratioOf(rows, { from: MEGA_BRACKET, to: MEGA_BRACKET }),
    adjustment: ratioOf(rows, { from: ADJUSTMENT_BRACKET, to: ADJUSTMENT_BRACKET }),
  };
}

// ─── SQL（全市場彙總用；與上面的 TS 版本同一口徑） ──────────────────────────

export interface BigHolderSqlRow {
  big_rows: number; big_shares: number; big_ratio_sum: number;
  mega_rows: number; mega_shares: number; mega_ratio_sum: number;
  total_holders: number; total_shares: number;
  has_data: number;
}

/** GROUP BY stock_code, date 查詢用的彙總欄位；alias 為股權分散表別名。 */
export function bigHolderColumns(alias: string): string {
  const b = `CAST(${alias}.bracket AS INTEGER)`;
  const agg = (prefix: string, r: BracketRange) => {
    const cond = `${b} BETWEEN ${r.from} AND ${r.to}`;
    return `SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END) as ${prefix}_rows,
        SUM(CASE WHEN ${cond} THEN ${alias}.shares ELSE 0 END) as ${prefix}_shares,
        SUM(CASE WHEN ${cond} THEN ${alias}.ratio ELSE 0 END) as ${prefix}_ratio_sum`;
  };
  return `${agg("big", HOLDER_GROUPS.big)},
        ${agg("mega", { from: MEGA_BRACKET, to: MEGA_BRACKET })},
        SUM(CASE WHEN ${b} = ${TOTAL_BRACKET} THEN ${alias}.holders ELSE 0 END) as total_holders,
        SUM(CASE WHEN ${b} = ${TOTAL_BRACKET} THEN ${alias}.shares ELSE 0 END) as total_shares,
        MAX(CASE WHEN ${alias}.ratio > 0 OR ${alias}.shares > 0 THEN 1 ELSE 0 END) as has_data`;
}

export function bigHolderRatio(row: BigHolderSqlRow): number | null {
  return holderRatio(row.big_rows, row.big_shares, row.big_ratio_sum, row.total_shares);
}

export function megaHolderRatio(row: BigHolderSqlRow): number | null {
  // 該週沒有完整的 12～15 級資料時，千張大戶同樣視為無資料
  if (bigHolderRatio(row) === null) return null;
  return holderRatio(row.mega_rows, row.mega_shares, row.mega_ratio_sum, row.total_shares);
}
