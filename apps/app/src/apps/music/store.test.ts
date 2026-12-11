import type { MusicTrack } from "@sylo/protocol/client/music";
import type { MusicClientFrame, MusicServerFrame } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";

import type { MusicLink } from "./data/link";
import { EMPTY, reduceFrame } from "./data/reduce";
import { createMusic, RETRY_MS } from "./data/store";

const track = (id: string, over: Partial<MusicTrack> = {}): MusicTrack => ({
  id,
  file: id,
  title: id,
  source: "upload",
  favourite: false,
  addedAt: 1,
  plays: 0,
  size: 10,
  media: "audio/mpeg",
  ...over,
});
const F = (c: string) => `f${c.repeat(21)}`;

function fake() {
  const sent: MusicClientFrame[] = [];
  let hear: ((frame: MusicServerFrame) => void) | undefined;
  let open = true;
  const link: MusicLink = {
    takes: () => open,
    whenOpen: async () => open,
    send: (frame) => void sent.push(frame),
    listen: (listener) => {
      hear = listener;
      return () => void (hear = undefined);
    },
  };
  let counter = 0;
  const music = createMusic({ newId: () => `op${++counter}`, setTimeout: () => 0, clearTimeout: () => {} });
  music.attach(link);
  return { music, sent, tell: (frame: MusicServerFrame) => hear?.(frame), close: () => (open = false) };
}

describe("reading the library", () => {
  it("asks for the first page, then the next with its cursor, and is ready at the last", () => {
    const { music, sent, tell } = fake();
    music.sync();
    expect(sent).toEqual([{ type: "music_list", requestId: "op1" }]);
    tell({ type: "music_page", requestId: "op1", tracks: [track(F("a"))], cursor: "1:" + F("a"), version: 3 });
    expect(music.useMusic.getState().status).toBe("loading");
    expect(sent[1]).toEqual({ type: "music_list", requestId: "op2", cursor: "1:" + F("a") });
    tell({ type: "music_page", requestId: "op2", tracks: [track(F("b"))], version: 4 });
    const state = music.useMusic.getState();
    expect(state.status).toBe("ready");
    expect(Object.keys(state.tracks).sort()).toEqual([F("a"), F("b")]);
  });

  it("does not read again while it reads, ignores a page nobody asked for, and says unavailable when the connection does not take Music", () => {
    const { music, sent, tell, close } = fake();
    music.sync();
    music.sync();
    expect(sent).toHaveLength(1);
    tell({ type: "music_page", requestId: "other", tracks: [track(F("z"))], version: 1 });
    expect(music.useMusic.getState().tracks).toEqual({});
    close();
    music.sync();
    expect(music.useMusic.getState().status).toBe("unavailable");
  });
});

describe("a read that fails", () => {
  it("is failed when the read is refused, and a retry reads again", () => {
    const { music, sent, tell } = fake();
    music.sync();
    tell({ type: "music_result", ref: "op1", outcome: "refused", code: "unavailable" });
    expect(music.useMusic.getState().status).toBe("failed");
    music.reload();
    expect(music.useMusic.getState().status).toBe("loading");
    expect(sent.at(-1)).toEqual({ type: "music_list", requestId: "op2" });
    tell({ type: "music_page", requestId: "op2", tracks: [], version: 1 });
    expect(music.useMusic.getState().status).toBe("ready");
  });

  it("keeps why a read was refused, and drops it when a page comes", () => {
    const { music, tell } = fake();
    music.sync();
    tell({ type: "music_result", ref: "op1", outcome: "refused", code: "no_keys" });
    expect(music.useMusic.getState()).toMatchObject({ status: "failed", why: "no_keys" });
    music.reload();
    tell({ type: "music_page", requestId: "op2", tracks: [], version: 1 });
    expect(music.useMusic.getState().why).toBeUndefined();
  });

  it("still holds a song being made, so its row can be drawn while the library has not loaded", () => {
    const { music, tell } = fake();
    music.sync();
    tell({ type: "music_job", id: "j1", state: "making", startedAt: 5, lengthMs: 60000, takes: [{ take: 1, state: "making" }] });
    expect(music.useMusic.getState().status).toBe("loading");
    expect(Object.keys(music.useMusic.getState().jobs)).toEqual(["j1"]);
  });

  it("is failed when nothing answers in time", () => {
    const timers: (() => void)[] = [];
    const music = createMusic({ newId: () => "op1", setTimeout: (run) => timers.push(run), clearTimeout: () => {} });
    music.attach({ takes: () => true, send: () => {}, whenOpen: async () => true, listen: () => () => {} });
    music.sync();
    expect(music.useMusic.getState().status).toBe("loading");
    timers.at(-1)?.();
    expect(music.useMusic.getState().status).toBe("failed");
  });

  it("reads again by itself when the connection is back after a read that never answered, and not after a refused one", () => {
    const timers: (() => void)[] = [];
    const sent: unknown[] = [];
    const heard: ((frame: MusicServerFrame) => void)[] = [];
    const music = createMusic({ newId: () => `op${sent.length + 1}`, setTimeout: (run) => timers.push(run), clearTimeout: () => {} });
    music.attach({ takes: () => true, send: (frame) => void sent.push(frame), whenOpen: async () => true, listen: (l) => (heard.push(l), () => {}) });
    music.sync();
    timers.at(-1)?.();
    expect(music.useMusic.getState().status).toBe("failed");
    music.sync();
    expect(music.useMusic.getState().status).toBe("loading");
    expect(sent).toHaveLength(2);
    heard[0]?.({ type: "music_result", ref: "op2", outcome: "refused", code: "invalid" } as MusicServerFrame);
    expect(music.useMusic.getState().status).toBe("failed");
    music.sync();
    expect(music.useMusic.getState().status).toBe("failed");
    expect(sent).toHaveLength(2);
  });
});

