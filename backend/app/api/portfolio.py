import calendar as month_lengths
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import Date, cast, func, select

from app.api.schemas import PortfolioPnl, PortfolioPoint, PortfolioRange
from app.api.trades import EASTERN_ZONE, ScopeFilters, eastern_midnight
from app.core.errors import error_responses
from app.db.session import database_session
from app.trades.view import TRADE_VIEW

router = APIRouter(tags=["portfolio"])

MONTHS: dict[str, int] = {"6m": 6, "1y": 12, "5y": 60}
DAYS: dict[str, int] = {"7d": 7, "30d": 30}


def eastern_today() -> date:
    return datetime.now(ZoneInfo(EASTERN_ZONE)).date()


def months_before(day: date, months: int) -> date:
    """The same day of the month earlier, or the month's last day when it has no such day."""
    index = day.year * 12 + day.month - 1 - months
    year, month = divmod(index, 12)
    month += 1
    return day.replace(
        year=year, month=month, day=min(day.day, month_lengths.monthrange(year, month)[1])
    )


def window_start(range_: PortfolioRange, today: date) -> date:
    """The first ET day of a window of calendar days that ends today, today included."""
    if range_ == "ytd":
        return date(today.year, 1, 1)
    if range_ in DAYS:
        return today - timedelta(days=DAYS[range_] - 1)
    return months_before(today, MONTHS[range_]) + timedelta(days=1)


@router.get("/portfolio/pnl", responses=error_responses(503))
def read_portfolio_pnl(
    request: Request,
    scope: ScopeFilters,
    today: Annotated[date, Depends(eastern_today)],
    window: Annotated[PortfolioRange, Query(alias="range")] = "30d",
) -> PortfolioPnl:
    """Cumulative net PnL of closed trades, a point for every ET day (P-1 to P-3)."""
    start = window_start(window, today)
    view = TRADE_VIEW.c
    closed = (view.status == "closed", view.net_pnl.is_not(None), *scope)
    day = cast(func.timezone(EASTERN_ZONE, view.closed_at), Date)

    with database_session(request.app.state.session_factory) as db:
        before = db.scalar(
            select(func.sum(view.net_pnl)).where(*closed, view.closed_at < eastern_midnight(start))
        )
        daily = db.execute(
            select(
                day.label("day"),
                func.sum(view.net_pnl).label("net_pnl"),
                func.count().label("trades"),
            )
            .where(*closed, view.closed_at >= eastern_midnight(start))
            .group_by(day)
        ).all()

    starting = before if before is not None else Decimal(0)
    made = {row.day: row.net_pnl for row in daily}
    total = starting
    points: list[PortfolioPoint] = []
    for offset in range((today - start).days + 1):
        current = start + timedelta(days=offset)
        net = made.get(current, Decimal(0))
        total += net
        points.append(PortfolioPoint(date=current, net_pnl=net, cumulative_pnl=total))
    return PortfolioPnl(
        range=window,
        from_date=start,
        to_date=today,
        starting_pnl=starting,
        ending_pnl=total,
        change_pnl=total - starting,
        trades=sum(row.trades for row in daily),
        points=points,
    )
