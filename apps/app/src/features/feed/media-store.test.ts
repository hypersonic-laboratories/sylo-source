import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedEvent } from "../../core/chat/store";

import {
  bind,
  dataAddress,
  hear,
  IN_FLIGHT_MAX,
  KEEP,
  look,
  PATIENCE_MS,
  PER_MINUTE,
  pin,
  reset,
  retryFailed,
  seed,
  seedRestored,
  setClock,
  takesPictures,
  undrawable,
  usePictureStore,
  want,
} from "./media-store";

const id = (n: number) => `01J9PICTURE${String(n).padStart(14, "0")}`;
const ids = (count: number, from = 0) => Array.from({ length: count }, (_, i) => id(from + i));
const bytes = (picture: string): FeedEvent => ({ kind: "feed_media", id: picture, mime: "image/webp", data: "AAEC_-8" });
const BUSY_WAIT = 4_100;
const state = (picture: string) => usePictureStore.getState().pictures[picture]?.status;

let asked: string[][];
let unbind: () => void;
let now: number;

beforeEach(() => {
  vi.useFakeTimers();
  now = 1_000_000;
  setClock(() => now);
  asked = [];
  unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) });
});
afterEach(() => {
  unbind();
  reset();
  look([]);
  vi.useRealTimers();
});

describe("asking for pictures", () => {
  it("is eight ids at a time at most, and the next wait for answers", () => {
    want(ids(20));
    expect(asked).toEqual([ids(IN_FLIGHT_MAX)]);
    expect(state(id(0))).toBe("loading");
    hear(bytes(id(0)));
    hear(bytes(id(1)));
    expect(asked).toHaveLength(3);
    expect(asked[1]).toEqual([id(8)]);
    expect(asked[2]).toEqual([id(9)]);
    expect(Math.max(...asked.map((batch) => batch.length))).toBeLessThanOrEqual(IN_FLIGHT_MAX);
  });

  it("never asks twice for a picture held or on its way", () => {
    want(ids(3));
    want(ids(3));
    hear(bytes(id(0)));
    want(ids(3));
    expect(asked).toEqual([ids(3)]);
  });

  it("keeps to the minute's count, and goes on when the oldest has left it", () => {
    const total = PER_MINUTE + 12;
    want(ids(total));
    for (let n = 0; n < total; n++) {
      for (const batch of asked.flat()) hear(bytes(batch));
    }
    expect(asked.flat()).toHaveLength(PER_MINUTE);
    now += 61_000;
    vi.advanceTimersByTime(61_000);
    for (let n = 0; n < total; n++) {
      for (const batch of asked.flat()) hear(bytes(batch));
    }
    expect(asked.flat()).toHaveLength(total);
  });

  it("makes a picture over the minute's count wait as long as it takes, never fail: it is still coming, and then it comes", () => {
    const total = PER_MINUTE + 12;
    want(ids(total));
    for (let n = 0; n < total; n++) {
      for (const batch of asked.flat()) hear(bytes(batch));
    }
    expect(ids(12, PER_MINUTE).map(state)).toEqual(Array(12).fill("loading"));
    for (let second = 0; second < 59; second++) {
      now += 1_000;
      vi.advanceTimersByTime(1_000);
    }
    expect(ids(12, PER_MINUTE).map(state)).toEqual(Array(12).fill("loading"));
    now += 2_000;
    vi.advanceTimersByTime(2_000);
    for (let n = 0; n < total; n++) {
      for (const batch of asked.flat()) hear(bytes(batch));
    }
    expect(asked.flat()).toHaveLength(total);
    expect(ids(12, PER_MINUTE).map(state)).toEqual(Array(12).fill("ready"));
  });

  it("counts the wait for an answer from the moment of the send: a picture behind eight others is not given up for waiting its turn", () => {
    want(ids(9));
    vi.advanceTimersByTime(PATIENCE_MS - 1_000);
    hear(bytes(id(0)));
    expect(asked.at(-1)).toEqual([id(8)]);
    vi.advanceTimersByTime(PATIENCE_MS - 1_000);
    expect(state(id(8))).toBe("loading");
    vi.advanceTimersByTime(2_000);
    expect(state(id(8))).toBe("failed");
  });

  it("counts the wait from the last answer of any kind: on a slow link whose eight in flight take longer than the patience in all, none is given up", () => {
    for (const [round, each] of [2_000, 4_000].entries()) {
      const mine = ids(24, round * 100);
      const wire: string[] = [];
      unbind();
      unbind = bind({ requestFeedMedia: (batch) => wire.push(...batch) });
      const release = pin(mine);
      want(mine);
      const failedEver = new Set<string>();
      for (let t = 0; t < 400_000 && mine.some((one) => state(one) !== "ready"); t += 100) {
        now += 100;
        vi.advanceTimersByTime(100);
        for (const one of mine) if (state(one) === "failed") failedEver.add(one);
        // the server answers one picture every `each` ms, in the order asked
        if (t % each === each - 100 && wire.length > 0) hear(bytes(wire.shift() as string));
      }
      expect([each, failedEver.size]).toEqual([each, 0]);
      expect(mine.map(state)).toEqual(Array(24).fill("ready"));
      release();
    }
  });

  it("gives up what was sent once the connection has said nothing at all for the patience, however many answered before", () => {
    want(ids(8));
    vi.advanceTimersByTime(PATIENCE_MS - 1_000);
    hear(bytes(id(0)));
    vi.advanceTimersByTime(PATIENCE_MS - 1_000);
    expect(state(id(1))).toBe("loading");
    vi.advanceTimersByTime(2_000);
    expect(ids(7, 1).map(state)).toEqual(Array(7).fill("failed"));
  });

  it("frees the place of a picture given up, so the next one is sent: eight that no answer comes for do not stop the pipe for good", () => {
    want(ids(12));
    expect(asked).toEqual([ids(8)]);
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    expect(ids(8).map(state)).toEqual(Array(8).fill("failed"));
    expect(asked.flat()).toEqual(ids(12));
    expect(ids(4, 8).map(state)).toEqual(Array(4).fill("loading"));
    // and those are given up in their turn, counted from their own send
    vi.advanceTimersByTime(PATIENCE_MS - 300);
    expect(ids(4, 8).map(state)).toEqual(Array(4).fill("loading"));
    vi.advanceTimersByTime(400);
    expect(ids(4, 8).map(state)).toEqual(Array(4).fill("failed"));
  });
});

