"""Saving what you write, and keeping it through rebuilds."""

from decimal import Decimal
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import select

from app.db.models import Image, TradeJournal
from app.trades.journal import Entry, fold
from app.trades.suggestions import closest
from tests.helpers import BEARER, ORIGIN, PASSWORD, client
from tests.test_imports import connect, counts, database, send
from tests.test_rebuild import run_rebuild, trades, wire
from tests.trade_helpers import add_trade, get


def patch(api: TestClient, trade_id: object, **body: Any) -> Response:
    response: Response = api.patch(f"/api/v1/trades/{trade_id}/journal", json=body, headers=BEARER)
    return response


def saved(api: TestClient, trade_id: object, **body: Any) -> dict[str, Any]:
    response = patch(api, trade_id, **body)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def journals(database_url: str) -> dict[object, TradeJournal]:
    with database(database_url) as db:
        return {row.trade_id: row for row in db.scalars(select(TradeJournal))}


def test_the_first_save_creates_the_journal(database_url: str) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url, estimated_stop_loss="95")

    body = saved(
        api,
        trade_id,
        version=0,
        strategy="  Opening range ",
        notes_md="# Plan\n\n- wait\n\t- longer\n",
        stop_loss="90",
    )

    assert body["journal"]["version"] == 1
    assert body["journal"]["updated_at"] is not None
    assert body["strategy"] == "Opening range"
    assert body["journal"]["notes_md"] == "# Plan\n\n- wait\n\t- longer\n"
    assert (body["stop_loss"], body["sources"]["stop_loss"], body["r_multiple"]) == (
        "90",
        "manual",
        "1",
    )
    assert body == get(api, f"trades/{trade_id}")


def test_left_out_keeps_and_null_resets(database_url: str) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url, estimated_stop_loss="95")
    saved(api, trade_id, version=0, mistakes="late", stop_loss="90", force_breakeven=True)

    kept = saved(api, trade_id, version=1, went_well="exit")

    assert (kept["mistakes"], kept["went_well"], kept["stop_loss"]) == ("late", "exit", "90")
    assert kept["outcome"] == "breakeven"

    reset = saved(api, trade_id, version=2, mistakes="", stop_loss=None, force_breakeven=None)

    assert reset["mistakes"] is None
    assert (reset["stop_loss"], reset["sources"]["stop_loss"]) == ("95", "estimated")
    assert reset["outcome"] == "win"
    assert reset["journal"]["version"] == 3


@pytest.mark.parametrize(("first_save", "version"), [(False, 1), (True, 0), (True, 2)])
def test_a_stale_version_changes_nothing(first_save: bool, version: int, database_url: str) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url)
    if first_save:
        saved(api, trade_id, version=0, notes_md="kept")
    before = get(api, f"trades/{trade_id}")

    response = patch(api, trade_id, version=version, notes_md="overwritten")

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "journal_conflict"
    assert get(api, f"trades/{trade_id}") == before


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"version": "0"},
        {"version": -1},
        {"version": 0, "strategy": "x" * 201},
        {"version": 0, "strategy": "two\nlines"},
        {"version": 0, "mistakes": "x" * 10_001},
        {"version": 0, "notes_md": "x" * 100_001},
        {"version": 0, "notes_md": "a\x00b"},
        {"version": 0, "stop_loss": 90},
        {"version": 0, "stop_loss": "0"},
        {"version": 0, "take_profit": "-1"},
        {"version": 0, "expected_rr": "-1"},
        {"version": 0, "net_pnl": "1e30"},
        {"version": 0, "force_breakeven": "yes"},
        # Prices and size come from the fills and cannot be overridden.
        {"version": 0, "open_price": "1"},
        {"version": 0, "close_price": "1"},
        {"version": 0, "size": "1"},
    ],
)
def test_refused_saves(body: dict[str, Any], database_url: str) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url)

    response = patch(api, trade_id, **body)

    assert response.status_code == 422
    assert journals(database_url) == {}


def test_text_that_cannot_be_encoded_is_refused(database_url: str) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url)

    response = api.patch(
        f"/api/v1/trades/{trade_id}/journal",
        content='{"version": 0, "notes_md": "\\ud800"}',
        headers={**BEARER, "Content-Type": "application/json"},
    )

    assert response.status_code == 422


