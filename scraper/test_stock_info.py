"""python -m unittest discover -s scraper"""
import re
import sqlite3
import unittest
from pathlib import Path

from stock_info import build_stocks, upsert_stocks

SCHEMA = (Path(__file__).parent.parent / "backend/schema.sql").read_text(encoding="utf-8")
CREATE = "".join(re.findall(r"CREATE (?:TABLE IF NOT EXISTS stocks|VIEW IF NOT EXISTS stock_info)\b.*?;", SCHEMA, re.S))


class Response:
    def __init__(self, status, body):
        self.status_code, self._body, self.text = status, body, str(body)

    def json(self):
        if self._body is None:
            raise ValueError
        return self._body


class StockInfoTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(CREATE)
        self.db.executemany("INSERT INTO stocks (stock_code, stock_name, market, industry) VALUES (?,?,?,?)", [
            ("1721", "三晃", "twse", "化學生技醫療"), ("2330", "台積電", "twse", "半導體業"), ("9999", "已下市股", "twse", "已下市"),
            ("3718", None, None, None),
        ])
        self.urls = []

    def post(self, url, headers, json, timeout):
        self.urls.append(url)
        cur = self.db.execute(json["sql"], json["params"])
        return Response(200, {"success": True, "result": [{"meta": {"changes": cur.rowcount}}]})

    def rows(self):
        return {r[0]: r[1:] for r in self.db.execute("SELECT stock_code, stock_name, market, industry FROM stock_info")}

    def test_build_and_upsert(self):
        stocks = build_stocks(
            [{"Code": "2330", "Name": "台積電"}, {"Code": "1721", "Name": "國慶科技"}, {"Code": "7874", "Name": "禾碩康-KY"}],
            [{"SecuritiesCompanyCode": "3718", "CompanyName": "中光電投控"}, {"SecuritiesCompanyCode": "00411A", "CompanyName": "某ETF"}],
            [{"公司代號": "7874", "產業別": "20"}, {"公司代號": "1721", "產業別": "21"}, {"公司代號": "2330", "產業別": "24"}],
            [{"SecuritiesCompanyCode": "3718", "SecuritiesIndustryCode": "26"}],
        )
        self.assertEqual(upsert_stocks(self.post, "x/query", {}, stocks, "2026-12-27", chunk=2), 4)
        rows = self.rows()
        self.assertEqual(rows["7874"], ("禾碩康-KY", "twse", "其他"))
        self.assertEqual(rows["3718"], ("中光電投控", "tpex", "光電業"))
        self.assertEqual(rows["1721"], ("國慶科技", "twse", "化學生技醫療"))  # 改名更新，既有產業保留
        self.assertEqual(rows["2330"], ("台積電", "twse", "半導體業"))
        self.assertEqual(rows["00411A"], ("某ETF", "tpex", ""))
        self.assertEqual(rows["9999"], ("已下市股", "twse", "已下市"))  # 不在名單內的不動
        self.assertEqual(upsert_stocks(self.post, "x/query", {}, stocks, "2027-01-02"), 0)  # 重跑無異動
        self.assertTrue(all(u.endswith("/query") for u in self.urls))

    def test_source_failure(self):
        self.assertEqual(build_stocks([], [], [], []), [])
        self.assertEqual(build_stocks([{"Code": "2330", "Name": "台積電"}], [], [], []), [["2330", "台積電", "twse", ""]])

    def test_d1_error_is_raised(self):
        for resp in (Response(404, None), Response(200, {"success": False, "errors": ["no such column"]})):
            with self.assertRaises(RuntimeError):
                upsert_stocks(lambda *a, **k: resp, "u", {}, [["1", "a", "twse", ""]], "d")


if __name__ == "__main__":
    unittest.main()
