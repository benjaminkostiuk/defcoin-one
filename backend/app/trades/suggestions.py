import re
from collections.abc import Sequence
from difflib import SequenceMatcher

MAX_SUGGESTIONS = 10
# How alike a mistyped search and part of a name must be, from 0 to 1.
CLOSE_ENOUGH = 0.7
# Shorter searches resemble too much by chance, so only literal matches count for them.
FUZZY_FROM = 3
WORD_START = re.compile(r"\b\w")


def similarity(search: str, name: str, word_starts: Sequence[int]) -> float:
    """How alike the search is to the closest stretch of the name that starts a word."""
    length = len(search)
    # A stretch shorter than a short search would match on its first two letters alone.
    shortest = length - 1 if length >= 5 else length
    return max(
        (
            SequenceMatcher(None, search, name[start : start + size], autojunk=False).ratio()
            for start in word_starts
            for size in range(shortest, length + 2)
        ),
        default=0.0,
    )


def closeness(search: str, name: str) -> tuple[int, float] | None:
    """How well a name matches, smaller being better. None when it does not."""
    word_starts = [match.start() for match in WORD_START.finditer(name)]
    if name == search:
        return 0, 0.0
    if name.startswith(search):
        return 1, 0.0
    if any(name.startswith(search, start) for start in word_starts):
        return 2, 0.0
    if search in name:
        return 3, 0.0
    if len(search) >= FUZZY_FROM:
        score = similarity(search, name, word_starts)
        if score >= CLOSE_ENOUGH:
            return 4, -score
    return None


def closest(search: str, names: Sequence[str], limit: int = MAX_SUGGESTIONS) -> list[str]:
    """The names someone typing `search` most likely means, best first.

    The whole name, then its start, then the start of a later word, then anywhere inside, then
    a near miss such as a typo. Case and extra spaces are ignored.
    """
    wanted = " ".join(search.casefold().split())
    ranked = sorted(
        (rank, name.casefold(), name)
        for name in names
        if (rank := closeness(wanted, name.casefold())) is not None
    )
    return [name for _, _, name in ranked[:limit]]
