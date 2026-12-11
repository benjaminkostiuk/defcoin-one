// Every journal edit, from the drawer or a table cell, goes through here (L-7): one request at a
// time per trade, nothing dropped until the server confirms it.
import type { JournalUpdate, TradeDetail } from "@/client/types.gen";
import { ApiError } from "@/lib/api";
import { sameNumber } from "@/lib/decimal";
import { z } from "@/lib/zod";

export type Changes = Omit<JournalUpdate, "version">;
export type Field = keyof Changes;

/** The trade an edit belongs to. `version` is the journal version the edit was made on. */
export type Target = { id: string; version: number; name: string };

export type EditOptions = {
  /** Wait for a pause in typing, in milliseconds. */
  delay?: number;
  /** Say so in a toast once saved, naming what changed. */
  announce?: string;
};

export type Entry = Target & {
  /** Not sent yet. */
  pending: Changes;
  /** On its way. */
  sending: Changes | null;
  status: "waiting" | "saving" | "saved" | "failed" | "conflict";
  error: string | null;
  /** The HTTP status of the last failure; null when no answer arrived. */
  errorStatus: number | null;
  /** The trade as the last confirmed save returned it. */
  confirmed: TradeDetail | null;
  /** The trade as the server has it, while you choose between the two. */
  server: TradeDetail | null;
  announce: string[];
};

export type SaveApi = {
  save: (id: string, body: JournalUpdate) => Promise<TradeDetail>;
  load: (id: string) => Promise<TradeDetail>;
  /** A save the server confirmed. */
  saved: (trade: TradeDetail) => void;
};

export type Notices = {
  saved: (entry: Entry, what: string[]) => void;
  failed: (entry: Entry) => void;
  conflict: (entry: Entry) => void;
};

export const DRAFTS_KEY = "journal.drafts";
const RETRY_AFTER = [2_000, 5_000, 15_000, 30_000];

// What was typed and not yet confirmed. Journal text only, never anything secret.
const drafts = z.record(
  z.string(),
  z.object({
    version: z.int().min(0),
    name: z.string(),
    changes: z.record(z.string(), z.unknown()),
  }),
);

function readDrafts(): z.infer<typeof drafts> {
  try {
    return drafts.parse(JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}"));
  } catch {
    return {};
  }
}

const isEmpty = (changes: Changes) => Object.keys(changes).length === 0;

/** Whether the server already holds this value, so there is nothing left to choose. */
function holds(trade: TradeDetail, field: Field, changes: Changes): boolean {
  switch (field) {
    case "merged_journals_reviewed":
      return !changes[field] || !trade.review_flags.includes("merged_journals");
    case "force_breakeven":
      return trade.journal.force_breakeven === Boolean(changes[field]);
    case "mistakes":
    case "went_well":
    case "notes_md":
      return (trade.journal[field] ?? "") === (changes[field] ?? "");
    case "strategy":
      return (trade.journal[field] ?? "") === (changes[field] ?? "").trim();
    default:
      return sameNumber(trade.journal[field], changes[field] ?? null);
  }
}

export class SaveQueue {
  private entries: ReadonlyMap<string, Entry> = new Map();
  private listeners = new Set<() => void>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private failures = new Map<string, number>();
  // After the app has let go of it, a request still in flight must not start retrying.
  private stopped = false;