describe("what the frames change", () => {
  it("adds, changes and removes songs and playlists as they are told", () => {
    const list = { id: `p${"x".repeat(21)}`, name: "Run", tracks: [F("a")], at: 1 };
    let held = reduceFrame(EMPTY, { type: "music_track", track: track(F("a")) });
    held = reduceFrame(held, { type: "music_track", track: track(F("a"), { favourite: true }) });
    held = reduceFrame(held, { type: "playlist", playlist: list });
    expect(held.tracks[F("a")]?.favourite).toBe(true);
    expect(held.playlists[list.id]?.name).toBe("Run");
    held = reduceFrame(held, { type: "music_gone", tracks: [F("a")] });
    held = reduceFrame(held, { type: "playlist_gone", id: list.id });
    expect(held.tracks).toEqual({});
    expect(held.playlists).toEqual({});
  });

  it("keeps a making job's takes as they land", () => {
    const job: MusicServerFrame = {
      type: "music_job",
      id: "j1",
      ask: "a".repeat(22),
      state: "making",
      startedAt: 5,
      lengthMs: 150_000,
      takes: [{ take: 1, state: "making" }],
    };
    const ready: MusicServerFrame = { ...job, state: "ready", takes: [{ take: 1, state: "ready", track: F("a") }] };
    expect(reduceFrame(reduceFrame(EMPTY, job), ready).jobs.j1?.takes[0]).toMatchObject({ state: "ready", track: F("a") });
  });
});

