-- screener_snapshots 新增 score_version
--   1 = 舊制：大股東 >100 張口徑、連增週數無上限（既有資料一律視為 v1）
--   2 = 新制：大股東 >400 張口徑、只看近 6 週（total_change 為 6 週累計；v1 為 12 週累計）
--
-- 只新增欄位，不改寫也不刪除任何既有資料；既有列由 DEFAULT 讀為 1。
-- 舊版 Worker 的 INSERT 有列出欄位名稱，執行後仍可正常寫入（會記為 1），
-- 因此必須在部署新版 Worker「之前」執行。只能執行一次，重跑會因欄位已存在而失敗（無副作用）。
--
-- cd backend && npx wrangler d1 execute msh-stock-db --remote --file=migrations/0001_screener_snapshots_score_version.sql
ALTER TABLE screener_snapshots ADD COLUMN score_version INTEGER NOT NULL DEFAULT 1;