@pytest.mark.parametrize(
    "field",
    ["net_pnl", "pnl_pct", "return_on_margin_pct", "return_on_equity_pct", "r_multiple"],
)
def test_an_open_trade_has_no_result_to_override(field: str, database_url: str) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url, status="open")

    response = patch(api, trade_id, version=0, **{field: "1"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "trade_open"
    assert list(response.json()["error"]["fields"]) == [field]
    # Clearing one, and planning the trade, are fine.
    saved(api, trade_id, version=0, stop_loss="90", force_breakeven=True, **{field: None})


def test_saving_an_unknown_trade(database_url: str) -> None:
    response = patch(client(database_url), uuid4(), version=0)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "trade_not_found"


@pytest.mark.parametrize(
    ("origin", "status_code"), [(ORIGIN, 200), ("https://evil.example", 403), (None, 403)]
)
def test_a_browser_save_needs_an_allowed_origin(
    origin: str | None, status_code: int, database_url: str
) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url)
    api.post("/api/v1/auth/login", json={"password": PASSWORD}, headers={"Origin": ORIGIN})

    response = api.patch(
        f"/api/v1/trades/{trade_id}/journal",
        json={"version": 0, "notes_md": "x"},
        headers={"Origin": origin} if origin else {},
    )

    assert response.status_code == status_code


def test_strategies_are_listed_once(database_url: str) -> None:
    api = client(database_url)
    for number, strategy in enumerate(["breakout", "Breakout", "fade", None]):
        add_trade(database_url, asset=f"A{number}", journal={"strategy": strategy})

    items = get(api, "strategies")["items"]

    assert [item.lower() for item in items] == ["breakout", "fade"]


@pytest.mark.parametrize(
    ("search", "names", "expected"),
    [
        # The whole name, its start, a later word's start, then anywhere inside.
        (
            "range",
            ["Strange", "Opening range", "Range", "Range break", "fade"],
            ["Range", "Range break", "Opening range", "Strange"],
        ),
        ("  OPENING   Range ", ["opening range"], ["opening range"]),
        ("brek", ["Breakout", "fade"], ["Breakout"]),
        ("fde", ["fade", "trend"], ["fade"]),
        ("fdae", ["fade", "trend"], ["fade"]),
        ("opening rnage", ["Opening range", "Closing auction"], ["Opening range"]),
        ("rnage", ["Opening range"], ["Opening range"]),
        # Sharing only the first two letters is not close.
        ("tre", ["trap", "trend"], ["trend"]),
        # Too short to guess at typos.
        ("fd", ["fade"], []),
        ("zzz", ["fade", "trend"], []),
        # Nearer misses come first.
        ("breakot", ["Breakdown", "Breakout"], ["Breakout", "Breakdown"]),
        ("a", [f"a{number:02}" for number in range(15)], [f"a{n:02}" for n in range(10)]),
        ("anything", [], []),
    ],
)
def test_closest_names(search: str, names: list[str], expected: list[str]) -> None:
    assert closest(search, names) == expected


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({}, ["Breakout", "fade", "Opening range"]),
        ({"search": "  "}, ["Breakout", "fade", "Opening range"]),
        ({"search": "brek"}, ["Breakout"]),
        ({"search": "ran"}, ["Opening range"]),
        ({"search": "nothing"}, []),
    ],
)
def test_searching_strategies(
    params: dict[str, str], expected: list[str], database_url: str
) -> None:
    api = client(database_url)
    for number, strategy in enumerate(["Opening range", "fade", "Breakout"]):
        add_trade(database_url, asset=f"A{number}", journal={"strategy": strategy})

    assert get(api, "strategies", **params)["items"] == expected


@pytest.mark.parametrize("search", ["x" * 201, "a\x00b"])
def test_refused_searches(search: str, database_url: str) -> None:
    response = client(database_url).get(
        "/api/v1/strategies", params={"search": search}, headers=BEARER
    )

    assert response.status_code == 422


HEADING = "Merged from the long trade"


