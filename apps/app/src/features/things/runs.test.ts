// The run book's own rules (./runs.ts), with nothing around it: what it keeps of a run, what it makes of one that leaves the list, and how
// a stop asked from here moves on. ./live.test.ts runs the same book over the real chat.
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";

import {
  EMPTY_BOOK,
  endingIn,
  heard,
  lastSiteIn,
  MAX_BEATS,
  MAX_ENDED,
  MISS_GRACE_MS,
  nextSettleAt,
  type RunBook,
  STOP_GRACE_MS,
  seen,
  settleStops,
  stopAsked,
  stopNotSent,
  takesStop,
  withBrowsers,
  writtenBy,
} from "./runs";

const AT = 1_760_000_000_000;
const ONLINE = { isOpen: true, isSynced: true };
/** The same connection after another sync: a run the first list left out is ended only by a list like this one. */
const LATER = { isOpen: true, isSynced: true, gen: 1 };
const run = (runId: string, more: Partial<Run> = {}): Run => ({ runId, title: `Title of ${runId}`, state: "running", startedAt: AT - 60_000, ...more });
const listed = (book: RunBook, ...runs: Run[]) => seen(book, runs, ONLINE, AT);

describe("the run book", () => {
  test("reads a percentage when the run carries one, within 0 to 100, and none when it doesn't", () => {
    const withProgress = (progress: unknown) => run("p", { progress } as Partial<Run>);
    const going = (r: Run) => listed(EMPTY_BOOK, r).going[0];
    expect(going(withProgress(40)).progress).toBe(40);
    expect(going(withProgress(140)).progress).toBe(100);
    expect(going(withProgress(-5)).progress).toBe(0);
    expect(going(withProgress("40")).progress).toBeUndefined();
    expect(going(run("p")).progress).toBeUndefined();
    // a new number is a change, so the list redraws
    expect(listed(listed(EMPTY_BOOK, withProgress(10)), withProgress(20)).going[0].progress).toBe(20);
  });

  test("follows a run's title when the task changed what it is about (capability run_title), on the going run and the ended one", () => {
    const started = listed(EMPTY_BOOK, run("a", { title: "Invite HyperCoda to the org" }));
    const renamed = heard(started, { kind: "run_update", run: run("a", { title: "Invite Hyper-Kali to the org", label: "Pressing Invite" }) }, AT);
    expect(renamed.going[0]).toMatchObject({ title: "Invite Hyper-Kali to the org", label: "Pressing Invite" });
    const ended = heard(
      renamed,
      { kind: "run_end", run: run("a", { title: "Invite Hyper-Kali to the org" }), outcome: "done", at: AT, summary: undefined },
      AT,
    );
    expect(ended.ended[0]).toMatchObject({ title: "Invite Hyper-Kali to the org" });
  });

  test("keeps of a run what your Sylo said of it, and the beats this device heard", () => {
    const book = listed(EMPTY_BOOK, run("a", { label: "Reading", thread: "side-1" }), run("b", { state: "waiting" }));
    expect(book.going).toEqual([
      {
        runId: "a",
        title: "Title of a",
        startedAt: AT - 60_000,
        beats: [{ at: AT - 60_000, state: "running", label: "Reading" }],
        thread: "side-1",
        state: "running",
        label: "Reading",
        stop: { kind: "none" },
      },
      {
        runId: "b",
        title: "Title of b",
        startedAt: AT - 60_000,
        beats: [{ at: AT - 60_000, state: "waiting" }],
        thread: null,
        state: "waiting",
        stop: { kind: "none" },
      },
    ]);
    expect(book.ended).toEqual([]);
  });

  test("is the same book when a snapshot says nothing new, so nothing draws again", () => {
    const book = listed(EMPTY_BOOK, run("a", { label: "Reading" }));
    expect(listed(book, run("a", { label: "Reading" }))).toBe(book);
    expect(heard(book, { kind: "run_update", run: run("a", { label: "Reading" }) }, AT)).toBe(book);
    expect(listed(book, run("a", { label: "Booking" }))).not.toBe(book);
  });

  test("is the same book when a run's steps come again as new objects that say the same, as after a connection comes back", () => {
    const steps = () => [
      { stepId: "s1", state: "done" as const, label: "Found 4 flights", at: AT, call: "flights to Lisbon" },
      { stepId: "s2", state: "running" as const, label: "Comparing", at: AT + 1 },
    ];
    const book = listed(EMPTY_BOOK, run("a", { steps: steps() }));
    expect(listed(book, run("a", { steps: steps() }))).toBe(book);
    expect(heard(book, { kind: "run_update", run: run("a", { steps: steps() }) }, AT)).toBe(book);
    const moved = steps().map((step) => (step.stepId === "s2" ? { ...step, state: "done" as const } : step));
    expect(listed(book, run("a", { steps: moved }))).not.toBe(book);
  });

  test("keeps a beat for each change of state or label, when this device heard of it, and none for a repeat", () => {
    let book = listed(EMPTY_BOOK, run("a", { label: "Reading" }));
    book = seen(book, [run("a", { label: "Reading" })], ONLINE, AT + 1000);
    book = seen(book, [run("a", { state: "waiting", label: "Which photo?" })], ONLINE, AT + 2000);
    book = heard(book, { kind: "run_update", run: run("a", { label: "Booking" }) }, AT + 3000);
    expect(book.going[0].beats).toEqual([
      { at: AT - 60_000, state: "running", label: "Reading" },
      { at: AT + 2000, state: "waiting", label: "Which photo?" },
      { at: AT + 3000, state: "running", label: "Booking" },
    ]);
  });

  test("takes its beats to the end, and back if the run is listed again", () => {
    const going = listed(listed(EMPTY_BOOK, run("a", { label: "Reading" })), run("a", { label: "Booking" }));
    const ended = heard(going, { kind: "run_end", run: run("a"), outcome: "done", at: AT + 5 }, AT + 5);
    expect(ended.ended[0].beats.map((beat) => beat.label)).toEqual(["Reading", "Booking"]);
    expect(seen(ended, [run("a", { label: "Booking" })], ONLINE, AT + 9).going[0].beats).toHaveLength(2);
  });

  test("keeps only the newest beats", () => {
    let book = EMPTY_BOOK;
    for (let i = 0; i < MAX_BEATS + 5; i++) book = listed(book, run("a", { label: `Step ${i}` }));
    expect(book.going[0].beats).toHaveLength(MAX_BEATS);
    expect(book.going[0].beats.at(-1)?.label).toBe(`Step ${MAX_BEATS + 4}`);
  });

  test("a label that goes away is gone, not kept from before", () => {
    const book = listed(listed(EMPTY_BOOK, run("a", { label: "Reading" })), run("a"));
    expect(book.going[0]).not.toHaveProperty("label");
  });

  test("an end heard for a run it never listed is still kept, as your Sylo named it, at the time your Sylo gave it", () => {
    const book = heard(EMPTY_BOOK, { kind: "run_end", run: run("a", { thread: "side-1" }), outcome: "failed", at: AT }, AT);
    expect(book).toEqual({
      going: [],
      ended: [
        {
          runId: "a",
          title: "Title of a",
          startedAt: AT - 60_000,
          beats: [{ at: AT - 60_000, state: "running" }],
          thread: "side-1",
          ending: "failed",
          endedAt: AT,
          stopSent: false,
        },
      ],
    });
  });

  test("a run the chat let go of leaves the book with no ending, never called ended, and is back if it is listed again", () => {
    const book = listed(EMPTY_BOOK, run("a"), run("b"));
    const dropped = heard(book, { kind: "run_dropped", run: run("a") }, AT);
    expect(dropped).toEqual({ going: [book.going[1]], ended: [] });
    // the snapshot no longer lists it, and that ends nothing
    expect(seen(dropped, [run("b")], ONLINE, AT + 9000).ended).toEqual([]);
    expect(listed(dropped, run("a"), run("b")).going.map((each) => each.runId)).toEqual(["b", "a"]);
  });

  test("a run gone from the list with no end heard ended unseen, at the moment it was noticed", () => {
    const missed = seen(listed(EMPTY_BOOK, run("a"), run("b")), [run("b")], ONLINE, AT + 9000);
    // one list leaving it out only marks it
    expect(missed.going.map((each) => each.runId)).toEqual(["a", "b"]);
    expect(missed.ended).toEqual([]);
    const book = seen(missed, [run("b")], LATER, AT + 9500);
    expect(book.going.map((each) => each.runId)).toEqual(["b"]);
    expect(book.ended).toEqual([
      {
        runId: "a",
        title: "Title of a",
        startedAt: AT - 60_000,
        beats: [{ at: AT - 60_000, state: "running" }],
        thread: null,
        ending: "unseen",
        endedAt: AT + 9500,
        stopSent: false,
      },
    ]);
  });

  test("a run one list leaves out stays going, with its hold, until a later sync or the grace ends it; any frame naming it clears the mark", () => {
    const book = seen(listed(EMPTY_BOOK, run("a", { control: "person", handover: true } as Partial<Run>)), [], ONLINE, AT + 1000);
    expect(book.ended).toEqual([]);
    expect(book.going[0]).toMatchObject({ runId: "a", control: "person", handover: true, missed: { gen: 0, at: AT + 1000 } });
    // the same sync's other lists change nothing
    expect(seen(book, [], ONLINE, AT + 2000).ended).toEqual([]);
    // a frame naming it clears the mark
    expect(heard(book, { kind: "run_update", run: run("a") } as never, AT + 3000).going[0]?.missed).toBeUndefined();
    expect(seen(book, [run("a")], ONLINE, AT + 3000).going[0]?.missed).toBeUndefined();
    // a later sync still leaving it out ends it, and so does the grace with nothing heard
    expect(seen(book, [], LATER, AT + 4000).ended).toMatchObject([{ runId: "a", ending: "unseen" }]);
    expect(seen(book, [], ONLINE, AT + 1000 + MISS_GRACE_MS).ended).toMatchObject([{ runId: "a", ending: "unseen" }]);
    expect(nextSettleAt(book, ONLINE)).toBe(AT + 1000 + MISS_GRACE_MS);
    // with no list of your Sylo's its grace ends nothing, so nothing waits on it
    expect(nextSettleAt(book, { isSynced: false })).toBeNull();
  });

  test("a run gone from a list that isn't your Sylo's hasn't ended: only a sync it could read says so", () => {
    const book = listed(EMPTY_BOOK, run("a"), run("b"));
    // still syncing, or a sealed Sylo's sync that read nothing: the chat lists no run, and nothing is known of either
    const unread = seen(book, [], { isOpen: true, isSynced: false }, AT + 1000);
    expect(unread).toBe(book);
    // the list that is your Sylo's settles them: the one it names goes on, the other ended unseen, then and not before
    const read = seen(seen(unread, [run("b")], ONLINE, AT + 9000), [run("b")], LATER, AT + 9500);
    expect(read.going.map((each) => each.runId)).toEqual(["b"]);
    expect(read.ended).toMatchObject([{ runId: "a", ending: "unseen", endedAt: AT + 9500 }]);
  });

  test("a run listed again was never over: the ending this device guessed is dropped", () => {
    const gone = seen(seen(listed(EMPTY_BOOK, run("a")), [], ONLINE, AT), [], LATER, AT);
    expect(gone.ended.map((each) => each.ending)).toEqual(["unseen"]);
    const back = listed(gone, run("a", { label: "Still at it" }));
    expect(back.ended).toEqual([]);
    expect(back.going).toMatchObject([{ runId: "a", label: "Still at it" }]);
  });

  test("keeps the newest ended runs and lets the oldest go", () => {
    let book = EMPTY_BOOK;
    for (let i = 0; i < MAX_ENDED + 3; i++) book = heard(book, { kind: "run_end", run: run(`r${i}`), outcome: "done", at: AT + i }, AT);
    expect(book.ended).toHaveLength(MAX_ENDED);
    expect(book.ended[0].runId).toBe(`r${MAX_ENDED + 2}`);
    expect(book.ended.at(-1)?.runId).toBe("r3");
  });
});

