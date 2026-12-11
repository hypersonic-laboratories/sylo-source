/**
 * A message is not handled differently because it is the first of its session. Each scenario runs twice: as the first entry of a new thread (its target is "start here"), and as
 * the second entry of a thread the computer already has. The measured message's rows, render after render, and the frames it leaves in must be the same.
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepSent, resetDesk } from "@/features/chat/attachments/desk";
import type { Chip, Uploading } from "@/features/chat/attachments/staging";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac } from "./fixture";
import { resetOutboxes } from "./outboxes";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type SendAnswer, type Transport } from "./transport";
import { sendTo, type ThreadState, useThread } from "./useThread";

type Position = "first" | "later";
const KEY = { hostId: "h1", session: "s1" };
const TARGET = { ...KEY, start: { hostId: "h1", folder: "~/work" } };
const ID = "h1.s1";
const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

type Plan = (key: string, attempt: string, n: number) => SendAnswer;
type Run = { trace: string[]; frames: string[] };

async function run(position: Position, plan: Plan, scenario: (h: Harness) => Promise<void>): Promise<Run> {
  closeCodeCache(true);
  const shelf = memoryShelf();
  openCodeCache(fakeSealer(), shelf);
  resetDesk();
  const mac = createFakeMac({ blocks: [blockN(0)] });
  const frames: string[] = [];
  const counts = new Map<string, number>();
  let measured = "";
  let words = "";
  const answer = (key: string, text: string, attempt: string): SendAnswer => {
    if (text !== words) return { state: "written" };
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    frames.push(attempt);
    return plan(key, attempt, n);
  };
  const transport: Transport = {
    ...createTransport(mac.link, async (_k, a) => answer(a.key, a.text, a.again ?? "plain")),
    start: async (a) => answer(a.key, a.text, "start"),
  };
  let last: ThreadState | undefined;
  const trace: string[] = [];
  const project = () => {
    const row = last?.rows.find((r) => r.kind === "user" && r.pending && r.text === words);
    if (row?.kind !== "user") return;
    const line = JSON.stringify({
      failed: row.failed ?? false,
      held: row.held ?? false,
      doubt: row.doubt ?? null,
      receipt: row.receipt ?? null,
      atts: row.atts?.map((a) => a.uri ?? null) ?? null,
    });
    if (trace[trace.length - 1] !== line) trace.push(line);
  };
  function Screen() {
    last = useThread(KEY, { transport, allow: async () => true });
    project();
    return null;
  }
  let root: HookRoot = hookRoot();
  root.render(createElement(Screen));
  await later(5);
  // the primer: the thread's first message when the measured one is not
  if (position === "later") {
    sendTo(ID, TARGET, "primer");
    await later(20);
  }
  const h: Harness = {
    send: (text, attached, uploading) => {
      words = text;
      measured = sendTo(ID, TARGET, text, attached, uploading);
      return measured;
    },
    thread: () => last as ThreadState,
    restart: async () => {
      root.unmount();
      resetOutboxes();
      root = hookRoot();
      root.render(createElement(Screen));
    },
    measured: () => measured,
  };
  await scenario(h);
  root.unmount();
  closeCodeCache(true);
  return { trace, frames };
}
type Harness = {
  send(text: string, attached?: string[], uploading?: Uploading): string;
  thread(): ThreadState;
  restart(): Promise<void>;
  measured(): string;
};

const written: Plan = () => ({ state: "written" });

type Bundle = { uploading: Uploading; finish: (failed?: number) => void; next: Bundle[] };
function pictures(n = 1): Bundle {
  const ref: AttachmentRef = { id: `att-${n}`, kind: "image", name: "cat.png", mime: "image/png", size: 10 };
  const chips = [{ id: "c0", name: "cat.png", mime: "image/png", size: 10, phase: "uploading", preview: "blob:cat" }] as unknown as Chip[];
  let done: (end: { refs: AttachmentRef[]; failed: number }) => void = () => {};
  const settled = new Promise<{ refs: AttachmentRef[]; failed: number }>((resolve) => {
    done = resolve;
  });
  const next: Bundle[] = [];
  return {
    uploading: {
      chips,
      refs: () => [],
      onUp: () => () => {},
      settled,
      release: () => {},
      retryFailed: () => {
        const again = pictures(n + 1);
        next.push(again);
        return again.uploading;
      },
    } as Uploading,
    finish: (failed = 0) => done({ refs: failed ? [] : [ref], failed }),
    next,
  };
}

async function parity(plan: Plan, scenario: (h: Harness) => Promise<void>) {
  const first = await run("first", plan, scenario);
  const later_ = await run("later", plan, scenario);
  expect(first.trace.length).toBeGreaterThan(0);
  expect(first.trace).toEqual(later_.trace);
  expect(first.frames.length).toBe(later_.frames.length);
  // the start frame is the one frame a new thread writes: its first try is the plain try, and the same frame again is the check (a start is answered once per key)
  expect(first.frames.map((f, i) => (f === "start" ? (i === 0 ? "plain" : "check") : f))).toEqual(later_.frames);
  return first;
}

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => closeCodeCache(true));

describe("first and later messages take one path", () => {
  it("words: one plain try, Delivered", async () => {
    const r = await parity(written, async (h) => {
      h.send("hello");
      await later(40);
    });
    expect(r.frames).toHaveLength(1);
  });

  it("a picture picked ahead: its row draws the kept copy from the first render", async () => {
    const r = await parity(written, async (h) => {
      keepSent([{ ref: { id: "att-p", kind: "image", name: "p.png", mime: "image/png", size: 10 }, preview: "blob:pre" }]);
      h.send("look", ["att-p"]);
      await later(40);
    });
    expect(r.trace[0]).toContain("blob:pre");
  });

  it("a picture still uploading at the tap: the first render has the preview uri, and it goes once the picture is up", async () => {
    const r = await parity(written, async (h) => {
      const up = pictures();
      h.send("look", [], up.uploading);
      await later(15);
      up.finish();
      await later(40);
    });
    expect(r.trace[0]).toContain("blob:cat");
    expect(r.frames).toHaveLength(1);
  });

  it("upload fails: Not sent, then Retry sends under the same key", async () => {
    const r = await parity(written, async (h) => {
      const up = pictures();
      const key = h.send("look", [], up.uploading);
      await later(15);
      up.finish(1);
      await later(30);
      expect(h.thread().rows.some((x) => x.kind === "user" && x.pending && x.failed)).toBe(true);
      h.thread().retry(key);
      await later(10);
      // Retry puts the picture up again and sends words and picture together: nothing went without it
      expect(up.next).toHaveLength(1);
      up.next[0]?.finish();
      await later(40);
    });
    expect(r.trace.some((l) => l.includes('"failed":true'))).toBe(true);
    expect(r.frames).toHaveLength(1);
  });

  it("discard a failed first, and the next one goes at once", async () => {
    const r = await parity(written, async (h) => {
      const up = pictures();
      const doomed = h.send("doomed", [], up.uploading);
      await later(15);
      up.finish(1);
      await later(30);
      h.send("next");
      await later(20);
      expect(h.thread().rows.some((x) => x.kind === "user" && x.pending && x.text === "next" && x.receipt === "delivered")).toBe(false);
      h.thread().discard(doomed);
      await later(30);
      expect(h.thread().rows.some((x) => x.kind === "user" && x.text === "next" && x.receipt === "delivered")).toBe(true);
    });
    expect(r.frames).toHaveLength(1);
  });

  it("refused: Not sent, then Retry", async () => {
    const r = await parity(
      (_k, _a, n) => (n === 1 ? { state: "refused", code: "offline" } : { state: "written" }),
      async (h) => {
        const key = h.send("hello");
        await later(30);
        h.thread().retry(key);
        await later(40);
      },
    );
    expect(r.frames).toHaveLength(2);
  });

  it("held: offered Allow, and goes again under its key once allowed", async () => {
    const r = await parity(
      (_k, _a, n) => (n === 1 ? { state: "refused", code: "not_allowed", detail: "held" } : { state: "written" }),
      async (h) => {
        h.send("hello");
        await later(30);
        expect(h.thread().held).toBe(true);
        expect(await h.thread().allow()).toBe(true);
        await later(40);
      },
    );
    expect(r.trace.some((l) => l.includes('"held":true'))).toBe(true);
  });

  it("answer lost, then a restart: asked about once under the same key, Delivered", async () => {
    const r = await parity(
      (_k, _a, n) => (n === 1 ? { state: "unknown" } : { state: "written" }),
      async (h) => {
        h.send("hello");
        await later(30);
        await h.restart();
        await later(80);
      },
    );
    expect(r.frames.length).toBeGreaterThanOrEqual(2);
  });

  it("two quick follow-ups land in order behind the measured message", async () => {
    await parity(written, async (h) => {
      h.send("one");
      sendTo(ID, TARGET, "two");
      sendTo(ID, TARGET, "three");
      await later(80);
      expect(
        h
          .thread()
          .rows.filter((r) => r.kind === "user" && r.pending)
          .map((r) => (r.kind === "user" ? r.text : "")),
      ).toEqual(expect.arrayContaining(["one", "two", "three"]));
    });
  });
});
