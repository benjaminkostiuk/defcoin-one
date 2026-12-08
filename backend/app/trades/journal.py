"""What happens to journal text when a rebuild merges two trades. No database involved."""

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.core.numbers import plain_decimal

EASTERN = ZoneInfo("America/New_York")

# The overridable values, with the names used when they are written into the notes.
OVERRIDE_LABELS = {
    "stop_loss": "Stop loss",
    "take_profit": "Take profit",
    "net_pnl": "Net PnL",
    "pnl_pct": "Gain/Loss %",
    "return_on_margin_pct": "Return on margin %",
    "return_on_equity_pct": "Return on equity %",
    "r_multiple": "R",
    "expected_rr": "Expected RR",
}


@dataclass(frozen=True)
class Entry:
    """What one journal holds."""

    strategy: str | None = None
    mistakes: str | None = None
    went_well: str | None = None
    notes_md: str | None = None
    # Only the values that were overridden.
    overrides: Mapping[str, Decimal] = field(default_factory=dict)
    force_breakeven: bool = False

    @property
    def empty(self) -> bool:
        texts = (self.strategy, self.mistakes, self.went_well, self.notes_md)
        return not (any(texts) or self.overrides or self.force_breakeven)


def merged_heading(direction: str, opened_at: datetime) -> str:
    opened = opened_at.astimezone(EASTERN).strftime("%Y-%m-%d %H:%M:%S")
    return f"Merged from the {direction} trade opened {opened} ET"


def appended(text: str | None, addition: str) -> str:
    return f"{text}\n\n{addition}" if text else addition


def fold(heir: Entry, gone: Entry, heading: str) -> Entry:
    """The heir's journal with the merged trade's text added to it.

    Nothing of the heir's is replaced. The other trade's overrides described a different
    position, so they are written into the notes instead of being applied.
    """
    mistakes, went_well = heir.mistakes, heir.went_well
    if gone.mistakes:
        mistakes = appended(mistakes, f"{heading}:\n{gone.mistakes}")
    if gone.went_well:
        went_well = appended(went_well, f"{heading}:\n{gone.went_well}")

    notes: list[str] = []
    if gone.notes_md:
        notes.append(gone.notes_md)
    if gone.strategy and heir.strategy and gone.strategy != heir.strategy:
        notes.append(f"Strategy: {gone.strategy}")
    lost = [
        f"- {label}: {plain_decimal(gone.overrides[name])}"
        for name, label in OVERRIDE_LABELS.items()
        if name in gone.overrides
    ]
    if gone.force_breakeven:
        lost.append("- Marked break-even")
    if lost:
        notes.append("\n".join(["Overrides that were not applied:", "", *lost]))

    notes_md = heir.notes_md
    if notes:
        notes_md = appended(notes_md, "\n\n".join([f"**{heading}**", *notes]))
    return replace(
        heir,
        strategy=heir.strategy or gone.strategy,
        mistakes=mistakes,
        went_well=went_well,
        notes_md=notes_md,
    )
