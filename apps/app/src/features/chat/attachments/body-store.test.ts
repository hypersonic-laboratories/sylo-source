import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachEvent } from "@/core/chat/store";
import { filePathOf } from "../../../../test-support/file-path";
import { bind, hear, KEEP, PER_MINUTE, pin, REQUEST_MAX, reset, resume, retry, retryFailed, seed, setClock, useBodies, want } from "./body-store";

const id = (n: number) => `att${String(n).padStart(6, "0")}`;
const ids = (count: number, from = 0) => Array.from({ length: count }, (_, i) => id(from + i));
const picture = (att: string, view: "thumb" | "full" = "thumb"): AttachEvent => ({ kind: "attach_body", id: att, view, mime: "image/webp", data: "AAEC_-8" });
const state = (att: string, view = "thumb") => useBodies.getState().bodies[`${view}:${att}`]?.status;

let asked: { ids: string[]; view: string }[];
let unbind: () => void;
let now: number;

beforeEach(() => {
  vi.useFakeTimers();
  now = 1_000_000;
  setClock(() => now);
  asked = [];
  unbind = bind({ request: (batch, view) => asked.push({ ids: [...batch], view }) });
});
afterEach(() => {
  unbind();
  vi.useRealTimers();
});

describe("asking for thumbnails", () => {
  it("asks for at most eight ids in a request, and in as few requests as it can", () => {
    want(ids(20), "thumb");
    expect(asked.every((request) => request.ids.length <= REQUEST_MAX)).toBe(true);
    expect(asked[0]?.ids).toEqual(ids(8));
    expect(asked.flatMap((request) => request.ids)).toEqual(ids(16));
    expect(state(id(0))).toBe("loading");
  });

  it("sends the rest as answers come in", () => {
    want(ids(20), "thumb");
    for (const att of ids(4)) hear(picture(att));
    expect(asked.flatMap((request) => request.ids)).toEqual(ids(20));
  });

  it("never asks twice for one held or on its way", () => {
    want([id(1)], "thumb");
    want([id(1)], "thumb");
    hear(picture(id(1)));
    want([id(1)], "thumb");
    expect(asked).toHaveLength(1);
    expect(state(id(1))).toBe("ready");
  });

  it("keeps views apart: a full picture is its own ask, in a request of its own", () => {
    want([id(1)], "thumb");
    want([id(1), id(2)], "full");
    expect(asked).toEqual([
      { ids: [id(1)], view: "thumb" },
      { ids: [id(1), id(2)], view: "full" },
    ]);
    hear(picture(id(1), "full"));
    expect(state(id(1), "full")).toBe("ready");
    expect(state(id(1), "thumb")).toBe("loading");
  });

  it("holds a picture as a data address and a file's words as text", () => {
    want([id(1)], "thumb");
    hear(picture(id(1)));
    expect(useBodies.getState().bodies[`thumb:${id(1)}`]).toEqual({ status: "ready", uri: "data:image/webp;base64,AAEC/+8=" });
    want([id(2)], "text");
    hear({ kind: "attach_body", id: id(2), view: "text", text: "hello" });
    expect(useBodies.getState().bodies[`text:${id(2)}`]).toEqual({ status: "text", text: "hello" });
  });

  it("marks gone for good and unavailable as having nothing of that view, and does not ask again", () => {
    want([id(1), id(2)], "thumb");
    hear({ kind: "attach_body", id: id(1), view: "thumb", gone: true });
    hear({ kind: "attach_body", id: id(2), view: "thumb", unavailable: true });
    expect(state(id(1))).toBe("gone");
    expect(state(id(2))).toBe("unavailable");
    want([id(1), id(2)], "thumb");
    expect(asked).toHaveLength(1);
  });

  it("asks again a few seconds after busy, three times, then gives up", () => {
    want([id(1)], "thumb");
    for (let attempt = 1; attempt <= 3; attempt++) {
      hear({ kind: "attach_body", id: id(1), view: "thumb", busy: true });
      expect(state(id(1))).toBe("loading");
      vi.advanceTimersByTime(4_001);
      expect(asked).toHaveLength(attempt + 1);
    }
    hear({ kind: "attach_body", id: id(1), view: "thumb", busy: true });
    expect(state(id(1))).toBe("failed");
    expect(asked).toHaveLength(4);
  });

  it("gives up on an id nobody answers", () => {
    want([id(1)], "thumb");
    vi.advanceTimersByTime(20_001);
    expect(state(id(1))).toBe("failed");
  });

  it("asks again for one that failed, when a screen wants it again", () => {
    want([id(1)], "thumb");
    vi.advanceTimersByTime(20_001);
    want([id(1)], "thumb");
    expect(asked).toHaveLength(2);
    expect(state(id(1))).toBe("loading");
  });

  it("stays under the minute's allowance and goes on when it has passed", () => {
    const total = PER_MINUTE + 20;
    want(ids(total), "thumb");
    for (const att of ids(total)) hear(picture(att));
    expect(asked.flatMap((request) => request.ids)).toHaveLength(PER_MINUTE);
    now += 60_001;
    vi.advanceTimersByTime(60_002);
    for (const att of ids(total)) hear(picture(att));
    expect(asked.flatMap((request) => request.ids)).toHaveLength(total);
  });

  it("holds the newest pictures and lets the oldest go, never one a screen shows", () => {
    const count = KEEP + 5;
    const release = pin([id(0)], "thumb");
    for (let at = 0; at < count; at++) {
      want([id(at)], "thumb");
      hear(picture(id(at)));
    }
    expect(state(id(0))).toBe("ready");
    expect(state(id(1))).toBeUndefined();
    expect(state(id(count - 1))).toBe("ready");
    release();
  });

  it("retries the ones that failed and are still on screen", () => {
    const release = pin([id(1)], "thumb");
    want([id(1)], "thumb");
    vi.advanceTimersByTime(20_001);
    expect(state(id(1))).toBe("failed");
    retryFailed();
    expect(state(id(1))).toBe("loading");
    release();
  });

  it("does not ask again for one your Sylo said has nothing of that view (a file's thumbnail probe is asked once)", () => {
    const release = pin([id(1)], "thumb");
    want([id(1)], "thumb");
    hear({ kind: "attach_body", id: id(1), view: "thumb", unavailable: true });
    retryFailed();
    expect(state(id(1))).toBe("unavailable");
    expect(asked.flatMap((request) => request.ids)).toEqual([id(1)]);
    release();
  });

  it("asks for nothing with no connection, and lets everything go when it ends", () => {
    unbind();
    want([id(1)], "thumb");
    expect(asked).toEqual([]);
    unbind = bind({ request: (batch, view) => asked.push({ ids: [...batch], view }) });
    seed(id(2), "thumb", { status: "gone" });
    reset();
    expect(state(id(2))).toBeUndefined();
  });
});