describe("what comes back", () => {
  it("is the bytes as a data address, a picture gone for good, or one that could not be had", () => {
    want(ids(3));
    hear(bytes(id(0)));
    hear({ kind: "feed_media", id: id(1), gone: true });
    hear({ kind: "feed_media", id: id(2), unavailable: true });
    expect(usePictureStore.getState().pictures[id(0)]).toEqual({ status: "ready", source: { uri: "data:image/webp;base64,AAEC/+8=" } });
    expect([state(id(1)), state(id(2))]).toEqual(["gone", "failed"]);
  });

  it("is asked for again after a busy, three times, and then given up", () => {
    want([id(0)]);
    for (let n = 0; n < 3; n++) {
      hear({ kind: "feed_media", id: id(0), busy: true });
      expect(state(id(0))).toBe("loading");
      vi.advanceTimersByTime(4_100);
    }
    expect(asked).toHaveLength(4);
    hear({ kind: "feed_media", id: id(0), busy: true });
    expect(state(id(0))).toBe("failed");
  });

  it("has its three tries after a busy again when it is asked for again after it failed", () => {
    const release = pin([id(0)]);
    want([id(0)]);
    for (let n = 0; n < 4; n++) {
      hear({ kind: "feed_media", id: id(0), busy: true });
      vi.advanceTimersByTime(4_100);
    }
    expect(state(id(0))).toBe("failed");
    retryFailed();
    hear({ kind: "feed_media", id: id(0), busy: true });
    expect(state(id(0))).toBe("loading");
    release();
  });

  it("is a failure for a picture asked for again after a busy that no answer comes for, counted from that send", () => {
    want([id(0)]);
    hear({ kind: "feed_media", id: id(0), busy: true });
    vi.advanceTimersByTime(3_900);
    expect(asked).toHaveLength(1);
    vi.advanceTimersByTime(200);
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(PATIENCE_MS - 300);
    expect(state(id(0))).toBe("loading");
    vi.advanceTimersByTime(400);
    expect(state(id(0))).toBe("failed");
  });

  it("is not given up while it waits to be asked for again after a busy, however long that is", () => {
    want([id(0)]);
    hear({ kind: "feed_media", id: id(0), busy: true });
    vi.advanceTimersByTime(3_900);
    expect(state(id(0))).toBe("loading");
  });

  it("is a failure for an id that no answer comes for, fifteen seconds after it was sent", () => {
    want([id(0)]);
    vi.advanceTimersByTime(14_900);
    expect(state(id(0))).toBe("loading");
    vi.advanceTimersByTime(200);
    expect(state(id(0))).toBe("failed");
    expect(PATIENCE_MS).toBe(15_000);
  });

  it("is ignored for an id nobody asked for", () => {
    hear(bytes(id(5)));
    expect(state(id(5))).toBeUndefined();
  });

  it("is taken when it comes after the picture was given up, while a post still wants it: the picture comes back", () => {
    const release = pin([id(0)]);
    want([id(0)]);
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    expect(state(id(0))).toBe("failed");
    hear(bytes(id(0)));
    expect(usePictureStore.getState().pictures[id(0)]).toEqual({ status: "ready", source: { uri: "data:image/webp;base64,AAEC/+8=" } });
    release();
  });

  it("is taken when it comes after the picture was given up and asked for again, and the second answer changes nothing", () => {
    const release = pin([id(0)]);
    want([id(0)]);
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    retryFailed();
    expect(asked).toEqual([[id(0)], [id(0)]]);
    hear(bytes(id(0)));
    expect(state(id(0))).toBe("ready");
    hear({ kind: "feed_media", id: id(0), busy: true });
    expect(state(id(0))).toBe("ready");
    vi.advanceTimersByTime(PATIENCE_MS + 5_000);
    expect(state(id(0))).toBe("ready");
    expect(asked).toHaveLength(2);
    release();
  });

  it("is taken late without asking for the picture once more: it leaves the queue", () => {
    const release = pin(ids(16));
    want(ids(16));
    vi.advanceTimersByTime(PATIENCE_MS + 10);
    retryFailed();
    // 0 to 7 failed and are queued again behind the eight now in flight; the late bytes of 0 come before their turn
    hear(bytes(id(0)));
    expect(state(id(0))).toBe("ready");
    hear(bytes(id(8)));
    expect(asked.at(-1)).toEqual([id(1)]);
    release();
  });

  it("is not taken as an answer when it is a late `busy` for a picture given up and queued again: it keeps its place in the queue", () => {
    const release = pin(ids(16));
    want(ids(16));
    vi.advanceTimersByTime(PATIENCE_MS + 10);
    retryFailed();
    hear({ kind: "feed_media", id: id(0), busy: true });
    hear(bytes(id(8)));
    expect(asked.at(-1)).toEqual([id(0)]);
    release();
  });

  it("is word that the picture is gone, even when it comes after the picture was given up", () => {
    const release = pin([id(0)]);
    want([id(0)]);
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    hear({ kind: "feed_media", id: id(0), gone: true });
    expect(state(id(0))).toBe("gone");
    release();
  });

  it("is not taken late when it is anything but the bytes or word of its being gone, nor when no post wants the picture any more", () => {
    const release = pin([id(0), id(1)]);
    want([id(0), id(1)]);
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    hear({ kind: "feed_media", id: id(0), busy: true });
    hear({ kind: "feed_media", id: id(0), unavailable: true });
    expect(state(id(0))).toBe("failed");
    vi.advanceTimersByTime(BUSY_WAIT);
    expect(asked).toHaveLength(1);
    release();
    hear(bytes(id(1)));
    expect(state(id(1))).toBe("failed");
  });

  it("is asked for again once the list is read again, for those a post on screen holds", () => {
    const release = pin([id(0)]);
    want([id(0), id(1)]);
    hear({ kind: "feed_media", id: id(0), unavailable: true });
    hear({ kind: "feed_media", id: id(1), unavailable: true });
    retryFailed();
    expect(asked.at(-1)).toEqual([id(0)]);
    release();
  });
});

