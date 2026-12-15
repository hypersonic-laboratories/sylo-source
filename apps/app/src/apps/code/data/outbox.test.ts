/**
 * The send guard: the words are written to the device (sealed) before the frame goes, the same key rides every try, and a relaunch between the send and its
 * answer asks the Mac once and sends once, so exactly one block lands.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { userItemOf } from "../thread/items";
import { closeCodeCache, codeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import {
  blockKeyOf,
  keysOf,
  LAND_SKEW_MS,
  landedSends,
  landing,
  passedSends,
  readStoredSends,
  resendOrder,
  SETTLED_AFTER_MS,
  sendFailureText,
  serialPasses,
  storedSends,
  wordsOf,
} from "./outbox";
import { resetOutboxes } from "./outboxes";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type SendVia } from "./transport";
import { HELD_RETRY_MS, LIVE_WINDOW_MS, type ThreadState, useThread } from "./useThread";
import type { Block, WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const ID = "h1.s1";
let root: HookRoot;
let mac: FakeMac;
let last: ThreadState | undefined;

function Screen({ transport, companion }: { transport: ReturnType<typeof createTransport>; companion?: boolean }) {
  last = useThread(KEY, { transport, companion });
  return null;
}
// a live frame after another waits for the stream's window to end before it is drawn
const windowEnds = async () => {
  await new Promise((r) => setTimeout(r, LIVE_WINDOW_MS + 20));
  await settle();
};
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  root.flush();
};

/** What the device keeps for the thread under test: its sends. */
const onDisk = () => readStoredSends(codeCache()?.readOutbox(ID));

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  root = hookRoot();
  mac = createFakeMac({ blocks: Array.from({ length: 4 }, (_, i) => blockN(i)) });
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
});

describe("a send", () => {
  it("is on the device before the frame goes, under a key that is not minted again", async () => {
    let onDiskWhenSent: unknown[] | undefined;
    const spy: SendVia = (k, a) => {
      onDiskWhenSent = onDisk();
      return mac.sendVia(k, a);
    };
    root.render(createElement(Screen, { transport: createTransport(mac.link, spy) }));
    await settle();
    await last?.send("hello there");
    await settle();
    expect(onDiskWhenSent).toHaveLength(1);
    const kept = onDiskWhenSent?.[0] as { key: string; text: string };
    expect(kept.text).toBe("hello there");
    expect(mac.sends.map((s) => s.key)).toEqual([kept.key]);
    // it landed as a block carrying the key; the pending copy is gone and so is the outbox entry
    expect(mac.blocks.filter((b) => b.key === blockKeyOf(kept.key))).toHaveLength(1);
    expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(0);
    expect(onDisk()).toEqual([]);
  });

  it("killed between the send and its answer, a relaunch asks once, sends the same key once, and one block lands", async () => {
    mac.lose(1);
    root.render(createElement(Screen, { transport: createTransport(mac.link, mac.sendVia) }));
    await settle();
    await last?.send("keep me");
    await settle();
    // the frame never reached the Mac: nothing was written, the words wait on the device
    expect(mac.blocks.filter((b) => b.key)).toHaveLength(0);
    const waiting = onDisk() as { key: string }[];
    expect(waiting).toHaveLength(1);
    const key = (waiting[0] as { key: string }).key;
    root.unmount();

    // the relaunch: a new root, a new transport, the same device cache
    root = hookRoot();
    root.render(createElement(Screen, { transport: createTransport(mac.link, mac.sendVia) }));
    await settle();
    await settle();
    expect(mac.sends).toEqual([
      { key, again: "check" },
      { key, again: "send" },
    ]);
    expect(mac.blocks.filter((b) => b.key === blockKeyOf(key))).toHaveLength(1);
    expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(0);
    expect(onDisk()).toEqual([]);
  });

  it("a relaunch after the Mac did write it only checks: nothing is sent again", async () => {
    root.render(createElement(Screen, { transport: createTransport(mac.link, mac.sendVia) }));
    await settle();
    // written by the Mac, answer lost on the way back: the entry is still on the device
    await mac.sendVia(KEY, { key: "k-written", text: "already there" });
    const entry = { key: "k-written", text: "already there", at: 1 };
    codeCache()?.writeOutbox(ID, [entry]);
    root.unmount();
    // a relaunch: nothing of the last process is in memory
    resetOutboxes();
    root = hookRoot();
    mac.sends.length = 0;
    root.render(createElement(Screen, { transport: createTransport(mac.link, mac.sendVia) }));
    await settle();
    await settle();
    expect(mac.sends).toEqual([{ key: "k-written", again: "check" }]);
    expect(mac.blocks.filter((b) => b.key === blockKeyOf("k-written"))).toHaveLength(1);
    expect(onDisk()).toEqual([]);
  });
});

