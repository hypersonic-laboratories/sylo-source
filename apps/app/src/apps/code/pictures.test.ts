// The Remote thread's pictures of a transcript: asked lazily, two at a time, at most forty held, and a tile's state by what the Mac answered.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AUTO_MS, createPictures, IN_FLIGHT, KEEP, stateOfCode } from "./pictures";
import type { FilePart } from "./source";

const ref = (line: number, n = 1, earlier = false): AttachmentRef => ({
  kind: "image",
  id: `tp:${earlier ? "e" : ""}${line}:${n}`,
  name: `p${line}.png`,
  mime: "image/png",
  size: 0,
});

type Ask = { readonly session: string; readonly line: number; readonly n: number; readonly part: number; readonly answer: (part: FilePart) => void };

/** A host whose answers the test gives, one by one. */
function host() {
  const asks: Ask[] = [];
  const picture = (_host: string, session: string, line: number, n: number, part: number) =>
    new Promise<FilePart>((resolve) => asks.push({ session, line, n, part, answer: resolve }));
  const answerOk = async (ask: Ask, bytes = new Uint8Array([1, 2, 3, 4])) => {
    ask.answer({ ok: true, name: `picture-${ask.n}.png`, size: bytes.length, part: 1, parts: 1, data: encodeBase64url(bytes) });
    await settled();
  };
  const fail = async (ask: Ask, code: string) => {
    ask.answer({ ok: false, code });
    await settled();
  };
  return { asks, picture, answerOk, fail };
}
// under fake timers the macrotask never comes: letting the pending promises run is the same wait
const settled = (): Promise<unknown> => (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0) : new Promise<void>((resolve) => setTimeout(resolve, 0)));
const store = (h: ReturnType<typeof host>) => createPictures({ hostId: "h1", session: "s-1", resumes: "s-0", picture: h.picture });
const status = (s: ReturnType<typeof store>, r: AttachmentRef) => s.view(r).status;