@pytest.mark.parametrize(
    ("heir", "gone", "expected"),
    [
        (
            Entry(),
            Entry(strategy="fade", mistakes="late"),
            Entry(strategy="fade", mistakes=f"{HEADING}:\nlate"),
        ),
        (
            Entry(strategy="trend", went_well="entry", notes_md="mine"),
            Entry(strategy="fade", went_well="exit", notes_md="theirs"),
            Entry(
                strategy="trend",
                went_well=f"entry\n\n{HEADING}:\nexit",
                notes_md=f"mine\n\n**{HEADING}**\n\ntheirs\n\nStrategy: fade",
            ),
        ),
        (Entry(strategy="fade"), Entry(strategy="fade"), Entry(strategy="fade")),
        (
            Entry(overrides={"stop_loss": Decimal(1)}),
            Entry(
                overrides={"net_pnl": Decimal("-2.50"), "stop_loss": Decimal(90)},
                force_breakeven=True,
            ),
            Entry(
                overrides={"stop_loss": Decimal(1)},
                notes_md=(
                    f"**{HEADING}**\n\nOverrides that were not applied:\n\n"
                    "- Stop loss: 90\n- Net PnL: -2.5\n- Marked break-even"
                ),
            ),
        ),
    ],
)
def test_folding_journals(heir: Entry, gone: Entry, expected: Entry) -> None:
    assert fold(heir, gone, HEADING) == expected


def two_trades(database_url: str) -> tuple[TestClient, str, object, object]:
    """Two closed longs. A late buy at minute 1 merges them into the first."""
    api = client(database_url)
    path = connect(api)
    fills = [
        wire(0, "buy"),
        wire(2, "sell", price="110"),
        wire(4, "buy"),
        wire(6, "sell", price="90"),
    ]
    counts(send(api, path, fills))
    first, second = trades(database_url)
    return api, path, first.id, second.id


def merge(api: TestClient, path: str) -> None:
    counts(send(api, path, [wire(1, "buy")]))


def add_image(database_url: str, trade_id: object) -> None:
    with database(database_url) as db, db.begin():
        db.add(
            Image(
                trade_id=trade_id,
                object_key=f"images/{uuid4()}.png",
                content_type="image/png",
                byte_size=1,
            )
        )


def image_trades(database_url: str) -> list[object]:
    with database(database_url) as db:
        return list(db.scalars(select(Image.trade_id)))


def test_a_merge_keeps_both_journals_and_images(database_url: str) -> None:
    api, path, first, second = two_trades(database_url)
    saved(api, first, version=0, strategy="trend", notes_md="first", stop_loss="95")
    saved(api, second, version=0, strategy="fade", notes_md="second", net_pnl="-3")
    add_image(database_url, second)

    merge(api, path)

    (survivor,) = trades(database_url)
    assert survivor.id == first
    body = get(api, f"trades/{first}")
    assert body["review_flags"] == ["merged_journals"]
    assert body["journal"]["version"] == 2
    assert body["strategy"] == "trend"
    # Its own override stays; the other trade's is only written down.
    assert body["journal"]["stop_loss"] == "95"
    assert body["journal"]["net_pnl"] is None
    notes = body["journal"]["notes_md"]
    assert notes.startswith("first\n\n**Merged from the long trade opened 2026-01-05 09:04:00 ET")
    for text in ("second", "Strategy: fade", "- Net PnL: -3"):
        assert text in notes
    assert image_trades(database_url) == [first]
    assert list(journals(database_url)) == [first]

    # A tab still holding the old text cannot overwrite the merged one.
    assert patch(api, first, version=1, notes_md="first").status_code == 409
    reviewed = saved(api, first, version=2, merged_journals_reviewed=True)
    assert reviewed["review_flags"] == []
    assert reviewed["journal"]["notes_md"] == notes

    run_rebuild(database_url)
    assert get(api, f"trades/{first}")["journal"] == reviewed["journal"]


