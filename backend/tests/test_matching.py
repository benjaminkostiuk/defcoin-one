from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.trades.matching import Footprint, match_trades
from app.trades.types import Role

START = datetime(2026, 1, 5, 14, 0, tzinfo=UTC)
ROLES: dict[str, Role] = {"o": "open", "c": "close"}


def footprints(*trades: str) -> list[Footprint]:
    """Each trade as "1o 2c": fill 1 opens it and fill 2 closes it. Listed oldest first."""
    return [
        Footprint(
            START + timedelta(minutes=index),
            frozenset((UUID(int=int(part[:-1])), ROLES[part[-1]]) for part in trade.split()),
        )
        for index, trade in enumerate(trades)
    ]


# `kept` is new position to old position; `heirs` is old position to new position.
@pytest.mark.parametrize(
    ("old", "new", "kept", "heirs"),
    [
        pytest.param([], ["1o"], {}, {}, id="first build"),
        pytest.param(["1o 2c"], [], {}, {}, id="nothing left"),
        pytest.param(["1o 2c", "3o 4c"], ["1o 2c", "3o 4c"], {0: 0, 1: 1}, {}, id="unchanged"),
        pytest.param(["1o 2c", "2o 3c"], ["1o 2c", "2o 3c"], {0: 0, 1: 1}, {}, id="a flip fill"),
        pytest.param(["1o"], ["1o 2c"], {0: 0}, {}, id="an open trade closes"),
        pytest.param(["1o 4c"], ["1o 2c", "3o 4c"], {0: 0}, {}, id="split, a tie"),
        pytest.param(
            ["1o 3o 4c"], ["1o 2c", "3o 4c"], {1: 0}, {}, id="split, the later part shares more"
        ),
        pytest.param(["1o 2c", "3o 4c"], ["1o 2c 3o 4c"], {0: 0}, {1: 0}, id="merge, a tie"),
        pytest.param(
            ["1o 2c", "3o 4o 5c"],
            ["1o 2c 3o 4o 5c"],
            {0: 1},
            {0: 0},
            id="merge, the later trade shares more",
        ),
        pytest.param(["1o 2c"], ["0o 1c", "2o"], {0: 0}, {}, id="roles swap"),
        pytest.param(["1o 2c"], ["1c 3o", "2c"], {1: 0}, {}, id="the same role counts first"),
        pytest.param(
            ["1o 2o 3o", "4o 5c"],
            ["1o 2o 3o 4o", "5c"],
            {0: 0, 1: 1},
            {},
            id="both keep an ID though both overlap the first",
        ),
        pytest.param(["1o 2c"], ["3o 4c"], {}, {}, id="nothing shared"),
    ],
)
def test_matching(
    old: list[str], new: list[str], kept: dict[int, int], heirs: dict[int, int]
) -> None:
    result = match_trades(footprints(*old), footprints(*new))

    assert result.kept == kept
    assert result.heirs == heirs
