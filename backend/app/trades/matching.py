"""Which rebuilt trade is which stored one, so a trade keeps its ID."""

from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from app.trades.types import Role


@dataclass(frozen=True)
class Footprint:
    """What identifies a trade across rebuilds: the fills it uses, and how."""

    opened_at: datetime
    parts: frozenset[tuple[UUID, Role]]


@dataclass(frozen=True)
class Matching:
    # Positions in the new list to positions in the old one: these keep the old ID.
    kept: dict[int, int]
    # Old trades that were merged away, to the new trade that took most of their fills.
    heirs: dict[int, int]


def match_trades(old: Sequence[Footprint], new: Sequence[Footprint]) -> Matching:
    """Pair trades one to one, the ones sharing the most first.

    Fills shared in the same role count first. Plain shared fills come second, because a late
    fill can turn an opening fill into a closing one.
    """
    users: defaultdict[UUID, list[int]] = defaultdict(list)
    for index, trade in enumerate(new):
        for fill_id in {fill_id for fill_id, _ in trade.parts}:
            users[fill_id].append(index)

    # (old, new) to (parts shared, fills shared). Only pairs that share a fill appear.
    scores: dict[tuple[int, int], tuple[int, int]] = {}
    for old_index, trade in enumerate(old):
        shared = Counter(
            new_index
            for fill_id in {fill_id for fill_id, _ in trade.parts}
            for new_index in users.get(fill_id, ())
        )
        for new_index, fills in shared.items():
            parts = len(trade.parts & new[new_index].parts)
            scores[old_index, new_index] = (parts, fills)

    def best_first(pair: tuple[int, int]) -> tuple[int, int, datetime, datetime, int, int]:
        old_index, new_index = pair
        parts, fills = scores[pair]
        return (
            -parts,
            -fills,
            old[old_index].opened_at,
            new[new_index].opened_at,
            old_index,
            new_index,
        )

    kept: dict[int, int] = {}
    matched: set[int] = set()
    for old_index, new_index in sorted(scores, key=best_first):
        if old_index not in matched and new_index not in kept:
            kept[new_index] = old_index
            matched.add(old_index)

    heirs: dict[int, int] = {}

    def most_fills(pair: tuple[int, int]) -> tuple[int, int, datetime, int]:
        parts, fills = scores[pair]
        return (-fills, -parts, new[pair[1]].opened_at, pair[1])

    for old_index, new_index in sorted(scores, key=most_fills):
        if old_index not in matched:
            heirs.setdefault(old_index, new_index)
    return Matching(kept=kept, heirs=heirs)