describe("rows_never_leave_while_taken", () => {
  it("rows_never_leave_while_taken: a burst after a keyed turn's words keeps every row until its own block draws", async () => {
    // the busy turn's own words (keyed, written half a second before the sends) and its tool; the computer answers `written` and writes nothing the sends could land on
    const busy = blockN(10, { role: "user", text: "BUSY3", key: blockKeyOf("busy"), ts: new Date(Date.now() - 500).toISOString() });
    const tool = blockN(11, { role: "assistant", kind: "tool_use", text: undefined, tool: { name: "Bash", id: "t1", input: {} } });
    mac = createFakeMac({ blocks: [busy, tool] });
    const keys: string[] = [];
    const quiet: SendVia = async (_k, a) => {
      if (a.again !== "check") keys.push(a.key);
      return { state: "written" };
    };
    const renders: ThreadState["rows"][] = [];
    function Watch() {
      last = useThread(KEY, { transport: createTransport(mac.link, quiet) });
      renders.push(last.rows);
      return null;
    }
    root.render(createElement(Watch));
    await settle();
    for (const text of ["ONE", "TWO", "THREE"]) await last?.send(text);
    await settle();
    expect(keys).toHaveLength(3);
    const shown = (rows: ThreadState["rows"], key: string) => rows.some((r) => r.kind === "user" && (r.key === key || r.key === blockKeyOf(key)));
    const first = renders.findIndex((r) => r.some((x) => x.kind === "user" && x.pending));
    expect(first).toBeGreaterThanOrEqual(0);
    // every render from the first one a row was in: each send is a pending row or a block row
    for (const key of keys) for (const rows of renders.slice(renders.findIndex((r) => shown(r, key)))) expect(shown(rows, key)).toBe(true);
    expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(3);
    // each block lands: the pending row leaves in the same render its block row appears, never before
    const before = renders.length;
    for (const [i, key] of keys.entries()) {
      mac.push(blockN(20 + i * 2, { role: "user", text: `T${i}`, key: blockKeyOf(key) }));
      await windowEnds();
    }
    expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(0);
    for (const key of keys)
      for (const rows of renders.slice(before))
        if (rows.some((r) => r.kind === "user" && r.key === blockKeyOf(key)) === false) expect(shown(rows, key)).toBe(true);
    for (const key of keys) expect(shown(last?.rows ?? [], key)).toBe(true);
  });
});

describe("a taken send the thread's window has moved past", () => {
  // the computer wrote the words and the session took them mid-turn long ago: the block that landed them is on an earlier page, and a restart restored the entry
  const quiet: SendVia = async () => ({ state: "written" });
  const restored = (at: number) => {
    codeCache()?.writeOutbox(ID, [{ key: "k-old", text: "taken mid turn", at, tried: true }]);
    resetOutboxes();
  };
  const pendingRows = () => last?.rows.filter((r) => r.kind === "user" && r.pending) ?? [];
  // the blocks are stamped on the fixture's day: the clock stands a minute after them, so the computer's day has not gone
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-11-11T10:01:00Z") }));
  afterEach(() => vi.useRealTimers());

  it("leaves the thread, and the device, once the blocks held begin after it", async () => {
    // six blocks stamped 2026-11-11T10:00, a window of the last two: older ones are behind it
    mac = createFakeMac({ blocks: Array.from({ length: 6 }, (_, i) => blockN(i)), tail: 2 });
    restored(Date.parse("2026-11-11T09:00:00Z"));
    root.render(createElement(Screen, { transport: createTransport(mac.link, quiet) }));
    await settle();
    await settle();
    expect(last?.hasOlder).toBe(true);
    expect(pendingRows()).toHaveLength(0);
    expect(onDisk()).toEqual([]);
  });

  it("stays while the blocks held reach back to it, as Delivered, until its own block lands", async () => {
    mac = createFakeMac({ blocks: Array.from({ length: 6 }, (_, i) => blockN(i)) });
    restored(Date.parse("2026-11-11T10:00:02Z"));
    root.render(createElement(Screen, { transport: createTransport(mac.link, quiet) }));
    await settle();
    await settle();
    expect(pendingRows()).toHaveLength(1);
    mac.push(blockN(20, { role: "user", text: "taken mid turn", key: blockKeyOf("k-old") }));
    await windowEnds();
    expect(pendingRows()).toHaveLength(0);
  });

  it("is decided by passedSends: only a taken send, only with a window that has older behind it or a day gone", () => {
    const at = Date.parse("2026-11-11T09:00:00Z");
    const blocks = [blockN(2), blockN(4)];
    const taken = { key: "t", text: "x", at, taken: true as const };
    const unanswered = { key: "u", text: "x", at };
    expect([...passedSends([taken, unanswered], blocks, true, at + 1000)]).toEqual(["t"]);
    expect([...passedSends([taken], blocks, false, at + 1000)]).toEqual([]);
    expect([...passedSends([taken], [], true, at + 1000)]).toEqual([]);
    expect([...passedSends([taken], blocks, true, Date.parse("2026-11-11T10:00:00Z") - 1)].length).toBe(1);
    expect([...passedSends([taken], blocks, false, at + SETTLED_AFTER_MS + 1)]).toEqual(["t"]);
    expect([...passedSends([unanswered], blocks, false, at + SETTLED_AFTER_MS + 1)]).toEqual([]);
  });
});