describe("a connection that does not take attachments yet (cold start from the kept thread, offline, reconnecting)", () => {
  /** The session's own rule (client protocol, rule 556; attachments-held.ts `get`): asked of a connection that can't take it, it answers `unavailable` at once. */
  let takes: boolean;
  const connect = () => {
    unbind();
    asked = [];
    unbind = bind({
      request: (batch, view) => {
        if (takes) asked.push({ ids: [...batch], view });
        else for (const each of batch) hear({ kind: "attach_body", id: each, view, unavailable: true });
      },
      takes: () => takes,
    });
  };

  it("asks nothing while it can't, draws the picture as loading, and asks the moment it can: never 'No preview' for a picture your Sylo holds", () => {
    takes = false;
    connect();
    want([id(1)], "thumb");
    expect(state(id(1))).toBe("loading");
    expect(asked).toEqual([]);
    takes = true;
    resume();
    expect(asked).toEqual([{ ids: [id(1)], view: "thumb" }]);
    hear(picture(id(1)));
    expect(state(id(1))).toBe("ready");
  });

  it("a picture asked for while offline and left off screen is asked for again when it is shown again", () => {
    takes = false;
    connect();
    want([id(1)], "thumb");
    takes = true;
    resume();
    vi.advanceTimersByTime(20_001);
    expect(state(id(1))).toBe("failed");
    want([id(1)], "thumb");
    expect(state(id(1))).toBe("loading");
  });

  it("what a screen wanted before any connection was bound is asked when one is", () => {
    unbind();
    const release = pin([id(1)], "thumb");
    want([id(1)], "thumb");
    takes = true;
    connect();
    expect(asked).toEqual([{ ids: [id(1)], view: "thumb" }]);
    release();
  });

  it("a tap on a picture that failed asks for that one again and no other", () => {
    takes = true;
    connect();
    want([id(1), id(2)], "thumb");
    vi.advanceTimersByTime(20_001);
    expect([state(id(1)), state(id(2))]).toEqual(["failed", "failed"]);
    asked = [];
    retry(id(1), "thumb");
    expect(state(id(1))).toBe("loading");
    expect(state(id(2))).toBe("failed");
    expect(asked).toEqual([{ ids: [id(1)], view: "thumb" }]);
    hear(picture(id(1)));
    retry(id(1), "thumb");
    expect(state(id(1))).toBe("ready");
  });

  it("the live chat binds the store with its own take, and tells it when the connection changes", () => {
    const text = ts.sys.readFile(filePathOf(new URL("./link.ts", import.meta.url))) ?? "";
    expect(text).toMatch(/takes: \(\) => chat\.takesAttachments/);
    expect(text).toMatch(/resume\(\)/);
  });
});
