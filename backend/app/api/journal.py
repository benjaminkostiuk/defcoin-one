"""Saving what you write about a trade. Nothing here rebuilds trades."""

from uuid import UUID

from fastapi import APIRouter, Request
from sqlalchemy import func, select

from app.api.schemas import JournalUpdate, StrategyList, TradeDetail
from app.api.trades import locked_trade, trade_detail
from app.core.errors import ApiError, error_responses
from app.db.models import TradeJournal
from app.db.session import database_session

router = APIRouter(tags=["journal"])

# Overrides of a result, which a trade has only once it is closed.
RESULT_FIELDS = (
    "net_pnl",
    "pnl_pct",
    "return_on_margin_pct",
    "return_on_equity_pct",
    "r_multiple",
)


@router.patch("/trades/{trade_id}/journal", responses=error_responses(403, 404, 409, 413, 503))
def update_journal(trade_id: UUID, body: JournalUpdate, request: Request) -> TradeDetail:
    """Save the fields that were sent, and return the trade recalculated with them."""
    with database_session(request.app.state.session_factory) as db, db.begin():
        trade = locked_trade(db, trade_id)
        journal = db.get(TradeJournal, trade_id)
        if body.version != (journal.version if journal else 0):
            raise ApiError(409, "journal_conflict", "The journal was changed since you loaded it")
        if trade.status != "closed":
            refused = {
                name: "Only a closed trade has results to override"
                for name in RESULT_FIELDS
                if getattr(body, name) is not None
            }
            if refused:
                raise ApiError(422, "trade_open", "The trade is still open", fields=refused)

        if journal is None:
            journal = TradeJournal(trade_id=trade_id, version=1, force_breakeven=False)
            db.add(journal)
        else:
            journal.version += 1
        for name in body.model_fields_set - {"version", "merged_journals_reviewed"}:
            value = getattr(body, name)
            if name == "force_breakeven":
                value = bool(value)
            elif value == "":
                value = None
            setattr(journal, name, value)
        if body.merged_journals_reviewed:
            journal.merged = False
        db.flush()
        return trade_detail(db, trade_id)


@router.get("/strategies", responses=error_responses(503))
def list_strategies(request: Request) -> StrategyList:
    """Every strategy written so far, for suggestions. Spellings differing in case are one."""
    lowered = func.lower(TradeJournal.strategy)
    with database_session(request.app.state.session_factory) as db:
        items = db.scalars(
            select(func.min(TradeJournal.strategy))
            .where(TradeJournal.strategy.is_not(None))
            .group_by(lowered)
            .order_by(lowered)
        )
        return StrategyList.model_validate({"items": list(items)})