describe("a landing that draws nothing", () => {
  it("rows_never_leave_while_taken: a keyed block no row is drawn from keeps the pending row, and it leaves when one is", async () => {
    const quiet: SendVia = async () => ({ state: "written" });
    root.render(createElement(Screen, { transport: createTransport(mac.link, quiet) }));
    await settle();
    await last?.send("ONE");
    await settle();
    const key = ((onDisk() ?? []) as { key: string }[])[0]?.key ?? "";
    mac.push(blockN(30, { role: "user", kind: "envelope", text: "x", key: blockKeyOf(key) }));
    await settle();
    expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(1);
    mac.push(blockN(32, { role: "user", text: "ONE", key: blockKeyOf(key) }));
    await windowEnds();
    expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(0);
    expect(last?.rows.some((r) => r.kind === "user" && r.key === blockKeyOf(key))).toBe(true);
  });
});

describe("a Remote-wrapped send", () => {
  it("lands from the block the Mac tags with its key while still marking from Remote, as the person's bubble in place", async () => {
    let sent = "";
    const send: SendVia = async (_k, a) => {
      sent = a.key;
      mac.push({
        ...blockN(30, { role: "user", text: "> A quote\n\nDo 1 and 2", from: "Remote", key: blockKeyOf(a.key), receipt: "read", ts: new Date().toISOString() }),
        id: "remote#0",
      });
      return { state: "written" };
    };
    root.render(createElement(Screen, { transport: createTransport(mac.link, send) }));
    await settle();
    await last?.send("Do 1 and 2");
    await windowEnds();
    expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(0);
    expect(last?.rows.some((r) => r.kind === "peer")).toBe(false);
    expect(last?.rows.find((r) => r.kind === "user" && r.key === blockKeyOf(sent))).toMatchObject({
      kind: "user",
      text: "> A quote\n\nDo 1 and 2",
      key: blockKeyOf(sent),
      receipt: "read",
    });
  });
});