describe("the turn that started a run", () => {
  test("a start names it (rule 172), the book keeps it through updates and the end, and a run no turn started has none", () => {
    const started = heard(EMPTY_BOOK, { kind: "run_start", run: run("a", { turn: "t1" }) }, AT);
    expect(started.going[0]?.turn).toBe("t1");
    const updated = heard(started, { kind: "run_update", run: run("a", { turn: "t1", label: "Reading" }) }, AT);
    expect(updated.going[0]).toMatchObject({ turn: "t1", label: "Reading" });
    const done = heard(updated, { kind: "run_end", run: run("a", { turn: "t1" }), outcome: "done", at: AT }, AT);
    expect(done.ended[0]?.turn).toBe("t1");
    expect(listed(EMPTY_BOOK, run("b")).going[0]).not.toHaveProperty("turn");
  });
});

describe("the page a page job owns", () => {
  test("a start names it (rule 172, capability run_page), the book keeps it through updates and the end, and a task with no page has none", () => {
    const started = heard(EMPTY_BOOK, { kind: "run_start", run: run("a", { page: "PPPPPPPPPPPPPPPPPPPPPP" }) }, AT);
    expect(started.going[0]?.page).toBe("PPPPPPPPPPPPPPPPPPPPPP");
    const updated = heard(started, { kind: "run_update", run: run("a", { page: "PPPPPPPPPPPPPPPPPPPPPP", label: "Writing" }) }, AT);
    expect(updated.going[0]).toMatchObject({ page: "PPPPPPPPPPPPPPPPPPPPPP", label: "Writing" });
    const done = heard(updated, { kind: "run_end", run: run("a", { page: "PPPPPPPPPPPPPPPPPPPPPP" }), outcome: "done", at: AT }, AT);
    expect(done.ended[0]?.page).toBe("PPPPPPPPPPPPPPPPPPPPPP");
    expect(listed(EMPTY_BOOK, run("b")).going[0]).not.toHaveProperty("page");
  });
});

