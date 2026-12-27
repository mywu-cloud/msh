"""股票名稱、市場與產業的整理與寫入。

寫入的是 stocks 資料表；stock_info 是它的唯讀檢視表，供查詢使用，不能直接寫。
"""
import json

TWSE_API_BASE = "https://openapi.twse.com.tw/v1"
TPEX_API_BASE = "https://www.tpex.org.tw/openapi/v1"

SOURCES = {
    "twse_quotes": f"{TWSE_API_BASE}/exchangeReport/STOCK_DAY_ALL",
    "tpex_quotes": f"{TPEX_API_BASE}/tpex_mainboard_quotes",
    "twse_companies": f"{TWSE_API_BASE}/opendata/t187ap03_L",
    "tpex_companies": f"{TPEX_API_BASE}/mopsfin_t187ap03_O",
}

# 官方產業代碼 → 網站現用的產業名稱（以資料庫既有分類對照，上市與上櫃用字略有不同）
_COMMON = {
    "02": "食品工業", "03": "塑膠工業", "04": "紡織纖維", "05": "電機機械", "06": "電器電纜",
    "10": "鋼鐵工業", "14": "建材營造", "15": "航運業", "16": "觀光餐旅", "20": "其他",
    "22": "生技醫療業", "23": "油電燃氣業", "24": "半導體業", "25": "電腦及週邊設備業", "26": "光電業",
    "27": "通信網路業", "28": "電子零組件業", "29": "電子通路業", "30": "資訊服務業",
}
INDUSTRY = {
    "twse": {**_COMMON, "01": "水泥工業", "08": "玻璃陶瓷", "09": "造紙工業", "11": "橡膠工業", "12": "汽車工業",
             "17": "金融保險", "18": "貿易百貨", "21": "化學工業", "31": "其他電子業", "35": "綠能環保",
             "36": "數位雲端", "37": "運動休閒", "38": "居家生活", "91": "存託憑證"},
    "tpex": {**_COMMON, "17": "金融業", "21": "化學工業", "31": "其他電子類", "32": "文化創意業", "33": "農業科技業",
             "35": "綠能環保類", "36": "數位雲端類", "37": "運動休閒類", "38": "居家生活類"},
}

# 名稱與市場以最新資料為準（公司改名、上櫃轉上市）；產業只補空白，不覆蓋既有分類。
# 內容沒變的列不寫入，changes 即實際異動數。
UPSERT_SQL = """
INSERT INTO stocks (stock_code, stock_name, market, industry, updated_at)
SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), ?2
FROM json_each(?1) WHERE true
ON CONFLICT(stock_code) DO UPDATE SET
  stock_name = excluded.stock_name,
  market = excluded.market,
  industry = CASE WHEN COALESCE(stocks.industry, '') = '' THEN excluded.industry ELSE stocks.industry END,
  updated_at = excluded.updated_at
WHERE stocks.stock_name IS NOT excluded.stock_name
   OR stocks.market IS NOT excluded.market
   OR (COALESCE(stocks.industry, '') = '' AND excluded.industry != '')
"""


def _text(row, key):
    return str(row.get(key) or "").strip()


def build_stocks(twse_quotes, tpex_quotes, twse_companies, tpex_companies):
    """回傳 [代號, 名稱, 市場, 產業]。任一來源為空時只處理其餘來源。"""
    industry = {}
    for r in twse_companies:
        industry["twse", _text(r, "公司代號")] = INDUSTRY["twse"].get(_text(r, "產業別"), "")
    for r in tpex_companies:
        industry["tpex", _text(r, "SecuritiesCompanyCode")] = INDUSTRY["tpex"].get(_text(r, "SecuritiesIndustryCode"), "")
    out = {}
    for market, rows, code_key, name_key in (
        ("tpex", tpex_quotes, "SecuritiesCompanyCode", "CompanyName"),
        ("twse", twse_quotes, "Code", "Name"),
    ):
        for r in rows:
            code, name = _text(r, code_key), _text(r, name_key)
            if len(code) >= 4 and name:
                out[code] = [code, name, market, industry.get((market, code), "")]
    return list(out.values())


def upsert_stocks(post, query_url, headers, stocks, today, chunk=1000):
    """透過 D1 REST API 的 /query 寫入，回傳實際異動筆數；失敗時拋出例外。"""
    changed = 0
    for i in range(0, len(stocks), chunk):
        params = [json.dumps(stocks[i:i + chunk], ensure_ascii=False), today]
        r = post(query_url, headers=headers, json={"sql": UPSERT_SQL, "params": params}, timeout=120)
        try:
            body = r.json()
        except ValueError:
            body = {}
        if r.status_code != 200 or not body.get("success"):
            raise RuntimeError(f"D1 HTTP {r.status_code}: {body.get('errors') or r.text[:200]}")
        changed += sum((x.get("meta") or {}).get("changes", 0) for x in body.get("result") or [])
    return changed
