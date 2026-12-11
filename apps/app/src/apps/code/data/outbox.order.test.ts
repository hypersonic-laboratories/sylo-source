/**
 * One sender per session: the first words (a start), then messages typed behind it, leave in the order they were typed, one in flight at a time, each as one plain frame (no check
 * for a key that never left this device). The timings are the real defect's (a send typed just after the start answered passed the one before it), scaled down.
 */

import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chip, Uploading } from "@/features/chat/attachments/staging";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, codeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type SendVia } from "./transport";
import { releaseUploads } from "./uploads";
import { sendTo, type ThreadState, useThread } from "./useThread";
import type { WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const ID = "h1.s1";
const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
let root: HookRoot;
let mac: FakeMac;
let last: ThreadState | undefined;
type Frame = { what: string; from: number; to: number };
let frames: Frame[];

const startVia = async (args: { key: string }) => {
  const frame: Frame = { what: `start:${args.key}`, from: Date.now(), to: 0 };
  frames.push(frame);
  await later(70);
  frame.to = Date.now();
  return { state: "written" as const };
};
const sendVia: SendVia = async (_k, a) => {
  const frame: Frame = { what: `${a.text}:${a.again ?? "plain"}`, from: Date.now(), to: 0 };
  frames.push(frame);
  await later(35);
  frame.to = Date.now();
  return { state: "written" };
};

function Screen({ transport }: { transport: ReturnType<typeof createTransport> }) {
  last = useThread(KEY, { transport });
  return null;
}

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  root = hookRoot();
  mac = createFakeMac({ blocks: Array.from({ length: 2 }, (_, i) => blockN(i)) });
  frames = [];
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
});

describe("the outbox's one sender", () => {
  it("sends the start, then M2, then M3 in the order typed, each as one plain frame, M3 only after M2's answer", async () => {
    root.render(createElement(Screen, { transport: { ...createTransport(mac.link, sendVia), start: startVia } }));
    await later(5);
    // the first words of a new thread go in as any message does: the thread's target is "start here", and its first frame is the start
    sendTo(ID, { hostId: "h1", session: "s1", start: { hostId: "h1", folder: "~/work" } }, "M1");
    await later(15);
    void last?.send("M2");
    // typed just after the start answered (at 70 ms) and while M2 is still on the wire
    await later(70);
    void last?.send("M3");
    await later(400);
    expect(frames.map((f) => f.what)).toEqual([expect.stringMatching(/^start:/), "M2:plain", "M3:plain"]);
    const [start, m2, m3] = frames as [Frame, Frame, Frame];
    expect(m2.from).toBeGreaterThanOrEqual(start.to);
    expect(m3.from).toBeGreaterThanOrEqual(m2.to);
    // the start is a send: the computer took it, so its row says Delivered (and the order of the rows is the order typed)
    const pending = (last?.rows ?? []).filter((r) => r.kind === "user" && r.pending);
    expect(pending.map((r) => (r.kind === "user" ? r.text : ""))).toEqual(["M1", "M2", "M3"]);
    expect(pending[0]).toMatchObject({ receipt: "delivered" });
  });

  it("sends a try that never got an answer as a check first, and then once more as a send, in order", async () => {
    // a relaunch: both entries went out before (`tried`), and no answer is known
    codeCache()?.writeOutbox(ID, [
      { key: "k-a", text: "A", at: 1, tried: true },
      { key: "k-b", text: "B", at: 2, tried: true },
    ]);
    const unknown: SendVia = async (_k, a) => {
      frames.push({ what: `${a.text}:${a.again ?? "plain"}`, from: Date.now(), to: Date.now() });
      return a.again === "check" ? { state: "not_written" } : { state: "written" };
    };
    root.render(createElement(Screen, { transport: createTransport(mac.link, unknown) }));
    await later(300);
    expect(frames.map((f) => f.what)).toEqual(["A:check", "A:send", "B:check", "B:send"]);
  });

  it("holds everything behind an entry the computer has not answered", async () => {
    const silent: SendVia = async (_k, a) => {
      frames.push({ what: `${a.text}:${a.again ?? "plain"}`, from: Date.now(), to: Date.now() });
      return { state: "unreachable" };
    };
    root.render(createElement(Screen, { transport: createTransport(mac.link, silent) }));
    await later(15);
    void last?.send("A");
    void last?.send("B");
    await later(200);
    // B asked for the pass too, which asked about A again (a try that has no answer); B itself never left
    expect(frames.map((f) => f.what)).toEqual(["A:plain", "A:check"]);
  });
});

