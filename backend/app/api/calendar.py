from collections import defaultdict
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Query, Request
from pydantic import StringConstraints
from sqlalchemy import Date, Row, cast, func, select

from app.api.schemas import CalendarDay, CalendarMonth, CalendarResponse, Outcome, Totals
from app.api.trades import EASTERN_ZONE, ScopeFilters, totals
from app.core.errors import error_responses
from app.db.session import database_session
from app.trades.view import BREAKEVEN_R, TRADE_VIEW

router = APIRouter(tags=["calendar"])

Month = Annotated[str, StringConstraints(pattern=r"^(19|2[0-9])[0-9]{2}-(0[1-9]|1[0-2])$")]
NO_TRADES = Totals(trades=0, net_pnl=None, r=None, wins=0, losses=0, breakevens=0, missing_r=0)


def totals_of(row: Row[Any]) -> dict[str, Any]:
    return {name: row._mapping[name] for name in Totals.model_fields}


def day_outcome(total: Decimal | None, r: Decimal | None, missing_r: int) -> Outcome | None:
    """A day's color, from the total it shows. The break-even band needs R for every trade."""
    if total is None:
        return None
    if total == 0 or (missing_r == 0 and r is not None and abs(r) <= Decimal(BREAKEVEN_R)):
        return "breakeven"
    return "win" if total > 0 else "loss"


@router.get("/calendar", responses=error_responses(503))
def read_calendar(
    request: Request,
    months: Annotated[list[Month], Query(min_length=1, max_length=12)],
    scope: ScopeFilters,
) -> CalendarResponse:
    """The months asked for as `YYYY-MM`, oldest first."""
    wanted = sorted(set(months))
    view = TRADE_VIEW.c
    closed = (
        select(
            cast(func.timezone(EASTERN_ZONE, view.closed_at), Date).label("day"),
            view.net_pnl,
            view.r_multiple,
            view.outcome,
        )
        .where(view.status == "closed", *scope)
        .subquery()
    )
    dated = select(*closed.c, func.to_char(closed.c.day, "YYYY-MM").label("month")).subquery()
    chosen = select(*dated.c).where(dated.c.month.in_(wanted)).subquery()

    with database_session(request.app.state.session_factory) as db:
        days = db.execute(
            select(chosen.c.month, chosen.c.day, *totals(chosen.c))
            .group_by(chosen.c.month, chosen.c.day)
            .order_by(chosen.c.day)
        ).all()
        sums = {
            row.month: Totals.model_validate(totals_of(row))
            for row in db.execute(
                select(chosen.c.month, *totals(chosen.c)).group_by(chosen.c.month)
            )
        }

    by_month: defaultdict[str, list[CalendarDay]] = defaultdict(list)
    for row in days:
        day = totals_of(row)
        by_month[row.month].append(
            CalendarDay.model_validate(
                {
                    **day,
                    "date": row.day,
                    "net_pnl_outcome": day_outcome(row.net_pnl, row.r, row.missing_r),
                    "r_outcome": day_outcome(row.r, row.r, row.missing_r),
                }
            )
        )
    return CalendarResponse(
        months=[
            CalendarMonth(month=month, totals=sums.get(month, NO_TRADES), days=by_month[month])
            for month in wanted
        ]
    )