describe("keeping pictures", () => {
  it("lets the oldest go beyond the most it keeps, and never one a post on screen holds", () => {
    const release = pin([id(0)]);
    const total = KEEP + 5;
    for (let n = 0; n < total; n++) {
      want([id(n)]);
      hear(bytes(id(n)));
    }
    expect(state(id(0))).toBe("ready");
    expect(state(id(1))).toBeUndefined();
    expect(state(id(total - 1))).toBe("ready");
    expect(Object.values(usePictureStore.getState().pictures).filter((picture) => picture.status === "ready")).toHaveLength(KEEP);
    release();
  });

  it("lets go of everything with the connection", () => {
    want(ids(2));
    hear(bytes(id(0)));
    unbind();
    expect(usePictureStore.getState().pictures).toEqual({});
    // with no connection a picture wanted is not asked for, and is not left in no state either: it waits like any other
    want([id(0)]);
    expect(state(id(0))).toBe("loading");
    expect(asked).toEqual([ids(2)]);
  });

  it("holds a bundled picture without asking for it", () => {
    seed("sample", 7);
    want(["sample"]);
    expect(asked).toEqual([]);
    expect(usePictureStore.getState().pictures.sample).toEqual({ status: "ready", source: 7 });
    reset();
  });
});

describe("a data address", () => {
  it("is the frame's base64url as base64, padded", () => {
    expect(dataAddress("image/webp", "AAEC_-8")).toBe("data:image/webp;base64,AAEC/+8=");
    expect(dataAddress("image/webp", "AAECAw")).toBe("data:image/webp;base64,AAECAw==");
    expect(dataAddress("image/webp", "AAEC")).toBe("data:image/webp;base64,AAEC");
  });
});