describe("a stop asked from here", () => {
  const going = listed(EMPTY_BOOK, run("a"), run("b"));

  test("is asked of a run still going, once: nothing changes for one already on its way or one not listed", () => {
    const asked = stopAsked(going, "a", AT);
    expect(asked.going.map((each) => each.stop)).toEqual([{ kind: "asked", at: AT, away: false }, { kind: "none" }]);
    expect(stopAsked(asked, "a", AT + 50)).toBe(asked);
    expect(stopAsked(asked, "nope", AT)).toBe(asked);
    expect(takesStop(asked.going[0])).toBe(false);
    expect(takesStop(asked.going[1])).toBe(true);
    expect(takesStop(undefined)).toBe(false);
  });

  test("one the chat didn't send is unsent offline, and takes another press; for a run the chat no longer holds, nothing was asked", () => {
    const unsent = stopNotSent(stopAsked(going, "a", AT), "a", "offline");
    expect(unsent.going[0].stop).toEqual({ kind: "unsent" });
    expect(takesStop(unsent.going[0])).toBe(true);
    expect(nextSettleAt(unsent, ONLINE)).toBeNull();
    expect(stopNotSent(stopAsked(going, "a", AT), "a", "gone").going[0].stop).toEqual({ kind: "none" });
    // only a stop on its way can turn out unsent: one already unconfirmed, or never asked, stays as it is
    expect(stopNotSent(going, "a", "offline")).toBe(going);
    expect(stopNotSent(unsent, "a", "gone")).toBe(unsent);
  });

  test("stays on its way while connected and inside the grace, and is unconfirmed after it", () => {
    const asked = stopAsked(going, "a", AT);
    expect(nextSettleAt(asked, ONLINE)).toBe(AT + STOP_GRACE_MS);
    expect(settleStops(asked, ONLINE, AT + STOP_GRACE_MS - 1)).toBe(asked);
    const late = settleStops(asked, ONLINE, AT + STOP_GRACE_MS);
    expect(late.going[0].stop).toEqual({ kind: "unconfirmed" });
    expect(takesStop(late.going[0])).toBe(true);
    expect(nextSettleAt(late, ONLINE)).toBeNull();
  });

  test("is unconfirmed once the connection has dropped and caught up with the run still listed, and not before the sync is over", () => {
    const asked = stopAsked(going, "a", AT);
    const away = settleStops(asked, { isOpen: false, isSynced: false }, AT + 100);
    expect(away.going[0].stop).toEqual({ kind: "asked", at: AT, away: true });
    // open again, the sync still running: the list isn't your Sylo's yet
    expect(settleStops(away, { isOpen: true, isSynced: false }, AT + 200)).toBe(away);
    expect(settleStops(away, ONLINE, AT + 300).going[0].stop).toEqual({ kind: "unconfirmed" });
  });

  test("an end says whether a stop had been sent before it, and an unsent one doesn't count", () => {
    const sent = heard(stopAsked(going, "a", AT), { kind: "run_end", run: run("a"), outcome: "done", at: AT + 1 }, AT);
    expect(sent.ended[0]).toMatchObject({ ending: "done", stopSent: true });
    const unsent = heard(stopNotSent(stopAsked(going, "b", AT), "b", "offline"), { kind: "run_end", run: run("b"), outcome: "done", at: AT + 1 }, AT);
    expect(unsent.ended[0]).toMatchObject({ ending: "done", stopSent: false });
  });

  test("a run that changes while its stop is on its way keeps the stop", () => {
    const asked = stopAsked(going, "a", AT);
    expect(listed(asked, run("a", { state: "waiting", label: "Which day?" }), run("b")).going[0]).toMatchObject({
      state: "waiting",
      stop: { kind: "asked", at: AT, away: false },
    });
  });
});

