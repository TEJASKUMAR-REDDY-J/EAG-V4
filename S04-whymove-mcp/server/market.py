"""Internet side: daily prices (Yahoo Finance chart data) and news headlines (Google News RSS). No keys needed."""
import hashlib
import json
import math
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

from fastmcp.exceptions import ToolError


class Problem(ToolError):
    """An error written for the model: what went wrong, and what to do next."""

    def __init__(self, what: str, next_step: str):
        super().__init__(f"{what} What to do next: {next_step}")


MAX_BYTES = 5_000_000
TICKER_HELP = "use a Yahoo Finance ticker, not a company name: Tesla = TSLA, Infosys on NSE = INFY.NS, Reliance on BSE = RELIANCE.BO, Bitcoin = BTC-USD, Nifty 50 = ^NSEI."


def fetch(url: str, what: str) -> tuple[int, bytes]:
    """GET with a time limit, a size limit and one retry. Tests replace this function, so they never use the network."""
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=12) as r:
                return r.status, r.read(MAX_BYTES)
        except urllib.error.HTTPError as e:
            if e.code < 500 or attempt == 2:
                return e.code, e.read(MAX_BYTES)
        except OSError:  # offline, DNS failure, timeout
            if attempt == 2:
                raise Problem(f"Could not reach {what}.", "try once more. If it fails again, tell the user their internet connection or that service is down; do not guess the data.")
        time.sleep(0.6)
    raise AssertionError("unreachable")


# ---------- prices ----------
_cache: dict[str, tuple[float, dict]] = {}


def prices(symbol: str, days: int) -> dict:
    sym = symbol.strip().upper()
    if not re.fullmatch(r"[A-Z0-9^][A-Z0-9.^=&-]{0,19}", sym):
        raise Problem(f'"{symbol[:40]}" is not a ticker.', TICKER_HELP)
    hit = _cache.get(sym)
    if not hit or time.time() - hit[0] > 300 or hit[1]["days"] < days:
        now = int(time.time())
        # 10 extra days, so the first day shown has a previous close to compare with
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?period1={now - (days + 10) * 86400}&period2={now}&interval=1d"
        status, body = fetch(url, "the price service")
        if status == 429:
            raise Problem("The price service is busy (429).", "wait a little and try once more, or tell the user prices are unavailable right now.")
        try:
            r = json.loads(body)["chart"]["result"][0]
            meta, quote = r["meta"], r["indicators"]["quote"][0]
        except (ValueError, KeyError, TypeError, IndexError):
            if status >= 500:
                raise Problem(f"The price service failed ({status}).", "try once more, or tell the user prices are unavailable right now.")
            raise Problem(f'No price data for "{sym}".', TICKER_HELP)
        tz = timezone(timedelta(seconds=meta.get("gmtoffset") or 0))  # the exchange's own calendar day
        closes: dict[str, float] = {}
        for t, c in zip(r.get("timestamp") or [], quote.get("close") or []):
            if isinstance(c, (int, float)) and math.isfinite(c) and c > 0:
                closes[datetime.fromtimestamp(t, tz).date().isoformat()] = float(c)
        rows, prev = [], None
        for d in sorted(closes):
            c = closes[d]
            rows.append({"date": d, "close": round(c, 2 if c >= 1 else 6), "change_pct": round((c / prev - 1) * 100, 2) if prev else None})
            prev = c
        hit = (time.time(), {"symbol": meta.get("symbol") or sym, "name": str(meta.get("longName") or meta.get("shortName") or sym)[:80], "currency": meta.get("currency") or "", "days": days, "rows": rows})
        if len(_cache) > 200:
            _cache.clear()
        _cache[sym] = hit
    data = hit[1]
    start = (date.today() - timedelta(days=days)).isoformat()
    rows = [x for x in data["rows"] if x["date"] >= start]
    if not rows:
        raise Problem(f"{sym} has no trading days in the last {days} days.", "ask for more days; the market may have been closed, or the stock may no longer trade.")
    return {**data, "days": days, "rows": rows}


def biggest_moves(rows: list[dict], n: int = 5) -> list[dict]:
    return sorted((r for r in rows if r["change_pct"] is not None), key=lambda r: -abs(r["change_pct"]))[:n]


# ---------- news ----------
def parse_date(text: str, field: str) -> date:
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            raise ValueError
        return date.fromisoformat(text)
    except ValueError:
        raise Problem(f'{field} "{text[:40]}" is not a valid date.', "write dates as YYYY-MM-DD, for example 2026-12-01.")


def news(query: str, first: date, last: date, limit: int) -> list[dict]:
    q = f"{query} after:{first - timedelta(days=1)} before:{last + timedelta(days=1)}"
    status, body = fetch("https://news.google.com/rss/search?" + urllib.parse.urlencode({"q": q, "hl": "en-US", "gl": "US", "ceid": "US:en"}), "the news service")
    if status != 200:
        raise Problem(f"The news service answered {status}.", "try once more, or continue without news and say so.")
    try:
        items = list(ET.fromstring(body).iter("item"))
    except ET.ParseError:
        raise Problem("The news service sent something unreadable.", "try once more, or continue without news and say so.")
    out, seen, per_day = [], set(), {}
    for it in items:
        source, url = (it.findtext("source") or "").strip(), (it.findtext("link") or "").strip()
        title = (it.findtext("title") or "").strip().removesuffix(f" - {source}")
        try:
            day = parsedate_to_datetime(it.findtext("pubDate") or "").astimezone(timezone.utc).date()
        except (ValueError, TypeError):
            continue
        if not title or title in seen or not first <= day <= last or not re.match(r"https?://", url) or per_day.get(day, 0) >= 3:
            continue
        seen.add(title)
        per_day[day] = per_day.get(day, 0) + 1
        out.append({"id": "n" + hashlib.sha256(url.encode()).hexdigest()[:8], "date": day.isoformat(), "title": title[:300], "source": source[:80], "url": url})
        if len(out) >= limit:
            break
    return sorted(out, key=lambda a: a["date"])
