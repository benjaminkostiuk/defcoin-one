import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { JournalUpdate, TradeDetail } from "@/client/types.gen";
import { DRAFTS_KEY, SaveQueue } from "@/features/journal/saveQueue";
import { ApiError } from "@/lib/api";

const TARGET = { id: "t1", version: 0, name: "BTC" };

const detail = (version: number, journal: Partial<TradeDetail["journal"]> = {}) =>
  ({
    id: TARGET.id,
    journal_version: version,
    review_flags: [],
    journal: {
      version,
      strategy: null,
      mistakes: null,
      went_well: null,
      notes_md: null,
      stop_loss: null,
      force_breakeven: false,
      ...journal,
    },
  }) as unknown as TradeDetail;

const conflict = () => new ApiError(409, "journal_conflict", "Changed");
const offline = () => new ApiError(null, "network_error", "Can't reach the server");

/** A queue whose saves wait until the test answers them. */
function setup(server = detail(0)) {
  const requests: {
    body: JournalUpdate;
    answer: () => Promise<void>;
    fail: (error: unknown) => Promise<void>;
  }[] = [];
  const api = {
    save: vi.fn(
      (_id: string, body: JournalUpdate) =>
        new Promise<TradeDetail>((resolve, reject) => {
          requests.push({
            body,
            answer: async () => {
              resolve(detail(body.version + 1));
              await vi.advanceTimersByTimeAsync(0);
            },
            fail: async (error) => {
              reject(error);
              await vi.advanceTimersByTimeAsync(0);
            },
          });
        }),
    ),
    load: vi.fn(async () => server),
    saved: vi.fn(),
  };
  const notices = { saved: vi.fn(), failed: vi.fn(), conflict: vi.fn() };
  const queue = new SaveQueue(api, notices);
  const sent = () => requests.map(({ body }) => body);
  const request = (index: number) => {
    const found = requests[index];
    if (!found) throw new Error(`No request ${index}`);
    return found;
  };
  return { queue, api, notices, sent, request };
}

const drafts = () => JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}");

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe("saving", () => {
  test("waits for a pause in typing, and keeps a draft meanwhile", async () => {
    const { queue, sent } = setup();
    queue.edit(TARGET, { mistakes: "l" }, { delay: 1000 });
    await vi.advanceTimersByTimeAsync(900);
    queue.edit(TARGET, { mistakes: "late" }, { delay: 1000 });
    await vi.advanceTimersByTimeAsync(900);

    expect(sent()).toEqual([]);
    expect(drafts().t1.changes).toEqual({ mistakes: "late" });

    await vi.advanceTimersByTimeAsync(100);

    expect(sent()).toEqual([{ version: 0, mistakes: "late" }]);
  });

  test("sends one request at a time and merges what was typed meanwhile", async () => {
    const { queue, sent, request, notices } = setup();
    queue.edit(TARGET, { stop_loss: "90" }, { announce: "Stop loss" });
    queue.edit(TARGET, { mistakes: "a" });
    queue.edit(TARGET, { mistakes: "ab", went_well: "exit" });

    expect(sent()).toHaveLength(1);

    await request(0).answer();

    expect(sent()[1]).toEqual({ version: 1, mistakes: "ab", went_well: "exit" });

    await request(1).answer();

    expect(queue.get("t1")?.status).toBe("saved");
    expect(queue.hasUnsaved()).toBe(false);
    expect(drafts()).toEqual({});
    expect(notices.saved).toHaveBeenCalledTimes(1);
  });

  test("a stale list can't send an older version than the last save", async () => {
    const { queue, sent, request } = setup();
    queue.edit(TARGET, { mistakes: "a" });
    await request(0).answer();
    // The same version as before, as a row not yet refetched would give.
    queue.edit(TARGET, { mistakes: "b" });

    expect(sent()[1]?.version).toBe(1);
  });

  test("retries after a network failure, later edits winning", async () => {
    const { queue, sent, request, notices } = setup();
    queue.edit(TARGET, { mistakes: "a", went_well: "w" });
    await request(0).fail(offline());

    expect(queue.get("t1")?.status).toBe("failed");
    expect(drafts().t1.changes).toEqual({ mistakes: "a", went_well: "w" });

    await vi.advanceTimersByTimeAsync(2000);
    await request(1).fail(offline());
    queue.edit(TARGET, { mistakes: "b" });

    expect(sent()[2]).toEqual({ version: 0, mistakes: "b", went_well: "w" });
    // One message for the whole run of failures.
    expect(notices.failed).toHaveBeenCalledTimes(1);
  });

  test("doesn't retry a refusal", async () => {
    const { queue, sent, request } = setup();
    queue.edit(TARGET, { mistakes: "a" });
    await request(0).fail(new ApiError(422, "validation_error", "Not allowed"));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sent()).toHaveLength(1);
    expect(queue.hasUnsaved()).toBe(true);
  });
});

describe("conflicts", () => {
  test.each([
    ["text", { mistakes: "late" }, { mistakes: "late" }],
    ["a trimmed strategy", { strategy: " range " }, { strategy: "range" }],
    ["a number written differently", { stop_loss: "90.50" }, { stop_loss: "90.5" }],
    ["a reset", { stop_loss: null, force_breakeven: null }, {}],
  ])("counts as saved when the server already has it: %s", async (_name, changes, stored) => {
    const { queue, request, notices } = setup(detail(3, stored));
    queue.edit(TARGET, changes);
    await request(0).fail(conflict());

    expect(queue.get("t1")?.status).toBe("saved");
    expect(notices.conflict).not.toHaveBeenCalled();
  });

  test.each([
    [
      "mine",
      [
        { version: 0, mistakes: "mine" },
        { version: 3, mistakes: "mine" },
      ],
    ],
    ["saved", [{ version: 0, mistakes: "mine" }]],
  ] as const)("waits for a choice: keep %s", async (keep, expected) => {
    const { queue, sent, request, notices } = setup(detail(3, { mistakes: "theirs" }));
    queue.edit(TARGET, { mistakes: "mine" });
    await request(0).fail(conflict());

    expect(queue.get("t1")?.status).toBe("conflict");
    expect(notices.conflict).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent()).toHaveLength(1);

    queue.resolve("t1", keep);

    expect(sent()).toEqual(expected);
  });
});

describe("drafts", () => {
  test("are sent on the next visit", () => {
    const first = setup();
    first.queue.edit(TARGET, { mistakes: "kept" }, { delay: 1000 });
    first.queue.dispose();

    const second = setup();
    second.queue.resume();

    expect(second.sent()).toEqual([{ version: 0, mistakes: "kept" }]);
  });

  test.each(["nonsense", '{"t1": {"version": -1}}'])("that are unreadable are ignored", (text) => {
    localStorage.setItem(DRAFTS_KEY, text);
    const { queue, sent } = setup();
    queue.resume();

    expect(sent()).toEqual([]);
  });

  test("a queue that was let go doesn't keep retrying", async () => {
    const { queue, sent, request } = setup();
    queue.edit(TARGET, { mistakes: "a" });
    queue.dispose();
    await request(0).fail(offline());
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sent()).toHaveLength(1);
    expect(drafts().t1.changes).toEqual({ mistakes: "a" });
  });

  test("are forgotten on logout", () => {
    const { queue } = setup();
    queue.edit(TARGET, { mistakes: "private" }, { delay: 1000 });
    queue.clear();

    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull();
    expect(queue.hasUnsaved()).toBe(false);
  });
});