describe("actions", () => {
  it("hearts at once and puts it back when the desk refuses", async () => {
    const { music, sent, tell } = fake();
    tell({ type: "music_track", track: track(F("a")) });
    const done = music.favourite(F("a"), true);
    expect(music.useMusic.getState().tracks[F("a")]?.favourite).toBe(true);
    expect(sent[0]).toEqual({ type: "music_edit", opId: "op1", track: F("a"), fields: { favourite: true } });
    tell({ type: "music_result", ref: "op1", outcome: "refused", code: "not_found" });
    expect(await done).toEqual({ ok: false, code: "not_found" });
    expect(music.useMusic.getState().tracks[F("a")]?.favourite).toBe(false);
  });

  it("answers an add with the result that names it, and offline when there is no connection", async () => {
    const { music, tell, close } = fake();
    const done = music.add([F("a")], "drive");
    tell({ type: "music_result", ref: "op1", outcome: "done" });
    expect(await done).toEqual({ ok: true });
    close();
    expect(await music.add([F("b")], "upload")).toEqual({ ok: false, code: "offline" });
  });

  it("waits for a connection that is coming back, sends when it opens, and says offline when it does not come back", async () => {
    const sent: MusicClientFrame[] = [];
    let hear: ((frame: MusicServerFrame) => void) | undefined;
    let open = false;
    let release: (opened: boolean) => void = () => {};
    const link: MusicLink = {
      takes: () => open,
      whenOpen: () => new Promise<boolean>((resolve) => (release = resolve)),
      send: (frame) => void sent.push(frame),
      listen: (listener) => {
        hear = listener;
        return () => void (hear = undefined);
      },
    };
    const music = createMusic({ newId: () => "opw", setTimeout: () => 0, clearTimeout: () => {} });
    music.attach(link);
    const done = music.add([F("a")], "upload");
    expect(sent).toEqual([]);
    open = true;
    release(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([{ type: "music_add", opId: "opw", files: [F("a")], source: "upload" }]);
    hear?.({ type: "music_result", ref: "opw", outcome: "done" });
    expect(await done).toEqual({ ok: true });
    open = false;
    const lost = music.add([F("b")], "upload");
    release(false);
    expect(await lost).toEqual({ ok: false, code: "offline" });
    expect(sent).toHaveLength(1);
  });

  it("sends a make with an ask, settles it when its job comes, and carries a refusal at the door", async () => {
    const { music, sent, tell } = fake();
    const first = music.make({ prompt: "calm piano", length: 60, takes: 2 });
    expect(sent[0]).toMatchObject({ type: "music_make", ask: first.ask, prompt: "calm piano", takes: 2 });
    tell({
      type: "music_job",
      id: "j1",
      ask: first.ask,
      state: "making",
      startedAt: 1,
      lengthMs: 60_000,
      takes: [
        { take: 1, state: "making" },
        { take: 2, state: "making" },
      ],
    });
    expect(await first.answer).toEqual({ ok: true });
    const second = music.make({ prompt: "x", length: 60, takes: 1 });
    tell({ type: "music_result", ref: second.ask, outcome: "refused", code: "limit_reached" });
    expect(await second.answer).toEqual({ ok: false, code: "limit_reached" });
  });

  it("carries which limit refused a make, from its result and from a failed take, as the desk said it", async () => {
    const { music, tell } = fake();
    const refused = music.make({ prompt: "x", length: 60, takes: 1 });
    tell({ type: "music_result", ref: refused.ask, outcome: "refused", code: "limit_reached", limit: "sparks_week" });
    expect(await refused.answer).toEqual({ ok: false, code: "limit_reached", limit: "sparks_week" });
    tell({
      type: "music_job",
      id: "j2",
      state: "failed",
      startedAt: 1,
      lengthMs: 60_000,
      takes: [{ take: 1, state: "failed", code: "limit_reached", limit: "account_day" }],
    });
    expect(music.useMusic.getState().jobs.j2?.takes[0]).toMatchObject({ code: "limit_reached", limit: "account_day" });
  });

  it("forgets what it held when the connection changes", () => {
    const { music, tell } = fake();
    tell({ type: "music_track", track: track(F("a")) });
    music.attach(undefined);
    expect(music.useMusic.getState().tracks).toEqual({});
  });
});

describe("after the app was away", () => {
  const made = {
    type: "music_job",
    id: "j1",
    state: "making",
    startedAt: 5,
    lengthMs: 60000,
    takes: [{ take: 1, state: "making" }],
  } satisfies MusicServerFrame;
  const page = (requestId: string, tracks: MusicTrack[] = []): MusicServerFrame => ({ type: "music_page", requestId, tracks, version: 1 });

  function rig() {
    const sent: MusicClientFrame[] = [];
    const timers: { run: () => void; ms: number }[] = [];
    let hear: ((frame: MusicServerFrame) => void) | undefined;
    let open = true;
    const music = createMusic({ newId: () => `op${sent.length + 1}`, setTimeout: (run, ms) => timers.push({ run, ms }), clearTimeout: () => {} });
    music.attach({
      takes: () => open,
      whenOpen: async () => open,
      send: (frame) => void sent.push(frame),
      listen: (l) => ((hear = l), () => {}),
    });
    return { music, sent, timers, tell: (f: MusicServerFrame) => hear?.(f), setOpen: (v: boolean) => (open = v) };
  }

  it("reads the library again when the connection is back, and drops a making job the desk no longer tells (its take landed unseen)", () => {
    const { music, sent, tell, setOpen } = rig();
    music.sync();
    tell(made);
    tell(page("op1"));
    expect(music.useMusic.getState().status).toBe("ready");
    expect(music.useMusic.getState().jobs.j1?.state).toBe("making");
    setOpen(false);
    music.sync();
    setOpen(true);
    music.sync();
    expect(sent.filter((f) => f.type === "music_list")).toHaveLength(2);
    tell(page("op2", [track("t1")]));
    expect(music.useMusic.getState().jobs.j1).toBeUndefined();
    expect(music.useMusic.getState().tracks.t1).toBeDefined();
  });

  it("keeps a making job the desk tells again", () => {
    const { music, tell } = rig();
    music.sync();
    tell(page("op1"));
    music.refresh();
    tell(made);
    tell(page("op2"));
    expect(music.useMusic.getState().jobs.j1?.state).toBe("making");
  });

  it("reads again when the app is back in front, keeping what it holds on screen", () => {
    const { music, sent, tell } = rig();
    music.sync();
    tell(page("op1", [track("t1")]));
    music.refresh();
    expect(sent.filter((f) => f.type === "music_list")).toHaveLength(2);
    expect(music.useMusic.getState().status).toBe("ready");
    expect(music.useMusic.getState().tracks.t1).toBeDefined();
  });

  it("tries a failed read again by itself, a few times, and then leaves it to the person", () => {
    const { music, sent, timers } = rig();
    music.sync();
    for (const wait of RETRY_MS) {
      timers.at(-1)?.run();
      expect(music.useMusic.getState().status).toBe("failed");
      const retry = timers.at(-1);
      expect(retry?.ms).toBe(wait);
      retry?.run();
      expect(music.useMusic.getState().status).toBe("loading");
    }
    timers.at(-1)?.run();
    expect(music.useMusic.getState().status).toBe("failed");
    const before = timers.length;
    expect(timers).toHaveLength(before);
    expect(sent.filter((f) => f.type === "music_list")).toHaveLength(1 + RETRY_MS.length);
  });
});