  constructor(
    private readonly api: SaveApi,
    private readonly notices: Notices,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (id: string) => this.entries.get(id);

  hasUnsaved = () =>
    [...this.entries.values()].some((entry) => !isEmpty(entry.pending) || entry.sending !== null);

  edit(target: Target, changes: Changes, { delay = 0, announce }: EditOptions = {}) {
    const previous = this.entries.get(target.id);
    const unsaved = previous && (!isEmpty(previous.pending) || previous.sending !== null);
    // With nothing unsaved, the newest version seen is the one being edited.
    const version = unsaved ? previous.version : Math.max(previous?.version ?? 0, target.version);
    const conflicted = previous?.status === "conflict";
    this.set({
      ...target,
      version,
      pending: { ...previous?.pending, ...changes },
      sending: previous?.sending ?? null,
      status: conflicted ? "conflict" : previous?.sending ? "saving" : "waiting",
      error: null,
      errorStatus: null,
      confirmed: previous?.confirmed ?? null,
      server: previous?.server ?? null,
      announce: announce
        ? [...new Set([...(previous?.announce ?? []), announce])]
        : (previous?.announce ?? []),
    });
    this.schedule(target.id, delay);
  }

  /** Send now what is waiting, such as on leaving a field. */
  flush(id: string) {
    this.cancel(id);
    void this.send(id);
  }

  /** Settle a conflict: save yours over the stored version, or drop yours. */
  resolve(id: string, keep: "mine" | "saved") {
    const entry = this.entries.get(id);
    if (!entry?.server) return;
    this.api.saved(entry.server);
    this.set({
      ...entry,
      version: entry.server.journal.version,
      confirmed: entry.server,
      pending: keep === "mine" ? entry.pending : {},
      status: keep === "mine" ? "waiting" : "saved",
      server: null,
      announce: keep === "mine" ? entry.announce : [],
    });
    this.flush(id);
  }

  /** Give up on what is unsent, such as for a trade that no longer exists. */
  discard(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.cancel(id);
    this.set({ ...entry, pending: {}, sending: null, status: "saved", error: null, server: null });
  }

  /** Pick up what an earlier visit left unsent. */
  resume() {
    this.stopped = false;
    for (const [id, { version, name, changes }] of Object.entries(readDrafts())) {
      if (this.entries.has(id) || isEmpty(changes)) continue;
      this.set({
        id,
        version,
        name,
        pending: changes as Changes,
        sending: null,
        status: "waiting",
        error: null,
        errorStatus: null,
        confirmed: null,
        server: null,
        announce: [],
      });
    }
    this.retry();
  }

  /** Try again everything that is waiting or failed. */
  retry(only?: string) {
    for (const entry of this.entries.values()) {
      if (only === undefined || entry.id === only) this.flush(entry.id);
    }
  }

  /** Stop the timers. Drafts stay for the next visit. */
  dispose() {
    this.stopped = true;
    for (const id of this.timers.keys()) this.cancel(id);
  }

  /** Forget everything, drafts included. For logging out. */
  clear() {
    this.dispose();
    this.stopped = false;
    this.entries = new Map();
    try {
      localStorage.removeItem(DRAFTS_KEY);
    } catch {
      // Blocked storage holds nothing to remove.
    }
    this.emit();
  }

  private cancel(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private schedule(id: string, delay: number) {
    this.cancel(id);
    if (delay === 0) void this.send(id);
    else
      this.timers.set(
        id,
        setTimeout(() => this.flush(id), delay),
      );
  }

  private async send(id: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.sending || entry.status === "conflict" || isEmpty(entry.pending)) return;
    const sending = entry.pending;
    this.set({ ...entry, pending: {}, sending, status: "saving", error: null });
    try {
      const trade = await this.api.save(id, { ...sending, version: entry.version });
      this.confirm(id, trade);
    } catch (error) {
      await this.fail(id, sending, error);
    }
  }

  private confirm(id: string, trade: TradeDetail) {
    this.failures.delete(id);
    this.api.saved(trade);
    const entry = this.entries.get(id);
    if (!entry) return;
    const done = isEmpty(entry.pending);
    const next: Entry = {
      ...entry,
      version: trade.journal.version,
      confirmed: trade,
      sending: null,
      status: done ? "saved" : "waiting",
      server: null,
      announce: done ? [] : entry.announce,
    };
    this.set(next);
    if (done) {
      if (entry.announce.length > 0) this.notices.saved(next, entry.announce);
    } else if (!this.timers.has(id)) {
      void this.send(id);
    }
  }

  private async fail(id: string, sending: Changes, error: unknown): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    // Later edits win over the ones that didn't get through.
    const pending = { ...sending, ...entry.pending };
    const status = error instanceof ApiError ? error.status : null;

    if (error instanceof ApiError && error.code === "journal_conflict") {
      try {
        const server = await this.api.load(id);
        const latest = this.entries.get(id) ?? entry;
        const mine = { ...sending, ...latest.pending };
        // Saved already, say by a request whose answer never arrived.
        if ((Object.keys(mine) as Field[]).every((field) => holds(server, field, mine))) {
          this.set({ ...latest, pending: {}, sending: null, status: "saving" });
          this.confirm(id, server);
          return;
        }
        const next: Entry = { ...latest, pending: mine, sending: null, status: "conflict", server };
        this.set(next);
        this.notices.conflict(next);
        return;
      } catch (loadError) {
        return this.fail(id, sending, loadError);
      }
    }

    const next: Entry = {
      ...entry,
      pending,
      sending: null,
      status: "failed",
      error: error instanceof ApiError ? error.message : "Something went wrong",
      errorStatus: status,
    };
    this.set(next);
    const tries = this.failures.get(id) ?? 0;
    this.failures.set(id, tries + 1);
    // A refusal (4xx) won't change by asking again; a network or server problem may.
    if (!this.stopped && (status === null || status >= 500)) {
      const delay = RETRY_AFTER[Math.min(tries, RETRY_AFTER.length - 1)] ?? 30_000;
      this.cancel(id);
      this.timers.set(
        id,
        setTimeout(() => this.flush(id), delay),
      );
    }
    // Once per run of failures. A lost login is dealt with by the login page.
    if (tries === 0 && status !== 401) this.notices.failed(next);
  }

  private set(entry: Entry) {
    this.entries = new Map(this.entries).set(entry.id, entry);
    this.persist(entry);
    this.emit();
  }

  private persist({ id, version, name, pending, sending }: Entry) {
    const changes = { ...sending, ...pending };
    const stored = readDrafts();
    if (isEmpty(changes)) delete stored[id];
    else stored[id] = { version, name, changes };
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(stored));
    } catch {
      // Without storage the edit is still sent; only a reload could lose it.
    }
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}