def test_three_trades_merging_keep_every_note(database_url: str) -> None:
    api, path, first, second = two_trades(database_url)
    counts(send(api, path, [wire(8, "buy"), wire(10, "sell", price="105")]))
    third = trades(database_url)[2].id
    saved(api, second, version=0, notes_md="second")
    saved(api, third, version=0, notes_md="third")

    merge(api, path)

    body = get(api, f"trades/{first}")
    notes = body["journal"]["notes_md"]
    assert notes.index("second") < notes.index("third")
    assert body["journal"]["version"] == 2
    assert list(journals(database_url)) == [first]


def test_a_merge_into_a_trade_without_a_journal(database_url: str) -> None:
    api, path, first, second = two_trades(database_url)
    saved(api, second, version=0, mistakes="chased")

    merge(api, path)

    body = get(api, f"trades/{first}")
    assert body["journal"]["version"] == 1
    assert body["mistakes"].endswith(":\nchased")
    assert body["review_flags"] == ["merged_journals"]
    # The flag is still there after a rebuild rewrites the trade's own flags.
    run_rebuild(database_url)
    assert get(api, f"trades/{first}")["review_flags"] == ["merged_journals"]


@pytest.mark.parametrize("emptied", [False, True])
def test_a_merge_with_nothing_to_move(emptied: bool, database_url: str) -> None:
    api, path, first, second = two_trades(database_url)
    saved(api, first, version=0, notes_md="first")
    if emptied:
        saved(api, second, version=0, notes_md="typed")
        saved(api, second, version=1, notes_md="")

    merge(api, path)

    body = get(api, f"trades/{first}")
    assert (body["journal"]["version"], body["journal"]["notes_md"]) == (1, "first")
    assert body["review_flags"] == []
    assert list(journals(database_url)) == [first]


def test_a_split_leaves_the_journal_on_one_of_the_halves(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    counts(send(api, path, [wire(0, "buy"), wire(2, "buy"), wire(4, "sell"), wire(6, "sell")]))
    (whole,) = trades(database_url)
    saved(api, whole.id, version=0, notes_md="whole")
    add_image(database_url, whole.id)

    counts(send(api, path, [wire(1, "sell")]))

    assert len(trades(database_url)) == 3
    ((trade_id, journal),) = journals(database_url).items()
    assert trade_id == whole.id
    assert (journal.notes_md, journal.version, journal.merged) == ("whole", 1, False)
    assert image_trades(database_url) == [whole.id]


def test_closing_an_open_trade_keeps_its_journal(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    counts(send(api, path, [wire(0, "buy")]))
    (trade,) = trades(database_url)
    saved(api, trade.id, version=0, notes_md="plan", stop_loss="90")

    counts(send(api, path, [wire(1, "sell", price="120")]))

    body = get(api, f"trades/{trade.id}")
    assert (body["status"], body["journal"]["notes_md"], body["r_multiple"]) == (
        "closed",
        "plan",
        "2",
    )


@pytest.mark.parametrize("erase", [False, True])
def test_deleting_a_connection(erase: bool, database_url: str) -> None:
    api, path, first, _ = two_trades(database_url)
    saved(api, first, version=0, notes_md="kept?")
    add_image(database_url, first)

    response = api.delete(path, params={"erase_trades": erase}, headers=BEARER)

    assert response.status_code == 204
    assert list(journals(database_url)) == ([] if erase else [first])
    # Images outlive their trade.
    assert image_trades(database_url) == [None if erase else first]


@pytest.mark.parametrize(
    ("saves", "version", "forced"),
    [
        ([], 0, False),
        ([{"strategy": "breakout"}], 1, False),
        ([{"force_breakeven": True}], 1, True),
        ([{"force_breakeven": True}, {"force_breakeven": None}], 2, False),
    ],
)
def test_list_rows_carry_what_a_save_needs(
    saves: list[dict[str, Any]], version: int, forced: bool, database_url: str
) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url)
    for number, body in enumerate(saves):
        saved(api, trade_id, version=number, **body)

    (row,) = get(api, "trades")["items"]
    detail = get(api, f"trades/{trade_id}")

    assert (row["journal_version"], row["force_breakeven"]) == (version, forced)
    assert (detail["journal_version"], detail["force_breakeven"]) == (version, forced)
    assert detail["journal"]["version"] == version
