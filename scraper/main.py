#!/usr/bin/env python3
"""
MSH - Worker Upload Scraper
TDCC CSV -> POST to Worker /api/upload-csv (fast D1 write)
"""

import os
import re
import sys
import json
import hashlib
import time
import logging
import zipfile
import io
from datetime import datetime, timedelta
from pathlib import Path

import requests
from bs4 import BeautifulSoup
import pytz

from stock_info import SOURCES, build_stocks, upsert_stocks

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
log = logging.getLogger(__name__)

TW_TZ = pytz.timezone("Asia/Taipei")
TDCC_BASE = "https://www.tdcc.com.tw"
TDCC_QUERY_URL = "https://www.tdcc.com.tw/portal/zh/smWeb/qryStock"
WORKER_UPLOAD_URL = "https://msh-api.tw-mywu.workers.dev/api/upload-csv"

# 寫入金鑰由共用密鑰衍生，不傳送密鑰本身（backend/src/auth.ts）
RELAY_KEY = hashlib.sha256(f"msh-price-relay:{os.environ.get('FINMIND_TOKEN', '')}".encode()).hexdigest()

CF_ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
CF_API_TOKEN = os.environ.get("CLOUDFLARE_API_TOKEN", "")
CF_D1_DB_ID = os.environ.get("CLOUDFLARE_D1_DATABASE_ID", "")

DATA_DIR = Path(__file__).parent.parent / "data"
DATA_DIR.mkdir(exist_ok=True)


def tw_now():
    return datetime.now(TW_TZ)


def get_session():
    s = requests.Session()
    s.headers.update({
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        "Referer": TDCC_BASE,
    })
    return s


class TDCCScraper:
    def __init__(self):
        self.session = get_session()

    def fetch_available_dates(self):
        try:
            resp = self.session.get(TDCC_QUERY_URL, timeout=30)
            resp.raise_for_status()
            soup = BeautifulSoup(resp.text, "lxml")
            sel = soup.find("select", {"id": "scaDate"}) or soup.find("select", {"name": "scaDate"})
            if not sel:
                return []
            dates = [o.get("value", "").strip() for o in sel.find_all("option") if o.get("value")]
            log.info(f"可用日期: {len(dates)} 筆, 最新: {dates[0] if dates else 'N/A'}")
            return dates
        except Exception as e:
            log.error(f"fetch_available_dates error: {e}")
            return []

    def download_csv_raw(self, date_str):
        try:
            url = "https://opendata.tdcc.com.tw/getOD.ashx?id=1-5"
            resp = self.session.get(url, timeout=120, allow_redirects=True)
            resp.raise_for_status()
            if len(resp.content) > 2 and resp.content[:2] == b'PK':
                log.info("收到 ZIP，解壓中...")
                return self._unzip(resp.content)
            log.info(f"收到 CSV {len(resp.content)} bytes")
            return resp.content
        except Exception as e:
            log.error(f"download_csv_raw error: {e}")
            return b""

    def _unzip(self, data):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                csvs = [n for n in z.namelist() if n.lower().endswith('.csv')]
                if not csvs:
                    return b""
                with z.open(csvs[0]) as f:
                    content = f.read()
                log.info(f"解壓: {csvs[0]}, {len(content)} bytes")
                return content
        except Exception as e:
            log.error(f"_unzip error: {e}")
            return b""


class WorkerUploader:
    def upload_csv(self, csv_bytes, date_str, filename="data.csv"):
        try:
            csv_text = None
            for enc in ["utf-8", "big5", "cp950"]:
                try:
                    csv_text = csv_bytes.decode(enc)
                    break
                except Exception:
                    pass
            if csv_text is None:
                log.error("無法解碼 CSV")
                return False
            log.info(f"上傳 {len(csv_text)} 字元到 Worker, date={date_str}")
            files = {'file': (filename, csv_text.encode('utf-8'), 'text/csv')}
            for attempt in range(3):
                resp = requests.post(WORKER_UPLOAD_URL, files=files, data={'date': date_str},
                                     headers={'X-Relay-Key': RELAY_KEY}, timeout=300)
                if resp.status_code < 500:
                    break
                log.warning(f"Worker HTTP {resp.status_code}，重試 {attempt + 1}/3")
                time.sleep(20)
            if resp.status_code != 200:
                log.error(f"Worker HTTP {resp.status_code}: {resp.text[:300]}")
                return False
            result = resp.json()
            log.info(f"Worker 結果: {result.get('message', result)}")
            return result.get('success', False) or result.get('inserted', 0) > 0
        except Exception as e:
            log.error(f"upload_csv error: {e}")
            return False