/** The pictures of a message that left the composer still uploading: `finish` ends them. */
type Pictures = { uploading: Uploading; again: Pictures[]; finish: (failed?: number) => void };
function pictures(count = 1): Pictures {
  const ref = (n: number): AttachmentRef => ({ id: `att-${n}`, kind: "image", name: `p${n}.jpg`, mime: "image/jpeg", size: 10 });
  const chips = Array.from(
    { length: count },
    (_, i) => ({ id: `c${i}`, name: `p${i}.jpg`, mime: "image/jpeg", size: 10, phase: "uploading" }) as unknown as Chip,
  );
  let done: (end: { refs: AttachmentRef[]; failed: number }) => void = () => {};
  const settled = new Promise<{ refs: AttachmentRef[]; failed: number }>((resolve) => {
    done = resolve;
  });
  const again: Pictures[] = [];
  const uploading: Uploading = {
    chips,
    refs: () => [],
    onUp: () => () => {},
    settled,
    release: () => {},
    retryFailed: () => {
      const next = pictures(1);
      again.push(next);
      return next.uploading;
    },
  };
  return {
    uploading,
    again,
    finish: (failed = 0) => done({ refs: Array.from({ length: count - failed }, (_, i) => ref(i)), failed }),
  };
}

describe("a message whose picture is still uploading", () => {
  it("an_uploading_entry_holds_everything_after_it", async () => {
    const seen: { text: string; attached: readonly string[] | undefined }[] = [];
    const via: SendVia = async (_k, a) => {
      seen.push({ text: a.text, attached: a.attached });
      return { state: "written" };
    };
    root.render(createElement(Screen, { transport: createTransport(mac.link, via) }));
    await later(15);
    const one = pictures();
    void last?.send("ONE", [], one.uploading);
    void last?.send("TWO");
    await later(150);
    // ONE has a row at once (Sending), TWO behind it; nothing is on the wire for either
    expect(seen).toEqual([]);
    expect((last?.rows ?? []).filter((r) => r.kind === "user" && r.pending).map((r) => (r.kind === "user" ? r.text : ""))).toEqual(["ONE", "TWO"]);
    one.finish();
    await later(200);
    // ONE first, carrying the pictures' ids, then TWO
    expect(seen).toEqual([
      { text: "ONE", attached: ["att-0"] },
      { text: "TWO", attached: undefined },
    ]);
  });

  it("a_failed_upload_ends_as_not_sent_with_its_words_kept", async () => {
    const seen: string[] = [];
    const via: SendVia = async (_k, a) => {
      seen.push(`${a.text}:${a.attached?.join(",") ?? ""}`);
      return { state: "written" };
    };
    root.render(createElement(Screen, { transport: createTransport(mac.link, via) }));
    await later(15);
    const one = pictures(2);
    void last?.send("ONE", [], one.uploading);
    void last?.send("TWO");
    await later(50);
    one.finish(1);
    await later(200);
    // ONE is Not sent (failed row, Retry); TWO waits behind it, so it never reaches the session first; ONE's words are still a row
    const rows = (last?.rows ?? []).filter((r) => r.kind === "user" && r.pending);
    expect(rows.map((r) => (r.kind === "user" ? [r.text, r.failed === true] : []))).toEqual([
      ["ONE", true],
      ["TWO", false],
    ]);
    expect(seen).toEqual([]);
    // Retry puts the failed picture up again, then sends ONE with both pictures together, and TWO goes after it
    const key = rows[0]?.kind === "user" ? rows[0].key : undefined;
    last?.retry(key ?? "");
    await later(50);
    expect(seen).toEqual([]);
    one.again[0]?.finish();
    await later(200);
    expect(seen).toEqual(["ONE:att-0", "TWO:"]);
  });

  it("an_uploading_entry_restored_is_refused_not_lost", async () => {
    const seen: string[] = [];
    const via: SendVia = async (_k, a) => {
      seen.push(`${a.text}:${a.again ?? "plain"}`);
      return { state: "written" };
    };
    // a reload during the upload: the entry is stored as uploading, and this process holds no pictures for it
    releaseUploads("k-up");
    codeCache()?.writeOutbox(ID, [{ key: "k-up", text: "ONE", at: 1, uploading: true }]);
    root.render(createElement(Screen, { transport: createTransport(mac.link, via) }));
    await later(150);
    const row = (last?.rows ?? []).find((r) => r.kind === "user" && r.pending);
    expect(row).toMatchObject({ text: "ONE", failed: true });
    expect(seen).toEqual([]);
    // Retry sends it under the same key, once
    last?.retry("k-up");
    await later(200);
    expect(seen).toEqual(["ONE:plain"]);
  });
});
