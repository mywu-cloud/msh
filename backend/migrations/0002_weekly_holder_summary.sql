-- 每週大股東彙總：讓排行查詢讀小表，不必每次加總原始分級資料
--
-- 只新增兩張表，不改寫也不刪除任何既有資料。可重複執行。
-- 部署前或部署後執行都可以；執行前新版 Worker 會自動退回原本的查詢方式。
-- 彙總內容由 Worker 在第一次查詢時自動產生。
--
-- cd backend && npx wrangler d1 execute msh-stock-db --remote --file=migrations/0002_weekly_holder_summary.sql

CREATE TABLE IF NOT EXISTS weekly_holder_summary (
  date           TEXT    NOT NULL,
  stock_code     TEXT    NOT NULL,
  big_rows       INTEGER NOT NULL,
  big_shares     INTEGER NOT NULL,
  big_ratio_sum  REAL    NOT NULL,
  mega_rows      INTEGER NOT NULL,
  mega_shares    INTEGER NOT NULL,
  mega_ratio_sum REAL    NOT NULL,
  total_holders  INTEGER NOT NULL,
  total_shares   INTEGER NOT NULL,
  has_data       INTEGER NOT NULL,
  PRIMARY KEY (date, stock_code)
) WITHOUT ROWID;

-- version：原始資料每次變更 +1；built_version < version 表示彙總已過期
CREATE TABLE IF NOT EXISTS holder_weeks (
  date            TEXT    PRIMARY KEY,
  version         INTEGER NOT NULL DEFAULT 1,
  built_version   INTEGER NOT NULL DEFAULT 0,
  summary_version INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

INSERT OR IGNORE INTO holder_weeks (date) SELECT DISTINCT date FROM holder_distribution;
