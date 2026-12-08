"""Each trade as you see it: your journal's overrides over the calculated values.

Every list, total, calendar day and export reads from this one query, so they sort and add up
on the same numbers. Nothing here is stored.
"""

from typing import Any

from sqlalchemy import (
    ColumnElement,
    Subquery,
    Text,
    and_,
    case,
    cast,
    extract,
    false,
    func,
    literal,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.types import BigInteger

from app.db.models import AMOUNT, Trade, TradeJournal

# A result this close to nothing, measured in R, is break-even.
BREAKEVEN_R = "0.1"
MERGED_FLAG = "merged_journals"


def rounded(value: ColumnElement[Any]) -> ColumnElement[Any]:
    return func.round(value, 18, type_=AMOUNT)


def ratio(
    top: ColumnElement[Any], bottom: ColumnElement[Any], times: int = 1
) -> ColumnElement[Any]:
    """Blank when either side is blank, or the bottom is zero."""
    return rounded(top * times / func.nullif(bottom, 0))


def source(manual: ColumnElement[Any], value: ColumnElement[Any]) -> ColumnElement[Any]:
    return case((manual.is_not(None), "manual"), (value.is_not(None), "computed"))


def level(
    manual: ColumnElement[Any], exchange: ColumnElement[Any], estimated: ColumnElement[Any]
) -> tuple[ColumnElement[Any], ColumnElement[Any]]:
    """A stop loss or take profit, and where it came from (S-1)."""
    return (
        func.coalesce(manual, exchange, estimated, type_=AMOUNT),
        case(
            (manual.is_not(None), "manual"),
            (exchange.is_not(None), "exchange"),
            (estimated.is_not(None), "estimated"),
        ),
    )


def build_view() -> Subquery:
    journal = TradeJournal
    closed = Trade.status == "closed"
    stop_loss, stop_loss_source = level(
        journal.stop_loss.expression,
        Trade.exchange_stop_loss.expression,
        Trade.estimated_stop_loss.expression,
    )
    take_profit, take_profit_source = level(
        journal.take_profit.expression,
        Trade.exchange_take_profit.expression,
        Trade.estimated_take_profit.expression,
    )

    # The stored values, with the overrides that need no further arithmetic.
    base = (
        select(
            Trade.id,
            Trade.connection_id,
            Trade.instrument_id,
            Trade.direction,
            Trade.status,
            Trade.close_reason,
            Trade.opened_at,
            Trade.closed_at,
            cast(func.floor(extract("epoch", Trade.closed_at - Trade.opened_at)), BigInteger).label(
                "duration_seconds"
            ),
            Trade.max_size.label("size"),
            Trade.open_price,
            Trade.close_price,
            Trade.open_value,
            Trade.gross_pnl,
            Trade.fees,
            Trade.funding,
            Trade.margin_used,
            Trade.equity_at_open,
            stop_loss.label("stop_loss"),
            stop_loss_source.label("stop_loss_source"),
            take_profit.label("take_profit"),
            take_profit_source.label("take_profit_source"),
            # Results, and overrides of them, exist only once a trade has closed.
            case((closed, func.coalesce(journal.net_pnl, Trade.net_pnl))).label("net_pnl"),
            case(
                (and_(closed, journal.net_pnl.is_not(None)), "manual"),
                (and_(closed, Trade.net_pnl.is_not(None)), "computed"),
            ).label("net_pnl_source"),
            case((closed, journal.pnl_pct)).label("manual_pnl_pct"),
            case((closed, journal.return_on_margin_pct)).label("manual_return_on_margin_pct"),
            case((closed, journal.return_on_equity_pct)).label("manual_return_on_equity_pct"),
            case((closed, journal.r_multiple)).label("manual_r_multiple"),
            journal.expected_rr.label("manual_expected_rr"),
            func.coalesce(journal.force_breakeven, false()).label("force_breakeven"),
            journal.strategy,
            journal.mistakes,
            journal.went_well,
            journal.notes_md,
            case(
                (
                    journal.merged,
                    func.array_append(Trade.review_flags, MERGED_FLAG, type_=ARRAY(Text)),
                ),
                else_=Trade.review_flags,
            ).label("review_flags"),
        )
        .outerjoin(journal, journal.trade_id == Trade.id)
        .subquery()
    )

    b = base.c
    long = b.direction == "long"
    # A level on the wrong side of the entry (or at it) cannot measure risk or reward.
    stop_is_valid = or_(
        and_(long, b.stop_loss < b.open_price), and_(~long, b.stop_loss > b.open_price)
    )
    target_is_valid = or_(
        and_(long, b.take_profit > b.open_price), and_(~long, b.take_profit < b.open_price)
    )
    risk_per_unit = func.abs(b.open_price - b.stop_loss)
    reward_per_unit = func.abs(b.take_profit - b.open_price)
    from_rr = rounded(
        b.open_price + case((long, 1), else_=-1) * b.manual_expected_rr * risk_per_unit
    )
    risked = select(
        *base.c,
        case((stop_is_valid, rounded(risk_per_unit * b["size"]))).label("initial_risk"),
        case((and_(stop_is_valid, target_is_valid), ratio(reward_per_unit, risk_per_unit))).label(
            "computed_expected_rr"
        ),
        case((and_(b.take_profit.is_(None), stop_is_valid, from_rr > 0), from_rr)).label(
            "take_profit_from_rr"
        ),
    ).subquery()

    r = risked.c
    computed_r = ratio(r.net_pnl, r.initial_risk)
    computed_pct = ratio(r.net_pnl, r.open_value, 100)
    computed_margin = ratio(r.net_pnl, r.margin_used, 100)
    computed_equity = ratio(r.net_pnl, r.equity_at_open, 100)
    valued = select(
        *risked.c,
        func.coalesce(r.manual_pnl_pct, computed_pct).label("pnl_pct"),
        source(r.manual_pnl_pct, computed_pct).label("pnl_pct_source"),
        func.coalesce(r.manual_return_on_margin_pct, computed_margin).label("return_on_margin_pct"),
        source(r.manual_return_on_margin_pct, computed_margin).label("return_on_margin_pct_source"),
        func.coalesce(r.manual_return_on_equity_pct, computed_equity).label("return_on_equity_pct"),
        source(r.manual_return_on_equity_pct, computed_equity).label("return_on_equity_pct_source"),
        func.coalesce(r.manual_r_multiple, computed_r).label("r_multiple"),
        source(r.manual_r_multiple, computed_r).label("r_multiple_source"),
        func.coalesce(r.manual_expected_rr, r.computed_expected_rr).label("expected_rr"),
        source(r.manual_expected_rr, r.computed_expected_rr).label("expected_rr_source"),
    ).subquery()

    v = valued.c
    outcome = case(
        (or_(v.status != "closed", v.net_pnl.is_(None)), None),
        (v.force_breakeven, "breakeven"),
        (func.abs(v.r_multiple) <= cast(literal(BREAKEVEN_R), AMOUNT), "breakeven"),
        (v.net_pnl > 0, "win"),
        (v.net_pnl < 0, "loss"),
        else_="breakeven",
    )
    return select(*valued.c, outcome.label("outcome")).subquery("trade_view")


TRADE_VIEW = build_view()