describe("a picture whose bytes would not draw", () => {
  it("leaves the post as one that is gone, and is not asked for again", () => {
    want([id(0)]);
    hear(bytes(id(0)));
    expect(state(id(0))).toBe("ready");
    undrawable(id(0));
    expect(state(id(0))).toBe("gone");
    want([id(0)]);
    retryFailed();
    expect(asked).toEqual([[id(0)]]);
  });
});

/** A connection as the real one answers: with no socket open, every id is answered `unavailable` at once, inside the call. */
function socket() {
  const sent: string[][] = [];
  const link = {
    open: false,
    requestFeedMedia(batch: readonly string[]) {
      if (link.open) sent.push([...batch]);
      else for (const picture of batch) hear({ kind: "feed_media", id: picture, unavailable: true });
    },
  };
  return { link, sent };
}

describe("a post on screen while the connection is not what it was", () => {
  it("is asked for again once a connection opens, for a post drawn before there was one (a launch from the device's cache)", () => {
    unbind();
    const release = pin([id(0), id(1)]);
    want([id(0), id(1)]);
    expect(asked).toEqual([]);
    expect(state(id(0))).toBe("loading");
    unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) });
    expect(asked).toEqual([[id(0), id(1)]]);
    hear(bytes(id(0)));
    expect(state(id(0))).toBe("ready");
    release();
  });

  it("is asked for again when a new connection takes the place of the one that went, as the pictures it held are let go", () => {
    const release = pin([id(0), id(1)]);
    want([id(0), id(1)]);
    hear(bytes(id(0)));
    unbind();
    unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) });
    expect(asked.at(-1)).toEqual([id(0), id(1)]);
    expect(state(id(0))).toBe("loading");
    release();
  });

  it("waits for a connection that is not open yet as the bone, as long as it takes, and is asked for as it opens", () => {
    unbind();
    const { link, sent } = socket();
    unbind = bind(link, false);
    const release = pin(ids(3));
    want(ids(3));
    // nothing is sent to a socket that is not open (so nothing is answered `unavailable`, and no minute's count is spent)
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(10 * PATIENCE_MS);
    expect(ids(3).map(state)).toEqual(["loading", "loading", "loading"]);
    link.open = true;
    takesPictures(true);
    expect(sent).toEqual([ids(3)]);
    hear(bytes(id(1)));
    expect(state(id(1))).toBe("ready");
    release();
  });

  it("is asked for again when a connection opens after the first answered `unavailable` at once (a launch: bound before the socket was open)", () => {
    unbind();
    const { link, sent } = socket();
    // the store was told the connection takes pictures a moment too soon: every id is answered at once, inside the call that sent it
    unbind = bind(link, true);
    const release = pin(ids(12));
    want(ids(12));
    expect(ids(12).map(state)).toEqual(Array(12).fill("failed"));
    takesPictures(false);
    link.open = true;
    takesPictures(true);
    expect(sent).toEqual([ids(8)]);
    for (const picture of ids(8)) hear(bytes(picture));
    expect(sent.flat()).toEqual(ids(12));
    expect(ids(12).map(state)).toEqual([...Array(8).fill("ready"), ...Array(4).fill("loading")]);
    release();
  });

  it("takes back what was sent to a connection that then closed, and asks for it again as the next opens, not left to time out", () => {
    const release = pin(ids(3));
    want(ids(3));
    expect(asked).toEqual([ids(3)]);
    takesPictures(false);
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    expect(ids(3).map(state)).toEqual(["loading", "loading", "loading"]);
    takesPictures(true);
    expect(asked).toEqual([ids(3), ids(3)]);
    release();
  });

  it("asks again for those the person is looking at before the others, oldest first otherwise", () => {
    const release = pin(ids(30));
    want(ids(30));
    for (const picture of ids(8)) hear(bytes(picture));
    look([id(25), id(26), id(27)]);
    unbind();
    unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) });
    expect(asked.at(-1)).toEqual([id(25), id(26), id(27), id(0), id(1), id(2), id(3), id(4)]);
    release();
  });

  it("asks again, when a connection opens, for what failed in the order the person is looking at", () => {
    const release = pin(ids(3));
    want(ids(3));
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    look([id(2)]);
    takesPictures(false);
    takesPictures(true);
    expect(asked.at(-1)).toEqual([id(2), id(0), id(1)]);
    release();
  });

  it("does not ask twice for a picture told busy when the connection changes before the second ask", () => {
    const release = pin([id(0)]);
    want([id(0)]);
    hear({ kind: "feed_media", id: id(0), busy: true });
    const second: string[][] = [];
    unbind();
    unbind = bind({ requestFeedMedia: (batch) => second.push([...batch]) });
    expect(second).toEqual([[id(0)]]);
    vi.advanceTimersByTime(10_000);
    expect(second).toEqual([[id(0)]]);
    release();
  });

  it("gives a picture sent again on a new connection its own full patience, not what was left of the old one's", () => {
    const release = pin([id(0)]);
    want([id(0)]);
    vi.advanceTimersByTime(10_000);
    unbind();
    unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) });
    vi.advanceTimersByTime(PATIENCE_MS - 5_000 + 100);
    expect(state(id(0))).toBe("loading");
    vi.advanceTimersByTime(5_000);
    expect(state(id(0))).toBe("failed");
    release();
  });

  it("sends the pictures that waited for a connection, as it opens, in the order the person is looking at", () => {
    unbind();
    unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) }, false);
    const release = pin(ids(12));
    want(ids(12));
    look([id(10), id(11)]);
    takesPictures(true);
    expect(asked[0]?.slice(0, 3)).toEqual([id(10), id(11), id(0)]);
    release();
  });

  it("does not spend the minute's count on a connection that comes and goes: a new one has its own", () => {
    const release = pin(ids(16));
    want(ids(16));
    for (let flip = 0; flip < 20; flip++) {
      takesPictures(false);
      takesPictures(true);
    }
    const sent = asked.flat().length;
    for (const picture of asked.at(-1) ?? []) hear(bytes(picture));
    expect(asked.flat().length).toBeGreaterThan(sent);
    expect(ids(16).map(state)).toEqual([...Array(8).fill("ready"), ...Array(8).fill("loading")]);
    release();
  });

  it("does not ask for a picture whose post has gone from the screen", () => {
    const release = pin([id(0), id(1)]);
    want([id(0), id(1)]);
    release();
    unbind();
    unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) });
    expect(asked).toEqual([[id(0), id(1)]]);
    expect(asked).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(usePictureStore.getState().pictures).toEqual({});
  });
});