describe("a send whose landed words carry no key", () => {
  // as a session takes words the Mac could not tag: the program's own record of a message from outside, in either of its wrappings
  const peer = (words: string) => `Another Claude session sent a message:\n${words}\n\nThis came from another Claude session, not typed by your user.`;
  const envelope = (words: string) => `<cross-session-message from="uds:/tmp/cc-socks/1.sock" from-name="Sylo">\n${words}\n</cross-session-message>`;
  for (const [kind, wrap] of [
    ["a session the Mac writes into (lead-in)", peer],
    ["a session another app runs (envelope)", envelope],
  ] as const) {
    it(`leaves Still sending once the words show, in ${kind}`, async () => {
      const untagged: SendVia = async (_k, a) => {
        mac.push({ ...blockN(900, { role: "user", text: wrap(a.text), ts: new Date().toISOString() }), id: "peer#0" });
        return { state: "written" };
      };
      root.render(createElement(Screen, { transport: createTransport(mac.link, untagged) }));
      await settle();
      await last?.send("ship it");
      await settle();
      expect(last?.rows.filter((r) => r.kind === "user" && r.pending)).toHaveLength(0);
      expect(onDisk()).toEqual([]);
    });
  }

  it("a send the computer answers as held for its inbound setting is offered Allow, not Retry", async () => {
    const held: SendVia = async () => ({ state: "refused", code: "not_allowed", detail: "held_inbound" });
    root.render(createElement(Screen, { transport: createTransport(mac.link, held) }));
    await settle();
    await last?.send("ship it");
    await settle();
    const row = last?.rows.find((r) => r.kind === "user" && r.pending);
    expect(row?.kind === "user" && row.failed).toBeFalsy();
    expect(row?.kind === "user" && row.held).toBe(true);
    expect(last?.held).toBe(true);
  });

  it("on a companion the held words stay queued and go by themselves once Allow is given elsewhere", async () => {
    vi.useFakeTimers();
    try {
      let allowed = false;
      const sends: string[] = [];
      const via: SendVia = async (k, a) => {
        sends.push(`${a.key}:${a.again}`);
        if (!allowed) return { state: "refused", code: "not_allowed", detail: "held" };
        return mac.sendVia(k, a);
      };
      root.render(createElement(Screen, { transport: createTransport(mac.link, via), companion: true }));
      await settle();
      await last?.send("ship it");
      await settle();
      expect(last?.held).toBe(true);
      // still held at the next try: the words stay queued and the prompt stays
      await vi.advanceTimersByTimeAsync(HELD_RETRY_MS);
      await settle();
      expect(last?.held).toBe(true);
      expect(onDisk()).toHaveLength(1);
      // Allow was given on a phone or computer: the next try is taken, the prompt goes, and the words land once
      allowed = true;
      await vi.advanceTimersByTimeAsync(HELD_RETRY_MS);
      await settle();
      await settle();
      expect(last?.held).toBe(false);
      expect(mac.blocks.filter((b) => b.key !== undefined && sends.some((s) => blockKeyOf(s.split(":")[0] as string) === b.key))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a companion's held resend sends only the oldest, under its own key, and a written answer clears every held send", async () => {
    vi.useFakeTimers();
    try {
      let allowed = false;
      const sends: string[] = [];
      const via: SendVia = async (k, a) => {
        sends.push(`${a.key}:${a.again}`);
        if (!allowed) return { state: "refused", code: "not_allowed", detail: "held" };
        return mac.sendVia(k, a);
      };
      root.render(createElement(Screen, { transport: createTransport(mac.link, via), companion: true }));
      await settle();
      await last?.send("first words");
      await settle();
      await vi.advanceTimersByTimeAsync(5);
      await last?.send("second words");
      await settle();
      expect(last?.held).toBe(true);
      const keys = (onDisk() ?? []).map((p) => (p as { key: string }).key);
      expect(keys).toHaveLength(2);
      const before = sends.length;
      // nothing goes before the period; then one resend of the oldest only, as a send of its own key
      await vi.advanceTimersByTimeAsync(HELD_RETRY_MS - 100);
      expect(sends.length).toBe(before);
      await vi.advanceTimersByTimeAsync(100);
      await settle();
      const resent = sends.slice(before);
      expect(resent).toEqual([`${keys[0]}:send`]);
      expect(last?.held).toBe(true);
      // the computer takes the oldest: the prompt goes for every held send, which then go in order
      allowed = true;
      await vi.advanceTimersByTimeAsync(HELD_RETRY_MS);
      await settle();
      await settle();
      expect(last?.held).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a held send says so, at once, and is not left on its way", async () => {
    const held: SendVia = async () => ({ state: "refused", code: "not_allowed", detail: "held" });
    root.render(createElement(Screen, { transport: createTransport(mac.link, held) }));
    await settle();
    await last?.send("ship it");
    await settle();
    // held is not failed: no "Not sent", Retry or Delete, only the Allow prompt, and the row is neither "Sending" nor failed
    const row = last?.rows.find((r) => r.kind === "user" && r.pending);
    expect(row?.kind === "user" && row.failed).toBeFalsy();
    expect(row?.kind === "user" && row.held).toBe(true);
    expect(last?.held).toBe(true);
    const item = row?.kind === "user" ? userItemOf(row, 0, []) : undefined;
    expect(item?.delivery).toBeUndefined();
    expect(sendFailureText("not_allowed", undefined, "held")).toContain("Send it from the app that runs it");
  });
});

describe("the outbox's rules", () => {
  it("a block carries the sha256 of remote-send:<requestId>, the key the edge gives the Mac", () => {
    expect(blockKeyOf("abc")).toBe("e2b17b1862abd9e1e7d0dcd7d149f3a478783f020387b4ccd1822aca3c3c3f60");
  });

  it("a message has landed when a block carries its key, and not for its words", () => {
    const blocks = [blockN(1, { key: blockKeyOf("k1") }), blockN(2, { text: "same words" })];
    expect(landing({ key: "k1", text: "x" }, keysOf(blocks))).toBe("landed");
    expect(landing({ key: "k2", text: "same words" }, keysOf(blocks))).toBe("unseen");
  });

  it("lands a send by the same words written since it, when no key came back, each block once", () => {
    const at = Date.parse("2026-11-12T10:00:00Z");
    const ts = (s: number) => new Date(at + s * 1000).toISOString();
    const blocks = [
      blockN(2, { text: "old words", ts: ts(-LAND_SKEW_MS / 1000 - 5) }),
      blockN(4, { text: "Another Claude session sent a message:\nfix it\n\nThis came from another Claude session.", ts: ts(1) }),
      blockN(6, { text: "with a picture\n\nAttachment 1 of 1: a.png (image/png)", ts: ts(2) }),
      blockN(8, { text: "your Sylo's", ts: ts(3), by: "sylo" }),
    ];
    const sends = [
      { key: "a", text: "fix it", at },
      { key: "b", text: "fix it", at: at + 1 },
      { key: "c", text: "with a picture", at },
      { key: "d", text: "old words", at },
      { key: "e", text: "your Sylo's", at },
    ];
    expect([...landedSends(sends, blocks).keys()].sort()).toEqual(["a", "c"]);
    expect(wordsOf('<cross-session-message from="x">\nhi there\n</cross-session-message>')).toBe("hi there");
  });

  it("reads the words of a send to a live session out of the envelope, its attributes and the note of files after the words", () => {
    const note = "The person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /p/.sylo-attachments/s/ab-a.webp (picture)";
    const framed = `Another Claude session sent a message:\n<cross-session-message from-name="Sylo" from-mode="bypass">\nMap card gets cut off like this\n\n${note}\n</cross-session-message>\n\nThis came from another Claude session - not typed by your user.`;
    expect(wordsOf(framed)).toBe(`Map card gets cut off like this\n\n${note}`);
    const at = Date.parse("2026-11-12T10:00:00Z");
    expect([
      ...landedSends([{ key: "a", text: "Map card gets cut off like this", at }], [blockN(2, { text: framed, ts: new Date(at + 1000).toISOString() })]).keys(),
    ]).toEqual(["a"]);
  });

  it("clears a send the computer wrote once a turn nobody keyed stands after its first frame and an answer after that, and not before", () => {
    const at = Date.parse("2026-11-12T10:00:00Z");
    const turn = blockN(2, { role: "user", text: "words the host cut", ts: new Date(at + 1000).toISOString() });
    const answer = blockN(4, { role: "assistant", text: "on it" });
    const send = { key: "a", text: "typed words", at, taken: true as const, sentAfter: blockN(0).order };
    const ids = (blocks: Block[], over: Partial<typeof send> = {}) => [...landedSends([{ ...send, ...over }], blocks).keys()];
    expect(ids([turn, answer])).toEqual(["a"]);
    expect(ids([turn])).toEqual([]);
    expect(ids([answer])).toEqual([]);
    expect(ids([turn, answer], { taken: undefined })).toEqual([]);
    // restored from the device: no frame position, so only a key or the words land it
    expect(ids([turn, answer], { sentAfter: undefined })).toEqual([]);
    // a turn held when the first frame left was written before the computer had it
    expect(ids([turn, answer], { sentAfter: blockN(2).order })).toEqual([]);
    // history that loaded after the frame left: an older turn, stamped before the send, is not its
    expect(ids([{ ...turn, ts: new Date(at - 60_000).toISOString() }, answer], { sentAfter: "" })).toEqual([]);
  });

  it("a_held_then_allowed_turn_stamped_just_before_the_resend_still_lands: the 1 s clock skew between the Mac and the phone", () => {
    const at = Date.parse("2026-11-12T10:00:00Z");
    const answer = blockN(4, { role: "assistant", text: "on it" });
    const send = { key: "a", text: "typed words", at, taken: true as const, sentAfter: blockN(0).order };
    const stamped = (ms: number) => blockN(2, { role: "user", text: "words the host cut", ts: new Date(at + ms).toISOString() });
    expect([...landedSends([send], [stamped(-500), answer]).keys()]).toEqual(["a"]);
    expect([...landedSends([send], [stamped(-1500), answer]).keys()]).toEqual([]);
  });

  it("a_keyless_turn_after_the_frame_left_lands", () => {
    const turn = blockN(6, { role: "user", text: "framed some other way", ts: new Date(2000).toISOString() });
    const answer = blockN(7, { role: "assistant", text: "ok" });
    const landed = landedSends([{ key: "a", text: "what was typed", at: 1000, taken: true, sentAfter: blockN(5).order }], [blockN(4), turn, answer]);
    expect(landed.get("a")).toBe(turn.id);
  });

  it("a_taken_burst_at_a_turns_start_stays", () => {
    // the turn that made the session busy: its own keyed words, written half a second before the three sends, then its tool
    const at = Date.parse("2026-11-21T13:13:58.300Z");
    const busy = blockN(2, { role: "user", text: "BUSY3", key: blockKeyOf("busy"), ts: new Date(at - 570).toISOString() });
    const tool = blockN(3, { role: "assistant", kind: "tool_use", text: undefined, tool: { name: "Bash", id: "t1", input: {} } });
    const sends = ["one", "two", "three"].map((text, i) => ({ key: text, text, at: at + i, taken: true as const, sentAfter: blockN(3).order }));
    expect(landedSends(sends, [busy, tool]).size).toBe(0);
  });

  it("a_keyed_block_after_the_frame_is_another_sends_own", () => {
    const theirs = blockN(6, { role: "user", text: "someone else's words", key: blockKeyOf("other") });
    const answer = blockN(7, { role: "assistant", text: "ok" });
    const send = { key: "a", text: "typed words", at: 1000, taken: true as const, sentAfter: blockN(5).order };
    expect(landedSends([send], [blockN(4), { ...theirs, ts: new Date(2000).toISOString() }, answer]).size).toBe(0);
  });

  it("a_tool_result_does_not_land_a_taken_send", () => {
    const result = blockN(4, { role: "user", kind: "tool_result", text: undefined });
    const next = blockN(5, { role: "assistant", kind: "tool_use", text: undefined, tool: { name: "Bash", id: "t2", input: {} } });
    const send = { key: "a", text: "typed words", at: 1000, taken: true as const, sentAfter: blockN(3).order };
    expect(landedSends([send], [blockN(3), { ...result, ts: new Date(2000).toISOString() }, next]).size).toBe(0);
  });

  it("goes again in the order it was sent, and a refused send waits for a person", () => {
    const sends = [
      { key: "b", at: 2 },
      { key: "a", at: 1 },
      { key: "c", at: 3, refused: true },
    ];
    expect(resendOrder(sends).map((s) => s.key)).toEqual(["a", "b"]);
    expect(storedSends(sends.map((s) => ({ ...s, text: s.key }))).map((s) => s.key)).toEqual(["b", "a", "c"]);
  });

  it("a refused send holds the ones typed after it until it is retried or discarded", () => {
    const sends = [
      { key: "two", at: 2 },
      { key: "one", at: 1, refused: true },
      { key: "three", at: 3 },
    ];
    expect(resendOrder(sends).map((s) => s.key)).toEqual([]);
    expect(resendOrder([{ key: "zero", at: 0 }, ...sends]).map((s) => s.key)).toEqual(["zero"]);
    // retried (no longer refused): the whole line goes again in order
    expect(resendOrder(sends.map((s) => ({ ...s, refused: false }))).map((s) => s.key)).toEqual(["one", "two", "three"]);
    // discarded: the rest go
    expect(resendOrder(sends.filter((s) => s.key !== "one")).map((s) => s.key)).toEqual(["two", "three"]);
  });

  it("runs the checks one after another, and asks again once if asked while running", async () => {
    const order: string[] = [];
    let release: (() => void) | undefined;
    const pass = serialPasses(
      () => ["a", "b"],
      (item) =>
        new Promise<boolean>((resolve) => {
          order.push(`start ${item}`);
          release = () => {
            order.push(`end ${item}`);
            resolve(true);
          };
        }),
      (item) => item,
    );
    const done = pass();
    void pass();
    await Promise.resolve();
    release?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(order.slice(0, 3)).toEqual(["start a", "end a", "start b"]);
    release?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    release?.();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    release?.();
    await done;
  });
});
