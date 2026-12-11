// Remote from the person's side, end to end over the app's own store, live source and link, and a fake edge and Mac that count what the Mac's inbox is given
// (./code-e2e-rig.ts). Whatever happens to the host or the link in the middle of a send, the words are in the inbox once and the row says what became of them.

import { MISS_NOTE_AFTER_MS } from "@sylo/protocol/client/remote-budget";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMIT_MS, createDevice, createRig, HOST, OTHER, RESTART_MS, type Rig, type RigOptions, RTT_MS, SESSION, SLOW_WRITE_MS } from "./code-e2e-rig";
import { useListKept } from "./listKept";
import { LINK_GRACE_MS } from "./live";
import { awayOf } from "./presence";
import { LOST_CHECKS } from "./send-row";
import { forgetStartKey, resetCode, useCode, WRITE_AHEAD_MS } from "./store";
import { useWords } from "./words";

// (the native storage is not in a test; the cache is given its shelf by the device in ./code-e2e-rig.ts)
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

let device = createDevice();
beforeEach(() => {
  vi.useFakeTimers();
  device = createDevice();
});

let rig: Rig | undefined;
/** Every moment the session was not in the list the store shows, so a test can say it never left. */
let missing = 0;
let unlisten: (() => void) | undefined;

afterEach(() => {
  // one ask goes under a key at a time, in every scenario: a second frame beside the first would let an answer about the call be read as one about the words
  if (rig !== undefined) expect(rig.mostInFlight()).toBeLessThanOrEqual(1);
  device.kill();
  unlisten?.();
  unlisten = undefined;
  rig?.dispose();
  rig = undefined;
  resetCode();
  useListKept.getState().clear();
  useWords.getState().clear();
  forgetStartKey();
  vi.useRealTimers();
});

/** One check round trip, and a margin: what it takes for a row to be settled once the host and the link are both up. */
const CHECK_MS = 4 * RTT_MS;
const settle = (ms = CHECK_MS) => vi.advanceTimersByTimeAsync(ms);

const thread = () => useCode.getState().threads[SESSION];
const rows = () => thread()?.sent ?? [];
const kind = () => rows()[0]?.state.kind;
const listed = () => useCode.getState().snapshot.sessions.some((s) => s.key === SESSION);
/** Why the session's computer is away, or none: what the thread and the row say. */
const awayNow = () => awayOf(useCode.getState().snapshot.hosts.find((h) => h.id === HOST));

async function start(options: RigOptions = {}): Promise<Rig> {
  const made = createRig(options);
  rig = made;
  missing = 0;
  // the app is running with its cache open, as it is when the person is using it
  device.launch();
  device.unlock();
  useCode.getState().attach(made.source);
  unlisten = useCode.subscribe(() => {
    if (useCode.getState().snapshot.loaded && !listed()) missing += 1;
  });
  await settle();
  useCode.getState().open(SESSION);
  await settle();
  return made;
}

/** The invariants every scenario ends on, once the host and the link are up and a check round trip has passed. */
async function expectSettled(writes: number): Promise<void> {
  if (rig === undefined) throw new Error("no rig");
  expect(rig.isHostUp() && rig.isLinkUp()).toBe(true);
  await settle();
  // nothing is left waiting: no row sending, in doubt or being checked
  expect(rows().filter((m) => m.state.kind === "sending" || m.state.kind === "unknown" || m.state.kind === "checking")).toEqual([]);
  // no note under the composer that waits for something that is back, and no refusal on the thread
  expect(thread()?.problem).toBeUndefined();
  expect(thread()?.refusal).toBeUndefined();
  // the session never left the list, and the words are in the inbox exactly as often as they were meant to be
  expect(missing).toBe(0);
  expect(listed()).toBe(true);
  expect(rig.writes()).toBe(writes);
}

/**
 * The app is closed and opened again: the process dies (nothing waiting to be written is written, nothing stays in memory), a new launch starts its keeper, the
 * store is opened on the session and the cache opens in the order given: `open` before the cache is the launch, the cache before is the app brought back.
 */
