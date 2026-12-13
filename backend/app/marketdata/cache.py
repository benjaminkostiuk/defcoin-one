import threading
import time
from collections.abc import Callable
from typing import Any


class TtlCache:
    """Answers kept in memory for a while. Nothing is written anywhere.

    One backend instance serves everything, so no shared cache is needed.
    """

    def __init__(self, max_entries: int = 256, clock: Callable[[], float] = time.monotonic) -> None:
        self.max_entries = max_entries
        self.clock = clock
        self.entries: dict[Any, tuple[float, Any]] = {}
        self.lock = threading.Lock()

    def get_or_load[T](self, key: Any, seconds: float, load: Callable[[], T]) -> T:
        now = self.clock()
        with self.lock:
            found = self.entries.get(key)
        if found is not None and found[0] > now:
            value: T = found[1]
            return value
        # Loaded outside the lock, so a slow answer does not hold up other requests. Two
        # requests for the same thing can both load it, which costs one extra call.
        value = load()
        with self.lock:
            self.entries.pop(key, None)
            self.entries[key] = (self.clock() + seconds, value)
            while len(self.entries) > self.max_entries:
                del self.entries[next(iter(self.entries))]
        return value