describe("what a run wrote", () => {
  const said = (text: string) =>
    ({ kind: "sylo", key: "m1", at: AT, runId: "r1", isStreaming: false, text }) as unknown as Parameters<typeof writtenBy>[0][number];

  test("is its words as they read: a laid-out block is its plain text, never its fence or statements", () => {
    const text = 'Here is the ranking.\n\n```sylo-ui\nroot = Stack([t])\nt = Table([["Model", "Price"]])\n```\n\nTell me which you want.';
    const written = writtenBy([said(text)]).get("r1")?.[0]?.text ?? "";
    expect(written).toContain("Here is the ranking.");
    expect(written).toContain("Tell me which you want.");
    expect(written).not.toContain("sylo-ui");
    expect(written).not.toContain("root =");
  });

  test("reads an item's words once however many frames follow: a sync of hundreds of run messages laid each one out again at every frame", () => {
    let reads = 0;
    const items = Array.from({ length: 50 }, (_, i) => {
      const item = { kind: "sylo", key: `m${i}`, at: AT, runId: `r${i % 5}`, isStreaming: false } as Record<string, unknown>;
      Object.defineProperty(item, "text", {
        get: () => {
          reads += 1;
          return `Finding ${i}`;
        },
        enumerable: true,
      });
      return item as unknown as Parameters<typeof writtenBy>[0][number];
    });
    const first = writtenBy(items);
    const readsAfterFirst = reads;
    for (let i = 0; i < 20; i++) writtenBy(items);
    expect(reads).toBe(readsAfterFirst);
    expect(first.get("r0")?.map((w) => w.text)).toEqual([
      "Finding 0",
      "Finding 5",
      "Finding 10",
      "Finding 15",
      "Finding 20",
      "Finding 25",
      "Finding 30",
      "Finding 35",
      "Finding 40",
      "Finding 45",
    ]);
  });
});