describe("the pictures put back from the device's cache", () => {
  it("take the place of a picture a post already wants (the cache opened after the post was drawn), which is then not asked for", () => {
    unbind();
    unbind = bind({ requestFeedMedia: (batch) => asked.push([...batch]) }, false);
    const release = pin([id(0), id(1)]);
    want([id(0), id(1)]);
    expect(seedRestored(id(0), { uri: "data:image/webp;base64,AAEC" })).toBe(true);
    expect(state(id(0))).toBe("ready");
    takesPictures(true);
    expect(asked).toEqual([[id(1)]]);
    release();
  });

  it("take the place of a picture already sent, and its bytes arriving later change nothing", () => {
    const release = pin([id(0)]);
    want([id(0)]);
    expect(seedRestored(id(0), { uri: "data:image/webp;base64,AAEC" })).toBe(true);
    vi.advanceTimersByTime(PATIENCE_MS + 100);
    expect(state(id(0))).toBe("ready");
    hear(bytes(id(0)));
    expect(usePictureStore.getState().pictures[id(0)]).toEqual({ status: "ready", source: { uri: "data:image/webp;base64,AAEC" } });
    release();
  });

  it("never take the place of bytes this session already holds", () => {
    want([id(0)]);
    hear(bytes(id(0)));
    expect(seedRestored(id(0), { uri: "data:image/webp;base64,OLD" })).toBe(false);
    expect(usePictureStore.getState().pictures[id(0)]).toEqual({ status: "ready", source: { uri: "data:image/webp;base64,AAEC/+8=" } });
  });
});
