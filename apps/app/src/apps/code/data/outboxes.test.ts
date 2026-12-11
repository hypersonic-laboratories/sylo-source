/** The thread outbox store: one record from the tap, one pass, and a new session as a thread whose target is "start here". */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { keepSent } from "@/features/chat/attachments/desk";
import type { Chip, Uploading } from "@/features/chat/attachments/staging";
import { closeCodeCache, codeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { blockKeyOf, readStoredRecord } from "./outbox";
import { dropLanded, hasOutbox, listed, resetOutboxes, unbornFor, unbornSession } from "./outboxes";
import { copiesFor, withCopies } from "./sentCopies";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type SendAnswer, type SendVia, type Transport } from "./transport";
import { sendTo, type ThreadState, useThread } from "./useThread";
import type { WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const ID = "h1.s1";
const START = { hostId: "h1", folder: "~/work" };
const TARGET = { hostId: "h1", session: "s1", start: START };
const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
let root: HookRoot;
let mac: FakeMac;
let last: ThreadState | undefined;
let renders: string[][];
let frames: string[];

function Screen({ transport }: { transport: Transport }) {
  last = useThread(KEY, { transport });
  renders.push(last.rows.flatMap((r) => (r.kind === "user" && r.pending ? [r.text] : [])));
  return null;
}
const wire = (start: (a: { key: string; text: string }) => Promise<SendAnswer>, send?: SendVia): Transport => ({
  ...createTransport(mac.link, send ?? (async (_k, a) => (frames.push(`${a.text}:${a.again ?? "plain"}`), { state: "written" }))),
  start: (a) => start(a),
});
const keyOf = (text: string) => (last?.rows.find((r) => r.kind === "user" && r.pending && r.text === text) as { key: string } | undefined)?.key ?? "";

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  root = hookRoot();
  mac = createFakeMac({ blocks: Array.from({ length: 2 }, (_, i) => blockN(i)) });
  renders = [];
  frames = [];
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
});