describe("browser tasks read back as tasks", () => {
  const ended = (runId: string, kind?: Run["kind"]): RunBook =>
    heard(EMPTY_BOOK, { kind: "run_end", run: run(runId, kind === undefined ? {} : { kind }), outcome: "done", at: AT, summary: undefined }, AT);

  test("marks a plain ended task your Sylo's record lists as a browser task, and no other", () => {
    const book = { going: [], ended: [...ended("a").ended, ...ended("b").ended, ...ended("c", "import").ended] } as RunBook;
    const next = withBrowsers(
      book,
      new Map([
        ["a", undefined],
        ["c", undefined],
      ]),
    );
    expect(next.ended.map((each) => each.kind)).toEqual(["browser", undefined, "import"]);
  });

  test("returns the same book when nothing changes: no record, none listed, or already a browser task", () => {
    const book = ended("a");
    expect(withBrowsers(book, new Map())).toBe(book);
    expect(withBrowsers(book, new Map([["z", "example.com"]]))).toBe(book);
    const marked = withBrowsers(book, new Map([["a", undefined]]));
    expect(withBrowsers(marked, new Map([["a", undefined]]))).toBe(marked);
  });

  test("leaves the runs still going as they are", () => {
    const book = listed(EMPTY_BOOK, run("g"));
    expect(withBrowsers(book, new Map([["g", "example.com"]]))).toBe(book);
  });

  test("gives a task that ended with no site the last site its record names, and never over a site it has", () => {
    const book = { going: [], ended: [...ended("a").ended, ...ended("b").ended] } as RunBook;
    const named = withBrowsers(
      book,
      new Map([
        ["a", "en.wikipedia.org"],
        ["b", undefined],
      ]),
    );
    expect(named.ended.map((each) => [each.kind, each.site])).toEqual([
      ["browser", "en.wikipedia.org"],
      ["browser", undefined],
    ]);
    // a site it already has stays, and a book that has every site is the same book
    const again = withBrowsers(named, new Map([["a", "other.example"]]));
    expect(again).toBe(named);
  });
});