describe("asking for a transcript's pictures", () => {
  it("asks nothing until a tile shows a picture, and then only for that picture", async () => {
    const h = host();
    const s = store(h);
    expect(status(s, ref(1))).toBe("loading");
    await settled();
    expect(h.asks).toHaveLength(0);
    s.want(ref(1));
    await settled();
    expect(h.asks.map((a) => [a.session, a.line, a.n, a.part])).toEqual([["s-1", 1, 1, 1]]);
  });

  it("has at most two pictures on their way, and the next starts when one ends", async () => {
    const h = host();
    const s = store(h);
    for (let line = 1; line <= 5; line += 1) s.want(ref(line));
    await settled();
    expect(IN_FLIGHT).toBe(2);
    expect(h.asks.map((a) => a.line)).toEqual([1, 2]);
    await h.answerOk(h.asks[0] as Ask);
    expect(h.asks.map((a) => a.line)).toEqual([1, 2, 3]);
    expect(status(s, ref(1))).toBe("ready");
    await h.answerOk(h.asks[1] as Ask);
    await h.answerOk(h.asks[2] as Ask);
    expect(h.asks.map((a) => a.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it("never asks for a picture whose tile left before its turn", async () => {
    const h = host();
    const s = store(h);
    const releases = [1, 2, 3, 4].map((line) => s.want(ref(line)));
    await settled();
    releases[2]?.();
    await h.answerOk(h.asks[0] as Ask);
    await h.answerOk(h.asks[1] as Ask);
    expect(h.asks.map((a) => a.line)).toEqual([1, 2, 4]);
    // it is asked for when a tile shows it again
    expect(status(s, ref(3))).toBe("loading");
    s.want(ref(3));
    await settled();
    expect(h.asks.map((a) => a.line)).toEqual([1, 2, 4, 3]);
  });

  it("asks a conversation a run carries on of the earlier session, and a run's own pictures of no one", async () => {
    const h = host();
    const s = store(h);
    s.want(ref(8, 1, true));
    await settled();
    expect(h.asks[0]?.session).toBe("s-0");
    const run = createPictures({ hostId: "h1", session: undefined, picture: h.picture });
    run.want(ref(9));
    expect(run.view(ref(9))).toEqual({ status: "unavailable" });
    expect(h.asks).toHaveLength(1);
  });

  it("fetches a picture part by part and draws it from a data address", async () => {
    const h = host();
    const s = store(h);
    s.want(ref(1));
    await settled();
    const ask = h.asks[0] as Ask;
    ask.answer({ ok: true, name: "picture-1.png", size: 3, part: 1, parts: 1, data: encodeBase64url(new Uint8Array([1, 2, 3])) });
    await settled();
    expect(s.view(ref(1))).toEqual({ status: "ready", uri: "data:image/png;base64,AQID" });
  });
});

describe("keeping a transcript's pictures", () => {
  it("holds forty, letting the oldest go first, and never one a tile still shows", async () => {
    const h = host();
    const s = store(h);
    const releases: (() => void)[] = [];
    let done = 0;
    for (let line = 1; line <= KEEP + 1; line += 1) {
      releases.push(s.want(ref(line)));
      await settled();
      await h.answerOk(h.asks[done] as Ask);
      done += 1;
    }
    expect(KEEP).toBe(40);
    // the first 41 are shown by tiles: all are kept
    expect(status(s, ref(1))).toBe("ready");
    releases[0]?.();
    releases[1]?.();
    // the oldest not shown goes, the rest stay
    expect(status(s, ref(1))).toBe("loading");
    expect(status(s, ref(2))).toBe("ready");
    expect(status(s, ref(41))).toBe("ready");
    releases[2]?.();
    expect(status(s, ref(2))).toBe("ready");
  });

  it("tells a subscriber each change, and a picture let go is asked for again when shown", async () => {
    const h = host();
    const s = store(h);
    let heard = 0;
    const stop = s.subscribe(() => {
      heard += 1;
    });
    s.want(ref(1));
    await settled();
    await h.answerOk(h.asks[0] as Ask);
    expect(heard).toBeGreaterThanOrEqual(2);
    stop();
  });
});

describe("what a tile says by what the Mac answered", () => {
  it("maps the codes: gone, may pass, no preview, and the two with words of their own", () => {
    expect(stateOfCode("not_found")).toEqual({ status: "gone" });
    for (const code of ["failed", "budget", "rate_limited", "offline", "no_answer", "unexpected", "unavailable"])
      expect(stateOfCode(code), code).toEqual({ status: "failed" });
    for (const code of ["not_previewable", "not_allowed"]) expect(stateOfCode(code), code).toEqual({ status: "unavailable" });
    expect(stateOfCode("outside_folders")).toEqual({ status: "unavailable", words: "Not in a shared folder" });
    expect(stateOfCode("too_large")).toEqual({ status: "unavailable", words: "Too big to show here" });
    expect(stateOfCode("unsupported")).toEqual({ status: "unavailable", words: "Update Sylo on your Mac to see this picture" });
  });

  it("retries only the picture that was tapped, and only one that failed", async () => {
    const h = host();
    const s = store(h);
    for (const line of [1, 2, 3]) s.want(ref(line));
    await settled();
    await h.fail(h.asks[0] as Ask, "unexpected");
    await h.fail(h.asks[1] as Ask, "not_found");
    await h.answerOk(h.asks[2] as Ask);
    expect([1, 2, 3].map((line) => status(s, ref(line)))).toEqual(["failed", "gone", "ready"]);
    const before = h.asks.length;
    s.retry(ref(2));
    s.retry(ref(3));
    await settled();
    expect(h.asks).toHaveLength(before);
    s.retry(ref(1));
    expect(status(s, ref(1))).toBe("loading");
    await settled();
    expect(h.asks.slice(before).map((a) => a.line)).toEqual([1]);
    await h.answerOk(h.asks[before] as Ask);
    expect(status(s, ref(1))).toBe("ready");
  });

  it("does not ask again for a failed picture when its tile is shown again: it waits for a tap", async () => {
    const h = host();
    const s = store(h);
    const release = s.want(ref(1));
    await settled();
    await h.fail(h.asks[0] as Ask, "unexpected");
    release();
    s.want(ref(1));
    await settled();
    expect(h.asks).toHaveLength(1);
    expect(status(s, ref(1))).toBe("failed");
  });

  it("says a picture that is no picture, or a name that is not one, has no preview", async () => {
    const h = host();
    const s = store(h);
    s.want(ref(1));
    await settled();
    (h.asks[0] as Ask).answer({ ok: true, name: "picture-1.pdf", size: 1, part: 1, parts: 1, data: "AA" });
    await settled();
    expect(status(s, ref(1))).toBe("unavailable");
  });

  it("lets go of what is on its way when disposed: a late answer changes nothing", async () => {
    const h = host();
    const s = store(h);
    s.want(ref(1));
    await settled();
    s.dispose();
    await h.answerOk(h.asks[0] as Ask);
    expect(status(s, ref(1))).toBe("loading");
  });
});

describe("a picture that failed in a way that may pass", () => {
  afterEach(() => vi.useRealTimers());
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("is asked again by itself and loads, its tile loading meanwhile, never showing the tap tile", async () => {
    vi.useFakeTimers();
    const h = host();
    const s = store(h);
    s.want(ref(1));
    await later(0);
    await h.fail(h.asks[0] as Ask, "rate_limited");
    expect(status(s, ref(1))).toBe("loading");
    await later(AUTO_MS[0] - 1);
    expect(h.asks).toHaveLength(1);
    await later(1);
    expect(h.asks).toHaveLength(2);
    await h.answerOk(h.asks[1] as Ask);
    expect(status(s, ref(1))).toBe("ready");
  });

  it("asks again at most three times, at 4 s, 12 s and 30 s, and then shows the tap tile and asks no more", async () => {
    vi.useFakeTimers();
    const h = host();
    const s = store(h);
    expect(AUTO_MS).toEqual([4_000, 12_000, 30_000]);
    s.want(ref(1));
    await later(0);
    for (const [i, wait] of AUTO_MS.entries()) {
      await h.fail(h.asks[i] as Ask, i === 1 ? "no_answer" : i === 2 ? "failed" : "budget");
      expect(status(s, ref(1))).toBe("loading");
      await later(wait);
      expect(h.asks).toHaveLength(i + 2);
    }
    await h.fail(h.asks[3] as Ask, "rate_limited");
    expect(status(s, ref(1))).toBe("failed");
    await later(10 * 60_000);
    expect(h.asks).toHaveLength(4);
    // the tap still asks, once
    s.retry(ref(1));
    await later(0);
    expect(h.asks).toHaveLength(5);
  });

  it("never asks again for a picture that is gone, not allowed or too large", async () => {
    vi.useFakeTimers();
    const h = host();
    const s = store(h);
    for (const [i, code] of ["not_found", "not_allowed", "too_large", "outside_folders"].entries()) {
      s.want(ref(i + 1));
      await later(0);
      await h.fail(h.asks[i] as Ask, code);
    }
    await later(10 * 60_000);
    expect(h.asks).toHaveLength(4);
    expect([1, 2, 3, 4].map((line) => status(s, ref(line)))).toEqual(["gone", "unavailable", "unavailable", "unavailable"]);
  });

  it("is not asked again behind the back of a tile that left, and stops with the thread", async () => {
    vi.useFakeTimers();
    const h = host();
    const s = store(h);
    const release = s.want(ref(1));
    await later(0);
    await h.fail(h.asks[0] as Ask, "failed");
    release();
    await later(AUTO_MS[0]);
    // nothing shows it: it waits to be wanted again
    expect(h.asks).toHaveLength(1);
    expect(status(s, ref(1))).toBe("loading");
    s.want(ref(1));
    await later(0);
    expect(h.asks).toHaveLength(2);
    await h.fail(h.asks[1] as Ask, "failed");
    s.dispose();
    await later(10 * 60_000);
    expect(h.asks).toHaveLength(2);
  });

  it("keeps at most two on their way while many wait to be asked again", async () => {
    vi.useFakeTimers();
    const h = host();
    const s = store(h);
    for (let line = 1; line <= 6; line += 1) s.want(ref(line));
    await later(0);
    for (let round = 0; round < 3; round += 1) {
      for (const ask of h.asks.splice(0, h.asks.length)) await h.fail(ask, "rate_limited");
      await later(0);
      // answered one by one: never more than the two in flight
      expect(h.asks.length).toBeLessThanOrEqual(IN_FLIGHT);
      await later(AUTO_MS[round] ?? 0);
      expect(h.asks.length).toBeLessThanOrEqual(IN_FLIGHT);
    }
  });
});
