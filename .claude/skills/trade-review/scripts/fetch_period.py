#!/usr/bin/env python3
"""Pull one review period of trades and journal text from the DefCoin One API.

Read-only: GET requests only. Reads TRADE_API_BASE and TRADE_API_KEY from the
environment and never prints the key. Writes one JSON file for the review.
"""

from __future__ import annotations

import argparse
import calendar
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
PAGE_SIZE = 500
HOLD_BUCKETS = [(5, "<5m"), (30, "5-30m"), (120, "30m-2h"), (720, "2-12h"), (10**9, ">12h")]


def fail(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    sys.exit(1)


class Api:
    def __init__(self, base: str, key: str) -> None:
        self.base = base.rstrip("/")
        self.key = key

    def get(self, path: str, params: list[tuple[str, str]] | None = None) -> object:
        url = self.base + path
        if params:
            url += "?" + urllib.parse.urlencode(params)
        request = urllib.request.Request(
            url, headers={"Authorization": f"Bearer {self.key}", "Accept": "application/json"}
        )
        last = ""
        for attempt in range(3):
            try:
                with urllib.request.urlopen(request, timeout=30) as response:  # noqa: S310
                    return json.load(response)
            except urllib.error.HTTPError as err:
                if err.code in (502, 503, 504) and attempt < 2:
                    time.sleep(1 + attempt)
                    continue
                if err.code == 401:
                    fail("401 from the API: TRADE_API_KEY is wrong or revoked")
                last = f"{err.code} on GET {path}"
                break
            except urllib.error.URLError as err:
                last = f"{err.reason} on GET {path}"
                time.sleep(1 + attempt)
        fail(last)
        return {}


def dec(value: object) -> Decimal | None:
    if value is None:
        return None
    try:
        return Decimal(str(value))
    except InvalidOperation:
        return None


def num(value: Decimal | None, places: int = 4) -> str | None:
    if value is None:
        return None
    return format(value.quantize(Decimal(1).scaleb(-places)).normalize(), "f")


def add_months(day: date, months: int) -> date:
    index = day.year * 12 + day.month - 1 + months
    year, month = divmod(index, 12)
    return date(year, month + 1, min(day.day, calendar.monthrange(year, month + 1)[1]))


def resolve_period(args: argparse.Namespace) -> tuple[date, date, str]:
    today = datetime.now(ET).date()
    if args.start or args.end:
        if not (args.start and args.end):
            fail("--from and --to go together")
        return date.fromisoformat(args.start), date.fromisoformat(args.end), "custom"
    period = (args.period or "1w").lower()
    if match := re.fullmatch(r"(\d+)([dwm])", period):
        count, unit = int(match[1]), match[2]
        if count < 1:
            fail("period must be at least 1")
        if unit == "d":
            return today - timedelta(days=count - 1), today, f"last {count} day(s)"
        if unit == "w":
            return today - timedelta(days=7 * count - 1), today, f"last {count} week(s)"
        return add_months(today, -count) + timedelta(days=1), today, f"last {count} month(s)"
    monday = today - timedelta(days=today.weekday())
    first = today.replace(day=1)
    named = {
        "this-week": (monday, today),
        "last-week": (monday - timedelta(days=7), monday - timedelta(days=1)),
        "this-month": (first, today),
        "last-month": (add_months(first, -1), first - timedelta(days=1)),
        "ytd": (date(today.year, 1, 1), today),
    }
    if period not in named:
        fail(f"unknown --period {period!r}; use Nd, Nw, Nm, this-week, last-week, this-month, "
             "last-month, ytd, or --from/--to")
    return (*named[period], period)


def fetch_trades(api: Api, params: list[tuple[str, str]]) -> list[dict]:
    items: list[dict] = []
    page = 1
    while True:
        data = api.get("/trades", [*params, ("page", str(page)), ("page_size", str(PAGE_SIZE))])
        items.extend(data["items"])  # type: ignore[index]
        if len(items) >= data["total"] or not data["items"]:  # type: ignore[index]
            return items
        page += 1


def to_et(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(ET)


def stamp(value: datetime | None) -> str | None:
    return value.strftime("%Y-%m-%d %H:%M ET") if value else None


def light_trade(row: dict) -> dict:
    closed = to_et(row["closed_at"])
    return {
        "id": row["id"],
        "asset": row["instrument"]["base_asset"],
        "direction": row["direction"],
        "closed_et": stamp(closed),
        "net_pnl": row["net_pnl"],
        "r_multiple": row["r_multiple"],
        "outcome": row["outcome"],
        "strategy": row["strategy"],
        "mistakes": row["mistakes"],
        "went_well": row["went_well"],
    }


def full_trade(row: dict, detail: dict) -> dict:
    opened, closed = to_et(row["opened_at"]), to_et(row["closed_at"])
    journal = detail["journal"]
    overrides = sorted(
        name
        for name in (
            "stop_loss", "take_profit", "net_pnl", "pnl_pct", "return_on_margin_pct",
            "return_on_equity_pct", "r_multiple", "expected_rr",
        )
        if journal.get(name) is not None
    )
    if journal.get("force_breakeven"):
        overrides.append("force_breakeven")
    seconds = row["duration_seconds"]
    return {
        "id": row["id"],
        "asset": row["instrument"]["base_asset"],
        "contract_type": row["instrument"]["contract_type"],
        "connection": row["connection"]["nickname"],
        "direction": row["direction"],
        "close_reason": row["close_reason"],
        "opened_et": stamp(opened),
        "closed_et": stamp(closed),
        "closed_date": closed.strftime("%Y-%m-%d") if closed else None,
        "closed_weekday": closed.strftime("%a") if closed else None,
        "closed_hour_et": closed.hour if closed else None,
        "hold_minutes": round(seconds / 60, 1) if seconds is not None else None,
        "size": row["size"],
        "notional": detail["open_value"],
        "open_price": row["open_price"],
        "close_price": row["close_price"],
        "stop_loss": row["stop_loss"],
        "take_profit": row["take_profit"],
        "stop_loss_source": row["sources"]["stop_loss"],
        "take_profit_source": row["sources"]["take_profit"],
        "initial_risk": row["initial_risk"],
        "expected_rr": row["expected_rr"],
        "r_multiple": row["r_multiple"],
        "r_source": row["sources"]["r_multiple"],
        "gross_pnl": row["gross_pnl"],
        "fees": row["fees"],
        "funding": row["funding"],
        "net_pnl": row["net_pnl"],
        "outcome": row["outcome"],
        "manual_overrides": overrides,
        "review_flags": row["review_flags"],
        "strategy": row["strategy"],
        "mistakes": row["mistakes"],
        "went_well": row["went_well"],
        "notes_md": journal["notes_md"],
        "journal_updated_et": stamp(to_et(journal["updated_at"])),
        "image_count": len(detail["images"]),
        "fill_count": len(detail["fills"]),
        "_opened": opened,
        "_closed": closed,
    }


def add_sequence_fields(trades: list[dict]) -> None:
    """Gaps, size changes and drawdown in closing order, to spot tilt and overtrading."""
    ordered = sorted(trades, key=lambda t: t["_opened"])
    previous: dict | None = None
    for trade in ordered:
        trade["prev_outcome"] = previous["outcome"] if previous else None
        trade["minutes_since_prev_close"] = None
        trade["notional_vs_prev"] = None
        trade["same_asset_as_prev"] = None
        if previous and previous["_closed"]:
            gap = (trade["_opened"] - previous["_closed"]).total_seconds() / 60
            trade["minutes_since_prev_close"] = round(gap, 1)
            trade["same_asset_as_prev"] = previous["asset"] == trade["asset"]
            now, before = dec(trade["notional"]), dec(previous["notional"])
            if now is not None and before:
                trade["notional_vs_prev"] = num(now / before, 2)
        previous = trade


class Bucket:
    def __init__(self) -> None:
        self.count = self.wins = self.losses = self.breakevens = self.missing_r = 0
        self.net = Decimal(0)
        self.r = Decimal(0)
        self.has_r = False

    def add(self, trade: dict) -> None:
        self.count += 1
        outcome = trade["outcome"]
        self.wins += outcome == "win"
        self.losses += outcome == "loss"
        self.breakevens += outcome == "breakeven"
        if (net := dec(trade["net_pnl"])) is not None:
            self.net += net
        if (r := dec(trade["r_multiple"])) is not None:
            self.r += r
            self.has_r = True
        else:
            self.missing_r += 1

    def out(self) -> dict:
        decided = self.wins + self.losses
        return {
            "trades": self.count,
            "wins": self.wins,
            "losses": self.losses,
            "breakevens": self.breakevens,
            "win_rate_pct": num(Decimal(self.wins) * 100 / decided, 1) if decided else None,
            "net_pnl": num(self.net, 2),
            "total_r": num(self.r, 2) if self.has_r else None,
            "missing_r": self.missing_r,
        }


def group(trades: list[dict], key) -> dict:
    buckets: dict[str, Bucket] = defaultdict(Bucket)
    for trade in trades:
        buckets[str(key(trade) or "(none)")].add(trade)
    return {name: bucket.out() for name, bucket in sorted(buckets.items())}


def hold_bucket(trade: dict) -> str | None:
    minutes = trade["hold_minutes"]
    if minutes is None:
        return None
    return next(label for limit, label in HOLD_BUCKETS if minutes < limit)


def run_stats(trades: list[dict]) -> dict:
    ordered = sorted((t for t in trades if t["_closed"]), key=lambda t: t["_closed"])
    running = peak = drawdown = Decimal(0)
    streak = longest = 0
    for trade in ordered:
        running += dec(trade["net_pnl"]) or Decimal(0)
        peak = max(peak, running)
        drawdown = max(drawdown, peak - running)
        streak = streak + 1 if trade["outcome"] == "loss" else 0
        longest = max(longest, streak)
    per_day: dict[str, int] = defaultdict(int)
    for trade in ordered:
        per_day[trade["closed_date"]] += 1
    return {
        "max_drawdown_usd": num(drawdown, 2),
        "longest_loss_streak": longest,
        "trades_per_day": dict(sorted(per_day.items())),
        "fees_total": num(sum((dec(t["fees"]) or Decimal(0) for t in trades), Decimal(0)), 4),
    }


def quality(trades: list[dict]) -> dict:
    def blank(value: str | None) -> bool:
        return not (value or "").strip()

    return {
        "closed_trades": len(trades),
        "no_strategy": sum(blank(t["strategy"]) for t in trades),
        "no_mistakes_text": sum(blank(t["mistakes"]) for t in trades),
        "no_went_well_text": sum(blank(t["went_well"]) for t in trades),
        "no_notes": sum(blank(t["notes_md"]) for t in trades),
        "no_stop_loss": sum(t["stop_loss"] is None for t in trades),
        "estimated_stop_loss": sum(t["stop_loss_source"] == "estimated" for t in trades),
        "missing_r": sum(t["r_multiple"] is None for t in trades),
        "with_review_flags": sum(bool(t["review_flags"]) for t in trades),
        "with_result_overrides": sum(
            bool(set(t["manual_overrides"]) - {"stop_loss", "take_profit", "expected_rr"})
            for t in trades
        ),
        "with_screenshots": sum(t["image_count"] > 0 for t in trades),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--period", help="Nd, Nw, Nm, this-week, last-week, this-month, "
                        "last-month, ytd (default 1w)")
    parser.add_argument("--from", dest="start", help="YYYY-MM-DD, ET, inclusive")
    parser.add_argument("--to", dest="end", help="YYYY-MM-DD, ET, inclusive")
    parser.add_argument("--no-prior", action="store_true", help="skip the previous period")
    parser.add_argument("--out", help="write JSON here instead of stdout")
    args = parser.parse_args()

    base, key = os.environ.get("TRADE_API_BASE"), os.environ.get("TRADE_API_KEY")
    if not base or not key:
        fail("TRADE_API_BASE and TRADE_API_KEY must be set (see .claude/settings.local.json)")

    start, end, label = resolve_period(args)
    if end < start:
        fail("--to is before --from")
    days = (end - start).days + 1
    api = Api(base, key)
    window = [("from_date", start.isoformat()), ("to_date", end.isoformat())]

    rows = [r for r in fetch_trades(api, [("status", "closed"), *window]) if r["closed_at"]]
    with ThreadPoolExecutor(max_workers=4) as pool:
        details = list(pool.map(lambda r: api.get(f"/trades/{r['id']}"), rows))
    trades = [full_trade(r, d) for r, d in zip(rows, details, strict=True)]  # type: ignore[arg-type]
    add_sequence_fields(trades)

    summary = api.get("/trades/summary", window)
    months = sorted({(start + timedelta(days=i)).strftime("%Y-%m") for i in range(days)})
    calendar_data = api.get("/calendar", [("months", m) for m in months])
    daily = [
        day
        for month in calendar_data["months"]  # type: ignore[index]
        for day in month["days"]
        if start.isoformat() <= day["date"] <= end.isoformat()
    ]

    open_rows = fetch_trades(api, [("status", "open")])
    unrealized = {u["trade_id"]: u for u in api.get("/trades/unrealized")["items"]}  # type: ignore[index]
    open_trades = [
        {
            "id": r["id"],
            "asset": r["instrument"]["base_asset"],
            "direction": r["direction"],
            "opened_et": stamp(to_et(r["opened_at"])),
            "size": r["size"],
            "open_price": r["open_price"],
            "stop_loss": r["stop_loss"],
            "take_profit": r["take_profit"],
            "strategy": r["strategy"],
            "notes_preview": r["notes_preview"],
            "unrealized": unrealized.get(r["id"]),
        }
        for r in open_rows
    ]

    prior = None
    if not args.no_prior:
        p_end = start - timedelta(days=1)
        p_start = p_end - timedelta(days=days - 1)
        p_window = [("from_date", p_start.isoformat()), ("to_date", p_end.isoformat())]
        prior = {
            "from": p_start.isoformat(),
            "to": p_end.isoformat(),
            "summary": api.get("/trades/summary", p_window),
            "trades": [
                light_trade(r)
                for r in fetch_trades(api, [("status", "closed"), *p_window])
                if r["closed_at"]
            ],
        }

    origin = re.sub(r"/api/v1/?$", "", base.rstrip("/"))
    stats = run_stats(trades)
    result = {
        "period": {"from": start.isoformat(), "to": end.isoformat(), "days": days,
                   "label": label, "timezone": "America/New_York (ET)", "date_basis": "closed"},
        "app_origin": origin,
        "trade_link_template": origin + "/trades?trade={id}",
        "summary": summary,
        "prior_period": prior,
        "daily": daily,
        "run_stats": stats,
        "breakdowns": {
            "by_strategy": group(trades, lambda t: t["strategy"]),
            "by_direction": group(trades, lambda t: t["direction"]),
            "by_asset": group(trades, lambda t: t["asset"]),
            "by_weekday": group(trades, lambda t: t["closed_weekday"]),
            "by_hold_time": group(trades, hold_bucket),
            "by_close_reason": group(trades, lambda t: t["close_reason"]),
            "after_a_loss": group(
                [t for t in trades if t["prev_outcome"] == "loss"], lambda t: "next trade"
            ),
            "after_a_win": group(
                [t for t in trades if t["prev_outcome"] == "win"], lambda t: "next trade"
            ),
        },
        "data_quality": quality(trades),
        "open_trades": open_trades,
        "trades": [{k: v for k, v in t.items() if not k.startswith("_")} for t in trades],
    }
    text = json.dumps(result, indent=1, ensure_ascii=False)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as handle:
            handle.write(text)
        print(f"wrote {args.out}: {len(trades)} closed trades, {start} to {end} ({label})")
    else:
        print(text)


if __name__ == "__main__":
    main()