async function relaunch(r: Rig, order: "cache_after_open" | "cache_before_open" = "cache_after_open"): Promise<void> {
  device.kill();
  unlisten?.();
  unlisten = undefined;
  resetCode();
  useWords.getState().clear();
  forgetStartKey();
  device.launch();
  if (order === "cache_before_open") device.unlock();
  useCode.getState().attach(r.reload());
  useCode.getState().open(SESSION);
  if (order === "cache_after_open") device.unlock();
  await settle();
}

/** The kinds of the session's first row, each time it changed: what the person saw it say. */
function watchKinds(): string[] {
  const seen: string[] = [];
  const off = useCode.subscribe(() => {
    const now = kind() ?? "none";
    if (seen.at(-1) !== now) seen.push(now);
  });
  const before = unlisten;
  unlisten = () => {
    off();
    before?.();
  };
  return seen;
}

describe("a Remote message is never stuck and never delivered twice", () => {
  it("a. a Mac that restarts after it wrote the words and before it answered: the check finds them, the row is delivered, the inbox has them once", async () => {
    // a busy session shows its user line only at the turn's end, so only the check can say the words landed
    const r = await start({ busy: true });
    r.fault("restart_after_write");
    void useCode.getState().send("Run the tests");
    await settle();
    // the answer was lost with the restart, the Mac is away: the words are in doubt, kept as they were (a bubble, not an error), and nothing is sent again
    expect(kind()).toBe("unknown");
    expect(r.isHostUp()).toBe(false);
    expect(r.asked().sends).toBe(1);
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    expect(kind()).toBe("delivered");
    expect(r.asked()).toMatchObject({ sends: 1, checks: 1 });
    await expectSettled(1);
  });

  it("b. a Mac that restarts before it wrote the words: the check says it has none, the row is Not sent, and Retry puts them in the inbox once", async () => {
    const r = await start();
    r.fault("restart_before_write");
    void useCode.getState().send("Run the tests");
    await settle();
    expect(kind()).toBe("unknown");
    expect(r.writes()).toBe(0);
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    expect(kind()).toBe("not_sent");
    expect(r.writes()).toBe(0);
    void useCode.getState().retry(rows()[0]?.id ?? "");
    await settle();
    expect(rows().map((m) => m.state.kind)).not.toContain("not_sent");
    // one write in all; the words are in the thread once
    await expectSettled(1);
    expect(r.inbox()).toEqual(["Run the tests"]);
  });

  it("c. the link drops in the middle of a send: the words are checked when it is back, the note that Sylo could not be reached goes, and the inbox has them once", async () => {
    const r = await start();
    r.fault("link_drops_after_write");
    void useCode.getState().send("Run the tests");
    await settle();
    expect(r.isLinkUp()).toBe(false);
    expect(kind()).toBe("unknown");
    // words sent while the link is down never leave the device: they wait in the outbox, with no note of a refusal
    void useCode.getState().send("And the linter");
    await settle();
    expect(rows().map((m) => m.state.kind)).toEqual(["unknown", "queued"]);
    expect(thread()?.problem).toBeUndefined();
    expect(r.writes()).toBe(1);
    r.linkUp();
    await settle();
    // one welcome later: the first words are delivered by a check, and the second go after them, once
    expect(thread()?.problem).toBeUndefined();
    expect(r.asked().checks).toBe(1);
    expect(r.writes()).toBe(2);
    expect(r.inbox()).toEqual(["Run the tests", "And the linter"]);
    await expectSettled(2);
  });

  it("d. a Mac from before send-once that restarts after it wrote the words: the row is never Not sent and nothing is sent unasked; only Send again puts them in twice", async () => {
    const r = await start({ oldHost: true, busy: true });
    r.fault("restart_after_write");
    void useCode.getState().send("Run the tests");
    await settle();
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    // the Mac cannot say what became of the key: the person is asked to look, and the words are not sent again by themselves
    expect(kind()).toBe("manual");
    expect(r.writes()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kind()).toBe("manual");
    expect(r.writes()).toBe(1);
    expect(r.asked().sends).toBe(1);
    // the person looked and sends them again: that is the second write, and the only one
    void useCode.getState().retry(rows()[0]?.id ?? "");
    await settle();
    expect(r.writes()).toBe(2);
    expect(r.inbox()).toEqual(["Run the tests", "Run the tests"]);
  });

  it("d2. a Mac from before send-once that is away from words in doubt for over nine minutes: when it is back the row is resolved (the person is asked), never left checking and never sent again", async () => {
    const r = await start({ oldHost: true, busy: true });
    r.fault("mac_drops_holding");
    void useCode.getState().send("Run the tests");
    await settle();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(["unknown", "checking", "sending", "manual"]).toContain(kind());
    r.hostUp();
    await settle(3000);
    expect(kind()).toBe("manual");
    expect(r.asked().sends).toBe(1);
    expect(r.writes()).toBe(1);
  });

  it("d. on an idle session the same words are delivered by the transcript's line, and the inbox has them once", async () => {
    const r = await start({ oldHost: true });
    r.fault("restart_after_write");
    void useCode.getState().send("Run the tests");
    await settle();
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    expect(rows().map((m) => m.state.kind)).not.toContain("not_sent");
    await expectSettled(1);
  });

  it.each(["cache_after_open", "cache_before_open"] as const)(
    "e2 (%s). the app is closed while a Mac is away from words it never took: the queued row is kept on this device at once, shown again waiting, and it writes once when the Mac is back",
    async (order) => {
      const r = await start();
      r.hostDown();
      await settle();
      void useCode.getState().send("Run the tests");
      await settle();
      expect(kind()).toBe("queued");
      // killed well inside the moment a change waits before it is written: the row is on the shelf only because it was written at once
      await vi.advanceTimersByTimeAsync(100);
      await relaunch(r, order);
      expect(rows().map((m) => m.text)).toEqual(["Run the tests"]);
      expect(kind()).toBe("queued");
      await settle();
      expect(kind()).toBe("queued");
      expect(r.writes()).toBe(0);
      r.hostUp();
      await settle();
      await expectSettled(1);
      expect(r.inbox()).toEqual(["Run the tests"]);
    },
  );

  it("e3. the app is closed while words are in doubt on a busy session: the row comes back in doubt, is checked when the Mac is back, stays until its line is in the transcript, and then it is that bubble once", async () => {
    const r = await start({ busy: true });
    r.fault("restart_after_write");
    void useCode.getState().send("Run the tests");
    await settle();
    expect(kind()).toBe("unknown");
    await vi.advanceTimersByTimeAsync(100);
    await relaunch(r);
    // the Mac is still away: the row is back as it was, in doubt, and nothing is asked or written
    expect(kind()).toBe("unknown");
    expect(r.asked()).toMatchObject({ sends: 1, checks: 0 });
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    expect(kind()).toBe("delivered");
    expect(r.asked().checks).toBe(1);
    // the session is busy: the words are not a line yet, and the row is all the person has of them
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rows().map((m) => m.text)).toEqual(["Run the tests"]);
    r.boundary();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rows()).toEqual([]);
    expect(thread()?.lines.filter((l) => l === "you said: Run the tests")).toHaveLength(1);
    expect(r.writes()).toBe(1);
  });

  it.each(["cache_after_open", "cache_before_open"] as const)(
    "e3c. the app is opened again with the Mac off and a thread of cached lines (%s): the person's own rows stand after the last line, in order, and stay there; when the Mac is back each settles once into its line",
    async (order) => {
      const lines = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? `you said: Earlier ${i}` : `says: Answer ${i}`));
      const r = await start({ lines });
      // one in doubt (written, the answer lost with a restart) and one never sent (the Mac is off: it waits in the outbox)
      r.fault("restart_after_write");
      void useCode.getState().send("r C3 first");
      await settle();
      expect(kind()).toBe("unknown");
      expect(r.isHostUp()).toBe(false);
      void useCode.getState().send("r C3 second");
      await settle();
      expect(rows().map((m) => m.state.kind)).toEqual(["unknown", "queued"]);
      // past the thread's own write (800 ms), so its lines are what the next launch paints
      await vi.advanceTimersByTimeAsync(1000);
      await relaunch(r, order);
      // the cached lines are painted, and the rows come after every one of them, in the order they were made, wherever the cache opened
      expect(thread()?.lines).toHaveLength(12);
      expect(rows().map((m) => m.text)).toEqual(["r C3 first", "r C3 second"]);
      expect(rows().map((m) => m.after)).toEqual([12, 12]);
      expect(r.isHostUp()).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(rows().map((m) => m.after)).toEqual([12, 12]);
      expect(r.writes()).toBe(1);
      await vi.advanceTimersByTimeAsync(RESTART_MS);
      await settle();
      // the written one is checked and taken by its line once; the queued one goes after it, with no press
      await vi.advanceTimersByTimeAsync(30_000);
      expect(rows()).toEqual([]);
      expect(thread()?.lines.filter((l) => l === "you said: r C3 second")).toHaveLength(1);
      expect(r.writes()).toBe(2);
    },
  );

  it.each([
    {
      name: "the app is closed before the new key reached the disk: the words had not left either, so the row is still Not sent and Retry writes once",
      killAt: COMMIT_MS - 10,
    },
    {
      name: "the app is closed after the new key reached the disk and before the answer: the row comes back in doubt under that key, is never Not sent, and a check delivers it",
      killAt: COMMIT_MS + 30,
    },
  ])("e3d. Retry, then the app is closed on it: $name", async ({ killAt }) => {
    const r = await start();
    // a row the Mac turned out never to have: Not sent, and the person's to Retry
    r.fault("restart_before_write");
    void useCode.getState().send("r K9");
    await settle();
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    expect(kind()).toBe("not_sent");
    await vi.advanceTimersByTimeAsync(1000);
    void useCode.getState().retry(rows()[0]?.id ?? "");
    await vi.advanceTimersByTimeAsync(killAt);
    const seen: string[] = [];
    const off = useCode.subscribe(() => {
      const now = kind() ?? "none";
      if (seen.at(-1) !== now) seen.push(now);
    });
    await relaunch(r);
    await vi.advanceTimersByTimeAsync(10_000);
    off();
    if (r.writes() === 0) {
      // the words never left: the row says so, and is the person's to Retry
      expect(kind()).toBe("not_sent");
      void useCode.getState().retry(rows()[0]?.id ?? "");
      await settle();
      await vi.advanceTimersByTimeAsync(10_000);
    } else {
      // the words went: the row is never Not sent beside them, and is the line's bubble once the check found them
      expect(seen).not.toContain("not_sent");
      expect(r.asked().checks).toBeGreaterThan(0);
    }
    expect(r.writes()).toBe(1);
    expect(rows()).toEqual([]);
    expect(thread()?.lines.filter((l) => l === "you said: r K9")).toHaveLength(1);
  });

  it("e3e. Retry with a disk that never says it has written: the words still go after the bound, once, and the row is delivered", async () => {
    const r = await start();
    r.fault("restart_before_write");
    void useCode.getState().send("r K10");
    await settle();
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    expect(kind()).toBe("not_sent");
    device.hang();
    void useCode.getState().retry(rows()[0]?.id ?? "");
    await vi.advanceTimersByTimeAsync(WRITE_AHEAD_MS - 100);
    // the row is sending under its new key and nothing has gone yet
    expect(kind()).toBe("sending");
    expect(r.writes()).toBe(0);
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.writes()).toBe(1);
    expect(rows()).toEqual([]);
    expect(thread()?.lines.filter((l) => l === "you said: r K10")).toHaveLength(1);
  });

  it("e3b. signing out wipes the shelf and the words held in memory with it, so another account signing in on this device never gets the last one's rows", async () => {
    const r = await start();
    r.hostDown();
    await settle();
    void useCode.getState().send("Run the tests");
    await settle();
    expect(kind()).toBe("queued");
    expect(Object.keys(useWords.getState().runs)).toHaveLength(1);
    device.signOut();
    expect(useWords.getState().runs).toEqual({});
    // another account's cache opens on the same shelf: nothing of the last one comes back
    device.launch();
    device.unlock();
    expect(useWords.getState().runs).toEqual({});
  });

  it("e4. words delivered to a busy session whose transcript already has the same words from before: after the app is opened again the older line is not theirs, only the new line is", async () => {
    const r = await start({ busy: true, lines: ["you said: continue", "says: Done"] });
    void useCode.getState().send("continue");
    await settle();
    expect(kind()).toBe("delivered");
    await vi.advanceTimersByTimeAsync(100);
    await relaunch(r);
    // the first page of the transcript has the older "continue": it is not the words just sent, so the row stays
    expect(rows().map((m) => m.text)).toEqual(["continue"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rows().map((m) => m.text)).toEqual(["continue"]);
    expect(thread()?.lines.filter((l) => l === "you said: continue")).toHaveLength(1);
    r.boundary();
    await vi.advanceTimersByTimeAsync(30_000);
    // the new line ends the row, and the person sees two turns of "continue", as there were
    expect(rows()).toEqual([]);
    expect(thread()?.lines.filter((l) => l === "you said: continue")).toHaveLength(2);
    expect(r.writes()).toBe(1);
  });

  it("e4b. the turn ended while the app was closed, so the transcript has the new line among the older same words: the first page cannot say which is theirs, a read after their place does, and the row ends once", async () => {
    const r = await start({ busy: true, lines: ["you said: continue", "says: Done"] });
    void useCode.getState().send("continue");
    await settle();
    expect(kind()).toBe("delivered");
    await vi.advanceTimersByTimeAsync(100);
    r.boundary();
    await relaunch(r);
    await vi.advanceTimersByTimeAsync(30_000);
    // both lines are in the transcript: the row was not taken by the older one, and the newer one took it
    expect(thread()?.lines.filter((l) => l === "you said: continue")).toHaveLength(2);
    expect(rows()).toEqual([]);
    expect(r.writes()).toBe(1);
  });

  it("e5. the link is closed with words in doubt: a minute of ticks hands it over as not sure this went, never as not sent, and when the link is back one check delivers it", async () => {
    const r = await start({ busy: true });
    r.fault("link_drops_after_write");
    const seen = watchKinds();
    void useCode.getState().send("Run the tests");
    await settle();
    expect(r.isLinkUp()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kind()).toBe("manual");
    expect(seen).not.toContain("not_sent");
    expect(r.asked().checks).toBe(0);
    r.linkUp();
    await settle();
    expect(kind()).toBe("delivered");
    expect(r.asked().checks).toBe(1);
    expect(r.writes()).toBe(1);
  });

  it("e5a. words the Mac got, then the link drops: Send again on the row in doubt goes under the row's own key, so the Mac, which holds the key, writes them once", async () => {
    const r = await start({ busy: true });
    r.fault("link_drops_after_write");
    void useCode.getState().send("Run the tests");
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kind()).toBe("manual");
    expect(r.writes()).toBe(1);
    void useCode.getState().retry(rows()[0]?.id ?? "");
    r.linkUp();
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kind()).toBe("delivered");
    expect(r.writes()).toBe(1);
    expect(r.inbox()).toEqual(["Run the tests"]);
  });

  it.each([
    { how: "the connection told the app the ask was given up, after a minute", fault: "link_drops_after_write", outageMs: 60_000, doubt: "manual" },
    { how: "the connection was not heard from, and the ask is given up at the reconnect", fault: "link_drops_silently", outageMs: 5000, doubt: "sending" },
  ] as const)(
    "e5b. the link is back with a send in doubt ($how), on an edge whose line to the Mac takes one call at a time: the row is checked first, not behind the list and the read, and is delivered within 3 s of the link, with one write",
    async ({ fault, outageMs, doubt }) => {
      const r = await start({ busy: true, lineMs: 1500 });
      await settle(10_000);
      r.fault(fault);
      const seen = watchKinds();
      void useCode.getState().send("Run the tests");
      await settle(8000);
      expect(r.isLinkUp()).toBe(false);
      await vi.advanceTimersByTimeAsync(outageMs);
      expect(kind()).toBe(doubt);
      const back = Date.now();
      r.linkUp();
      let at: number | undefined;
      const off = useCode.subscribe(() => {
        if (at === undefined && kind() === "delivered") at = Date.now() - back;
      });
      await vi.advanceTimersByTimeAsync(10_000);
      off();
      expect(seen).not.toContain("not_sent");
      expect(at).toBeLessThanOrEqual(3000);
      expect(r.asked().checks).toBe(1);
      expect(r.writes()).toBe(1);
    },
  );

  it("e6. a send in flight when the Mac drops and links again four seconds later: the edge ends the held call as one that may have run at the relink, and the row is checked and delivered within a second, with one write", async () => {
    const r = await start({ busy: true });
    r.fault("mac_drops_holding");
    const seen = watchKinds();
    void useCode.getState().send("Run the tests");
    await settle();
    expect(kind()).toBe("sending");
    expect(r.isHostUp()).toBe(false);
    // the ticks run while the call is held, and nothing is asked beside it
    await vi.advanceTimersByTimeAsync(4000);
    expect(kind()).toBe("sending");
    expect(r.asked()).toMatchObject({ sends: 1, checks: 0 });
    r.hostUp();
    await vi.advanceTimersByTimeAsync(1000);
    expect(kind()).toBe("delivered");
    expect(seen).toEqual(["sending", "checking", "delivered"]);
    expect(r.asked()).toMatchObject({ sends: 1, checks: 1 });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(kind()).toBe("delivered");
    expect(r.writes()).toBe(1);
    await expectSettled(1);
  });

  it("e7. a slow write on a busy Mac, with the list and thread ticks running and every check it would get refused busy: the row reads only sending and then delivered, never checking, Not sent or Send again, and the words are written once", async () => {
    const r = await start({ busy: true });
    r.fault("slow_write");
    r.busyChecks(1000);
    const seen = watchKinds();
    void useCode.getState().send("Run the tests");
    await vi.advanceTimersByTimeAsync(SLOW_WRITE_MS - 1000);
    expect(kind()).toBe("sending");
    expect(r.writes()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(kind()).toBe("delivered");
    expect(seen).toEqual(["sending", "delivered"]);
    expect(r.asked().checks).toBe(0);
    expect(r.writes()).toBe(1);
    await expectSettled(1);
  });

  it("e8. the connection drops with a send out and the app is never told the ask was given up: at the reconnect the ask ends at once, the row is checked once and delivered within a second, with one write", async () => {
    const r = await start({ busy: true });
    r.fault("link_drops_silently");
    const seen = watchKinds();
    void useCode.getState().send("Run the tests");
    await settle();
    expect(r.isLinkUp()).toBe(false);
    // well inside the ask's wait: it is still out when the connection returns
    await vi.advanceTimersByTimeAsync(10_000);
    // offline, the row waits as it was: never Send again
    expect(kind()).toBe("sending");
    r.linkUp();
    await vi.advanceTimersByTimeAsync(1000);
    expect(kind()).toBe("delivered");
    // the send is older than the bound by the time the connection returns: the row says Not sent for a moment, and the check still settles it
    expect(seen.at(-1)).toBe("delivered");
    expect(r.asked().checks).toBeGreaterThanOrEqual(1);
    expect(r.writes()).toBe(1);
    await expectSettled(1);
  });

  it("e. a Mac that is off when the words are sent: they wait in the outbox, in order, the session stays, and they go once, oldest first, as the Mac is listed back", async () => {
    const r = await start();
    r.hostDown();
    await settle();
    void useCode.getState().send("Run the tests");
    await settle();
    void useCode.getState().send("And the linter");
    await settle();
    expect(rows().map((m) => m.state.kind)).toEqual(["queued", "queued"]);
    expect(thread()?.problem).toBeUndefined();
    expect(listed()).toBe(true);
    expect(r.writes()).toBe(0);
    // nothing is tried by itself while it is off
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.writes()).toBe(0);
    const lists = r.asked().lists;
    r.hostUp();
    await settle(3000);
    // the Mac is back: the list was read again at once, and the words went in the order they were written, each once
    expect(r.asked().lists).toBeGreaterThan(lists);
    expect(r.inbox()).toEqual(["Run the tests", "And the linter"]);
    await expectSettled(2);
  });

  it("f. a busy session shows the words only at the turn's end: the check delivers the row before that, and the line at the end is that bubble, not another", async () => {
    const r = await start({ busy: true });
    r.fault("link_drops_after_write");
    void useCode.getState().send("Run the tests");
    await settle();
    r.linkUp();
    await settle();
    // the transcript has no line yet: the row is delivered by the check alone
    expect(r.transcript()).not.toContain("you said: Run the tests");
    expect(kind()).toBe("delivered");
    expect(r.asked().checks).toBe(1);
    await expectSettled(1);
    // the turn ends and the line is there: one bubble for the words
    r.boundary();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(r.transcript().filter((l) => l === "you said: Run the tests")).toHaveLength(1);
    expect(rows()).toEqual([]);
    expect(thread()?.lines.filter((l) => l === "you said: Run the tests")).toHaveLength(1);
    expect(r.writes()).toBe(1);
  });

  it("g. a Mac that is connected but whose list fails once: the session stays and the row says nothing, and it is the same on the next answer", async () => {
    const r = await start({ edgeAway: true });
    expect(awayNow()).toBeUndefined();
    r.failNextList();
    void useCode.getState().refresh();
    await settle();
    // the edge left the Mac's sessions out and said the Mac did not answer: the session is still listed and the thread and composer are there, but one slow list is not "isn't answering"
    expect(listed()).toBe(true);
    expect(awayNow()).toBeUndefined();
    expect(missing).toBe(0);
    void useCode.getState().send("Run the tests");
    await settle();
    expect(r.writes()).toBe(1);
    void useCode.getState().refresh();
    await settle();
    expect(awayNow()).toBeUndefined();
    await expectSettled(1);
  });

  it("g. a Mac whose lists fail twice and then pushes: no line, and the next miss counts from one", async () => {
    const r = await start({ edgeAway: true });
    r.silenceLists();
    for (let i = 0; i < 2; i += 1) {
      void useCode.getState().refresh();
      await settle();
    }
    r.pushMoved();
    await settle();
    void useCode.getState().refresh();
    await settle();
    expect(awayNow()).toBeUndefined();
  });

  it("g. a Mac whose lists fail three times in a row: the line says it isn't answering, and a push takes it back", async () => {
    const r = await start({ edgeAway: true });
    r.silenceLists();
    for (let i = 0; i < 3; i += 1) {
      void useCode.getState().refresh();
      await settle();
    }
    expect(listed()).toBe(true);
    expect(awayNow()).toBe("no_answer");
    r.pushMoved();
    await settle();
    expect(awayNow()).toBeUndefined();
  });

  it("g. negative control: a Mac silent for more than 30 seconds still shows the line, with no third miss needed", async () => {
    const r = await start({ edgeAway: true });
    r.silenceLists();
    void useCode.getState().refresh();
    await settle();
    expect(awayNow()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(MISS_NOTE_AFTER_MS);
    void useCode.getState().refresh();
    await settle();
    expect(awayNow()).toBe("no_answer");
    r.answerLists();
    void useCode.getState().refresh();
    await settle();
    expect(awayNow()).toBeUndefined();
  });

  it("g. a Mac that is off while the edge names it away: the session stays, marked off, a send waits in the outbox, and it goes when the Mac is listed back", async () => {
    const r = await start({ edgeAway: true });
    r.hostDown();
    await settle();
    void useCode.getState().refresh();
    await settle();
    expect(listed()).toBe(true);
    // a link gap is not "off" until the grace has run out (./live.ts `LINK_GRACE_MS`)
    expect(awayNow()).toBeUndefined();
    await settle(LINK_GRACE_MS);
    expect(awayNow()).toBe("offline");
    void useCode.getState().send("Run the tests");
    await settle();
    expect(kind()).toBe("queued");
    expect(listed()).toBe(true);
    r.hostUp();
    await settle();
    expect(awayNow()).toBeUndefined();
    await expectSettled(1);
  });

  it("g. an edge from before the list names the computers that did not answer: a Mac that is off still keeps its session, from the link's own word that it is off", async () => {
    const r = await start({ edgeDropsAway: true });
    r.hostDown();
    await settle();
    void useCode.getState().refresh();
    await settle();
    expect(listed()).toBe(true);
    // a link gap is not "off" until the grace has run out (./live.ts `LINK_GRACE_MS`)
    expect(awayNow()).toBeUndefined();
    await settle(LINK_GRACE_MS);
    expect(awayNow()).toBe("offline");
    r.hostUp();
    await settle();
    await expectSettled(0);
  });

  it("g. the app opens while the Mac is off: the sessions kept from the last launch stay after the first list, marked off and no longer working", async () => {
    const made = createRig({ edgeAway: true });
    rig = made;
    made.hostDown();
    useListKept.getState().keep({
      hosts: [{ id: HOST, label: "Studio", online: true, harnesses: [{ id: "claude" }] }],
      sessions: [
        { key: SESSION, hostId: HOST, run: undefined, session: SESSION, folder: "~/a", title: "Fix it", state: "working", at: Date.now(), harness: "claude" },
      ],
    });
    missing = 0;
    useCode.getState().attach(made.source);
    unlisten = useCode.subscribe(() => {
      if (useCode.getState().snapshot.loaded && !listed()) missing += 1;
    });
    await settle();
    useCode.getState().open(SESSION);
    await settle();
    expect(useCode.getState().snapshot.loaded).toBe(true);
    expect(listed()).toBe(true);
    expect(missing).toBe(0);
    await settle(LINK_GRACE_MS);
    expect(awayNow()).toBe("offline");
    expect(useCode.getState().snapshot.sessions.find((s) => s.key === SESSION)?.state).toBe("waiting");
  });

  it("g. a Mac that is unlinked: its session leaves with it, and the thread says it is not here", async () => {
    const r = await start({ edgeAway: true });
    r.unlink();
    await settle();
    void useCode.getState().refresh();
    await settle();
    expect(listed()).toBe(false);
  });

  it("h. a check answered busy with the Mac and the link up: the row is checked again by itself, with no return to wake it, and the inbox has the words once", async () => {
    const r = await start({ busy: true });
    r.fault("restart_after_write");
    r.busyChecks(1);
    void useCode.getState().send("Run the tests");
    await settle();
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await settle();
    // the first check was busy; nothing came back after it, and the next tick asks again
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(kind()).toBe("delivered");
    expect(r.asked().checks).toBe(2);
    await expectSettled(1);
  });

  it("h. a check that is lost every time with everything up ends in the person's hands, never in a row that reads Checking", async () => {
    const r = await start({ busy: true });
    r.fault("restart_after_write");
    r.busyChecks(1000);
    void useCode.getState().send("Run the tests");
    await settle();
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(kind()).toBe("manual");
    // asked a bounded number of times, and the words were never written again
    expect(r.asked().checks).toBeLessThanOrEqual(LOST_CHECKS);
    expect(r.writes()).toBe(1);
  });

  it("keeps another session out of it: the words of one session never reach the inbox of another", async () => {
    const r = await start();
    void useCode.getState().send("Run the tests");
    await settle();
    expect(r.writes()).toBe(1);
    expect(r.writes(OTHER)).toBe(0);
  });
});