describe("where a browser task's page was last", () => {
  const browser = (runId: string, more: Partial<Run> = {}) => run(runId, { kind: "browser", ...more });

  test("a finished task keeps the last site its updates named when its final update names none (a wait for you, a stop)", () => {
    let book = listed(EMPTY_BOOK, browser("a", { site: "en.wikipedia.org" }));
    book = listed(book, browser("a", { state: "waiting", handover: true }));
    expect(book.going[0]).toMatchObject({ lastSite: "en.wikipedia.org" });
    expect(book.going[0]?.site).toBeUndefined();
    const ended = heard(book, { kind: "run_end", run: browser("a", { state: "waiting" }), outcome: "stopped", at: AT, summary: undefined }, AT);
    expect(ended.ended[0]).toMatchObject({ ending: "stopped", site: "en.wikipedia.org" });
    expect(lastSiteIn(ended, "a")).toBe("en.wikipedia.org");
    expect(endingIn(ended, "a")).toBe("stopped");
  });

  test("a site named at the end is the one it ended on, and a run that never named one has none", () => {
    const book = listed(EMPTY_BOOK, browser("a", { site: "one.example" }));
    const ended = heard(book, { kind: "run_end", run: browser("a", { site: "two.example" }), outcome: "done", at: AT, summary: undefined }, AT);
    expect(ended.ended[0]?.site).toBe("two.example");
    const none = heard(EMPTY_BOOK, { kind: "run_end", run: browser("b"), outcome: "done", at: AT, summary: undefined }, AT);
    expect(lastSiteIn(none, "b")).toBeUndefined();
    expect(lastSiteIn(none, "missing")).toBeUndefined();
  });

  test("a run that is going again after a guessed end goes on from the site it had", () => {
    const gone = listed(EMPTY_BOOK, browser("a", { site: "one.example" }));
    const unseen = seen(seen(gone, [], ONLINE, AT), [], LATER, AT);
    expect(unseen.ended[0]?.site).toBe("one.example");
    expect(listed(unseen, browser("a", { state: "waiting" })).going[0]?.lastSite).toBe("one.example");
  });
});