describe("the thread's target, not the message's place, picks the frame", () => {
  it("discarding_a_refused_start_starts_with_the_next: the next entry goes as the start, under its own key", async () => {
    let n = 0;
    const started: string[] = [];
    const t = wire(async (a) => {
      started.push(a.text);
      return ++n === 1 ? { state: "refused", code: "outside_folders" } : { state: "written" };
    });
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    sendTo(ID, TARGET, "M1");
    await later(10);
    sendTo(ID, TARGET, "M2");
    await later(20);
    // M2 waits behind the refused start: nothing but the one start frame has left
    expect(started).toEqual(["M1"]);
    last?.discard(keyOf("M1"));
    await later(20);
    expect(started).toEqual(["M1", "M2"]);
    expect(frames).toEqual([]);
  });

  it("the_screen_finds_the_unborn_session_by_its_own_id, and the computer listing it ends the row", async () => {
    const t = wire(async () => ({ state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    sendTo(ID, TARGET, "first words");
    await later(10);
    // the thread screen knows the session's own id (the address), not the store's cache id
    expect(unbornFor("s1")).toMatchObject({ session: "s1", title: "first words" });
    listed("s1");
    expect(unbornFor("s1")).toBeUndefined();
  });

  it("the_unborn_row_outlives_the_landed_first_message: the thread names a session until the computer lists it, never a blank gap", async () => {
    const t = wire(async () => ({ state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    sendTo(ID, TARGET, "first words");
    await later(10);
    // the block lands in the stream before the sessions store has the computer's list: the entry is gone and the row must not be
    dropLanded(ID, new Set([keyOf("first words")]));
    expect(hasOutbox(ID)).toBe(false);
    expect(unbornFor("s1")).toMatchObject({ session: "s1", title: "first words" });
    listed("s1");
    expect(unbornFor("s1")).toBeUndefined();
  });

  it("discarding the only entry of an unborn thread takes its record, its row and its address with it", async () => {
    const t = wire(async () => ({ state: "refused", code: "outside_folders" }));
    let emptied = 0;
    function Own() {
      last = useThread(KEY, { transport: t, onEmptied: () => void emptied++ });
      return null;
    }
    root.render(createElement(Own));
    await later(5);
    sendTo(ID, TARGET, "only");
    await later(10);
    expect(unbornSession(ID)).toMatchObject({ session: "s1", folder: "~/work", title: "only" });
    last?.discard(keyOf("only"));
    expect(emptied).toBe(1);
    expect(unbornSession(ID)).toBeUndefined();
    expect(hasOutbox(ID)).toBe(false);
    expect(codeCache()?.readOutbox(ID)).toEqual([]);
  });

  it("one_pass_across_a_remount: one start frame, and the entry is in every render, across the route replace", async () => {
    const started: string[] = [];
    const t = wire(async (a) => {
      started.push(a.key);
      await later(60);
      return { state: "written" };
    });
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    sendTo(ID, TARGET, "first words");
    await later(10);
    root.unmount();
    root = hookRoot();
    renders = [];
    root.render(createElement(Screen, { transport: t }));
    await later(120);
    expect(started).toHaveLength(1);
    expect(renders.length).toBeGreaterThan(0);
    for (const r of renders) expect(r).toEqual(["first words"]);
  });

  it("after the computer took the start, the next message is a plain send", async () => {
    const t = wire(async () => ({ state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    sendTo(ID, TARGET, "M1");
    await later(20);
    sendTo(ID, TARGET, "M2");
    await later(20);
    expect(frames).toEqual(["M2:plain"]);
  });
});

/** A message's pictures going up by hand: `end` settles them, and `retryFailed` makes the next try (its own `end`). */
type Pictures = {
  up: Uploading;
  retries: Pictures[];
  end(ok: number, failed: number): void;
};
function pictures(names: string[], prefix = "p"): Pictures {
  const chips = names.map(
    (name, i): Chip => ({
      id: `c${i}`,
      attach: `${prefix}${i}`,
      name,
      mime: "image/png",
      size: 10,
      kind: "image",
      source: undefined,
      preview: `blob:${name}`,
      phase: "uploading",
      percent: 0,
    }),
  );
  let finish: (r: { refs: { id: string; name: string; mime: string; size: number; kind: "image" }[]; failed: number }) => void = () => undefined;
  const settled = new Promise<{ refs: never[]; failed: number }>((done) => {
    finish = done as never;
  });
  const retries: Pictures[] = [];
  const up: Uploading = {
    chips,
    refs: () => [],
    onUp: () => () => undefined,
    settled: settled as never,
    release: () => {},
    retryFailed: () => {
      const next = pictures(names, `${prefix}r`);
      retries.push(next);
      return next.up;
    },
  };
  return {
    up,
    retries,
    end(ok: number, failed: number) {
      const refs = names.slice(0, ok).map((name, i) => ({ id: `${prefix}${i}`, name, mime: "image/png", size: 10, kind: "image" as const }));
      keepSent(refs.map((ref, i) => ({ ref, preview: `blob:${name(i)}` })));
      finish({ refs, failed });
    },
  };
  function name(i: number) {
    return names[i] ?? "";
  }
}

describe("a picture that did not go up", () => {
  it("a_retry_puts_the_picture_up_again_and_sends_words_and_picture_together", async () => {
    const started: { text: string; attached?: readonly string[] | undefined }[] = [];
    const t = wire(async (a) => (started.push({ text: a.text, attached: (a as { attached?: readonly string[] }).attached }), { state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    const first = pictures(["shot.png"]);
    const key = sendTo(ID, TARGET, "look at this", undefined, first.up);
    await later(10);
    expect(started).toEqual([]);
    first.end(0, 1);
    await later(20);
    // not sent, and the row still draws the picture it was sent with (it goes with Retry), never words alone
    expect(started).toEqual([]);
    const row = last?.rows.find((r) => r.kind === "user" && r.pending);
    expect(row).toMatchObject({ failed: true });
    expect((row as { atts?: unknown[] }).atts).toHaveLength(1);
    last?.retry(key);
    await later(10);
    // the picture is going up again: nothing has been sent without it
    expect(started).toEqual([]);
    expect(first.retries).toHaveLength(1);
    first.retries[0]?.end(1, 0);
    await later(30);
    expect(started).toEqual([{ text: "look at this", attached: ["pr0"] }]);
  });

  it("a_picture_send_goes_once_with_its_words_and_its_picture_and_draws_one_row_after_it_lands", async () => {
    const started: { text: string; attached?: readonly string[] | undefined }[] = [];
    const t = wire(async (a) => (started.push({ text: a.text, attached: (a as { attached?: readonly string[] }).attached }), { state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    const up = pictures(["shot.png"]);
    const key = sendTo(ID, TARGET, "look at this", undefined, up.up);
    up.end(1, 0);
    await later(30);
    // the words are not dropped when a picture goes with them, and neither goes twice
    expect(started).toEqual([{ text: "look at this", attached: ["p0"] }]);
    mac.push(blockN(2, { role: "user", text: "look at this", key: blockKeyOf(key) }));
    mac.push(blockN(3));
    await later(30);
    const rows = last?.rows.filter((r) => r.kind === "user" && r.text.startsWith("look at this")) ?? [];
    expect(rows).toHaveLength(1);
    expect((rows[0] as { atts?: unknown[] }).atts ?? []).toHaveLength(1);
    expect(started).toHaveLength(1);
  });

  it("a_picture_up_at_the_tap_is_not_attached_again_when_the_rest_settle", async () => {
    const started: { text: string; attached?: readonly string[] | undefined }[] = [];
    const t = wire(async (a) => (started.push({ text: a.text, attached: (a as { attached?: readonly string[] }).attached }), { state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    const up = pictures(["a.png", "b.png"]);
    sendTo(ID, TARGET, "two shots", ["p0"], up.up);
    up.end(2, 0);
    await later(30);
    expect(started).toEqual([{ text: "two shots", attached: ["p0", "p1"] }]);
  });

  it("a_picture_still_failing_stays_not_sent_with_its_picture", async () => {
    const started: string[] = [];
    const t = wire(async (a) => (started.push(a.text), { state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    const first = pictures(["shot.png"]);
    const key = sendTo(ID, TARGET, "again please", undefined, first.up);
    first.end(0, 1);
    await later(20);
    last?.retry(key);
    first.retries[0]?.end(0, 1);
    await later(20);
    expect(started).toEqual([]);
    expect(last?.rows.find((r) => r.kind === "user" && r.pending)).toMatchObject({ failed: true });
    expect(copiesFor(key)).toHaveLength(1);
  });

  it("discarding_a_failed_first_lets_the_next_go_at_once", async () => {
    const started: string[] = [];
    const t = wire(async (a) => (started.push(a.text), { state: "written" }));
    root.render(createElement(Screen, { transport: t }));
    await later(5);
    const first = pictures(["shot.png"]);
    const key = sendTo(ID, TARGET, "M1 with a picture", undefined, first.up);
    await later(5);
    sendTo(ID, TARGET, "M2");
    first.end(0, 1);
    await later(20);
    expect(started).toEqual([]);
    last?.discard(key);
    await later(20);
    expect(started).toEqual(["M2"]);
  });
});

describe("a busy session's landed picture message", () => {
  it("keeps_the_copy_it_was_drawn_with_when_the_block_carries_words_alone", () => {
    const first = pictures(["shot.png"]);
    keepSent([{ ref: { id: "q0", name: "shot.png", mime: "image/png", size: 10, kind: "image" }, preview: "blob:shot.png" }]);
    const key = sendTo(ID, TARGET, "queued", ["q0"], first.up);
    const landedRow = { kind: "user" as const, id: "b1", text: "queued", key: blockKeyOf(key) };
    const [out] = withCopies([landedRow]);
    expect((out as { atts?: { uri?: string }[] }).atts?.[0]?.uri).toBe("blob:shot.png");
  });
});

describe("the stored record", () => {
  it("reads_the_v1_array: the start and started of the first entry are the thread's target and born", () => {
    const record = readStoredRecord([
      { key: "a", text: "A", at: 1, start: START, started: true },
      { key: "b", text: "B", at: 2 },
    ]);
    expect(record).toMatchObject({ start: START, born: true });
    expect(record.sends.map((s) => s.key)).toEqual(["a", "b"]);
    expect(record.sends[0]).not.toHaveProperty("start");
    expect(readStoredRecord([{ key: "a", text: "A", at: 1, start: START }]).born).toBeUndefined();
  });

  it("is_there_again_after_a_reload: the unlisted row is drawn from the record until the computer lists the session", () => {
    const shelf = memoryShelf();
    closeCodeCache(true);
    openCodeCache(fakeSealer(), shelf);
    // memory only here: no view is mounted, and the pass has no connection to use
    sendTo(ID, TARGET, "fix the build");
    expect(unbornSession(ID)).toMatchObject({ key: "s1", hostId: "h1", folder: "~/work", title: "fix the build", run: undefined });
    // the process dies: memory is gone, the shelf is what is left
    closeCodeCache(false);
    resetOutboxes();
    expect(unbornSession(ID)).toBeUndefined();
    openCodeCache(fakeSealer(), shelf);
    expect(unbornSession(ID)).toMatchObject({ key: "s1", hostId: "h1", folder: "~/work", title: "fix the build" });
  });
});