class StockInfoFetcher:
    def __init__(self):
        self.session = get_session()

    def _fetch_json(self, url):
        try:
            r = self.session.get(url, timeout=30)
            r.raise_for_status()
            txt = r.text.strip()
            if not txt or txt[0] not in '[{':
                log.warning(f"非 JSON: {txt[:80]}")
                return []
            return r.json() if isinstance(r.json(), list) else []
        except Exception as e:
            log.error(f"fetch error {url}: {e}")
            return []

    def fetch_all(self):
        data = {}
        for name, url in SOURCES.items():
            data[name] = self._fetch_json(url)
            log.info(f"{name}: {len(data[name])} 筆")
            if not data[name]:
                print(f"::warning::股票名單來源 {name} 沒有資料")
        return data


def save_json(data, filename):
    p = DATA_DIR / filename
    with open(p, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    log.info(f"JSON: {p}")


def main():
    log.info("=" * 60)
    log.info("MSH 爬蟲啟動")
    log.info(f"執行時間: {tw_now().strftime('%Y-%m-%d %H:%M:%S %Z')}")
    log.info("=" * 60)

    tdcc = TDCCScraper()
    uploader = WorkerUploader()
    info_fetcher = StockInfoFetcher()

    d1_available = CF_ACCOUNT_ID and CF_API_TOKEN and CF_D1_DB_ID

    dates = tdcc.fetch_available_dates()
    if not dates:
        today = tw_now().date()
        last_sat = today - timedelta(days=(today.weekday() - 5) % 7)
        dates = [(last_sat - timedelta(weeks=i)).strftime("%Y%m%d") for i in range(4)]

    env_dates = os.environ.get("SCRAPE_DATES", "").strip()
    if env_dates:
        target_dates = [d.strip() for d in env_dates.split(",") if d.strip()]
    else:
        target_dates = dates[:1]
    log.info(f"目標日期: {target_dates}")

    success_dates = []
    for date_str in target_dates:
        log.info(f"\n處理: {date_str}")
        csv_bytes = tdcc.download_csv_raw(date_str)
        if not csv_bytes:
            continue
        # 開放資料只有最新一週。日期以檔案內容為準；人工指定時才用來核對，不符則由 Worker 拒絕
        found = re.search(rb"^(\d{8}),", csv_bytes, re.M)
        if found and not env_dates:
            date_str = found.group(1).decode()
        ok = uploader.upload_csv(csv_bytes, date_str, f"TDCC_{date_str}.csv")
        if ok:
            success_dates.append(date_str)
            csv_path = DATA_DIR / f"TDCC_{date_str}.csv"
            csv_path.write_bytes(csv_bytes)
            save_json({"date": date_str, "bytes": len(csv_bytes), "ok": True}, f"log_{date_str}.json")
        time.sleep(2)

    log.info(f"\n完成: {len(success_dates)}/{len(target_dates)} 成功")

    # 股票名稱、市場、產業。失敗不影響股權資料，只發出警告
    if d1_available:
        try:
            stocks = build_stocks(**info_fetcher.fetch_all())
            url = f"https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/d1/database/{CF_D1_DB_ID}/query"
            headers = {"Authorization": f"Bearer {CF_API_TOKEN}"}
            changed = upsert_stocks(requests.post, url, headers, stocks, tw_now().strftime("%Y-%m-%d"))
            log.info(f"股票名單: {len(stocks)} 檔，異動 {changed} 筆")
        except Exception as e:
            print(f"::warning::股票名單更新失敗：{e}")

    log.info("\n" + "=" * 60)
    log.info("MSH 爬蟲執行完成")
    log.info("=" * 60)
    # 交給下一個工作儲存選股快照
    if success_dates and os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"date={max(success_dates)}\n")
    # 有任何一週沒寫入就讓工作顯示失敗，才會收到通知
    return 0 if len(success_dates) == len(target_dates) else 1


if __name__ == "__main__":
    sys.exit(main())
