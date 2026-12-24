import { encodeBase64url } from "@sylo/protocol/base64url";
import type { MusicTrack } from "@sylo/protocol/client/music";
import type { MusicClientFrame, MusicServerFrame } from "@sylo/protocol/client/session";
import { describe, expect, it, vi } from "vitest";
import { type AudioBackend, type BackendStatus, type EnginePresence, MusicEngine } from "@/audio/engine-core";
import { fakeSource, fakeStore, settle, song } from "@/audio/test-kit";
import { PHONE_LIMITS, PlayWindow } from "@/audio/window";
import { filePathOf } from "../../../test-support/file-path";
import { createAutoplay } from "./autoplay";
import type { MusicLink } from "./data/link";
import { createMusic } from "./data/store";
import { createPlay } from "./play";

type Event = "hidden" | "away" | "back" | "front";

// play.ts wires the app's own engine, chat and Files at import; the guard builds its own over `createPlay`, so those modules stay out of the test
vi.mock("./engine", () => ({ musicEngine: () => undefined, engineMade: () => false }));
vi.mock("@/core/app-presence-platform", () => ({ appPresence: {} }));
vi.mock("@/core/files/files", () => ({ fileLibrary: async () => [] }));
vi.mock("@/features/chat/live-chat", () => ({ liveChat: () => undefined }));

const tracks = [song(1), song(2), song(3)];
const record = (n: number): MusicTrack => ({
  id: tracks[n - 1]?.id ?? "",
  file: tracks[n - 1]?.id ?? "",
  title: `Song ${n}`,
  source: "made",
  favourite: false,
  addedAt: 1,
  plays: 0,
  size: 1000,
  media: "audio/mpeg",
});
const digestOf = (hex: string): string => encodeBase64url(Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16)));

/** The real store, play and engine; only the connection, the platform player and the app's presence are fakes. */
function rig() {
  const sent: MusicClientFrame[] = [];
  let hear: ((frame: MusicServerFrame) => void) | undefined;
  const link: MusicLink = {
    takes: () => true,
    whenOpen: async () => true,
    send: (frame) => void sent.push(frame),
    listen: (listener) => {
      hear = listener;
      return () => void (hear = undefined);
    },
  };
  let counter = 0;
  const music = createMusic({ newId: () => `op${++counter}`, setTimeout: () => 0, clearTimeout: () => {} });
  music.attach(link);
  music.sync();

  const calls: string[] = [];
  let status: ((status: BackendStatus) => void) | undefined;
  const backend: AudioBackend = {
    applyMode: () => {},
    activateLockScreen: () => {},
    replace: () => calls.push("replace"),
    updateLockScreenMetadata: () => {},
    cover: () => undefined,
    picture: (uri) => uri,
    play: () => calls.push("play"),
    pause: () => calls.push("pause"),
    seek: () => {},
    unload: () => undefined,
    onStatus: (listener) => {
      status = listener;
      return () => {};
    },
    onRemote: () => () => {},
    release: () => {},
  };
  const listeners = new Set<(event: Event, ms: number) => void>();
  const presence: EnginePresence = {
    keep: () => () => {},
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    isHidden: () => false,
    isAway: () => false,
  };
  const source = fakeSource(tracks);
  const engine = new MusicEngine({
    backend,
    window: new PlayWindow(source, fakeStore(), PHONE_LIMITS),
    presence,
    sendPlays: async () => {},
    timers: { setInterval: () => 1, clearInterval: () => {} },
    openToKeepListening: "Open Sylo to keep listening",
    random: () => 0.5,
  });
  const play = createPlay({
    engine: () => engine,
    digests: async (ids) =>
      new Map(ids.flatMap((id) => (tracks.find((s) => s.id === id) ? [[id, digestOf(tracks.find((s) => s.id === id)?.sha256 ?? "")] as const] : []))),
  });
  const voices = new Set<{ began(): void; ended(): void }>();
  const autoplay = createAutoplay({
    music,
    play: play.playSongs,
    player: () => engine.getState(),
    presence,
    voice: { subscribe: (listener) => (voices.add(listener), () => void voices.delete(listener)) },
  });
  const drain = async () => {
    for (let i = 0; i < 40; i += 1) await settle();
  };
  const tell = (frame: MusicServerFrame) => hear?.(frame);
  tell({ type: "music_page", requestId: "op1", tracks: [], version: 1 });
  const job = (
    ask: string | undefined,
    state: "making" | "ready" | "failed",
    takes: { take: 1 | 2; state: "making" | "ready" | "failed"; track?: string }[],
  ): MusicServerFrame => ({
    type: "music_job",
    id: "job1",
    ...(ask === undefined ? {} : { ask }),
    state,
    startedAt: 1,
    lengthMs: 60_000,
    takes,
  });
  const make = (takes: 1 | 2 = 1) => {
    const made = autoplay.make({ prompt: "calm piano", length: 60, takes });
    return made.ask;
  };
  return {
    music,
    engine,
    autoplay,
    calls,
    sent,
    tell,
    job,
    make,
    drain,
    presence: (event: Event) => {
      for (const listener of listeners) listener(event, 0);
    },
    voiceBegan: () => voices.forEach((v) => v.began()),
    finish: () => status?.({ positionMs: 0, playing: false, waiting: false, didJustFinish: true }),
    outcome: (ask: string) => autoplay.useAutoplay.getState()[ask],
    sentAsk: () => (sent.find((frame) => frame.type === "music_make") as { ask: string } | undefined)?.ask,
  };
}

const track = (n: number): MusicServerFrame => ({ type: "music_track", track: record(n) });
const playsOf = (calls: string[]) => calls.filter((call) => call === "play").length;

describe("a song made from Music's Make plays by itself", () => {
  it("starts take 1 through the real store, play and engine when its ready frame lands", async () => {
    const r = rig();
    const ask = r.make();
    expect(r.sentAsk()).toBe(ask);
    r.tell(r.job(ask, "making", [{ take: 1, state: "making" }]));
    r.tell(track(1));
    r.tell(r.job(ask, "ready", [{ take: 1, state: "ready", track: "t1" }]));
    await r.drain();
    expect(r.calls).toEqual(["pause", "replace", "play"]);
    expect(r.engine.getState()).toMatchObject({ status: "playing", current: { id: "t1" } });
    expect(r.outcome(ask)).toBe("played");
  });

  it("is wired from the sheet: MakeSheet asks autoplay, never the store, to make", () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const source = fs.readFileSync(filePathOf(new URL("./MakeSheet.tsx", import.meta.url)), "utf8");
    expect(source).toContain("autoplay.make(");
    expect(source).not.toMatch(/\bmusic\.make\(/);
  });

  it("does not play a job with no ask, or an ask this device never sent", async () => {
    const r = rig();
    r.tell(track(1));
    r.tell(r.job(undefined, "ready", [{ take: 1, state: "ready", track: "t1" }]));
    r.tell(r.job("A".repeat(22), "ready", [{ take: 1, state: "ready", track: "t1" }]));
    await r.drain();
    expect(r.calls).toEqual([]);
    expect(r.engine.getState().status).toBe("idle");
  });

  it("does not play a ready heard after the app was away, and says the song is held", async () => {
    const r = rig();
    const ask = r.make();
    r.tell(r.job(ask, "making", [{ take: 1, state: "making" }]));
    r.presence("hidden");
    r.presence("front");
    r.tell(track(1));
    r.tell(r.job(ask, "ready", [{ take: 1, state: "ready", track: "t1" }]));
    await r.drain();
    expect(r.calls).toEqual([]);
    expect(r.outcome(ask)).toBe("held");
  });

  it("puts take 1 next, and leaves the song that plays alone, when the player is busy", async () => {
    const r = rig();
    await createPlay({ engine: () => r.engine, digests: async () => new Map([["t2", digestOf(tracks[1]?.sha256 ?? "")]]) }).playSongs([record(2)]);
    await r.drain();
    expect(r.engine.getState()).toMatchObject({ status: "playing", current: { id: "t2" } });
    r.calls.length = 0;
    const ask = r.make();
    r.tell(track(1));
    r.tell(r.job(ask, "ready", [{ take: 1, state: "ready", track: "t1" }]));
    await r.drain();
    expect(r.engine.getState()).toMatchObject({ status: "playing", current: { id: "t2" } });
    expect(r.engine.queued().map((each) => each.id)).toContain("t1");
    expect(r.calls).not.toContain("replace");
    expect(r.outcome(ask)).toBe("next");
  });

  it("does not start over a voice message", async () => {
    const r = rig();
    r.voiceBegan();
    const ask = r.make();
    r.tell(track(1));
    r.tell(r.job(ask, "ready", [{ take: 1, state: "ready", track: "t1" }]));
    await r.drain();
    expect(r.calls).toEqual([]);
    expect(r.outcome(ask)).toBe("held");
  });

  it("plays once for a job told again, and take 1 when take 2 is ready first", async () => {
    const r = rig();
    const ask = r.make(2);
    r.tell(track(1));
    r.tell(track(2));
    r.tell(
      r.job(ask, "making", [
        { take: 1, state: "making" },
        { take: 2, state: "ready", track: "t2" },
      ]),
    );
    await r.drain();
    expect(r.calls).toEqual([]);
    const ready = r.job(ask, "ready", [
      { take: 1, state: "ready", track: "t1" },
      { take: 2, state: "ready", track: "t2" },
    ]);
    r.tell(ready);
    r.tell(ready);
    r.tell(ready);
    await r.drain();
    expect(playsOf(r.calls)).toBe(1);
    expect(r.engine.getState().current?.id).toBe("t1");
  });

  it("plays take 2 when take 1 failed", async () => {
    const r = rig();
    const ask = r.make(2);
    r.tell(track(2));
    r.tell(
      r.job(ask, "ready", [
        { take: 1, state: "failed" },
        { take: 2, state: "ready", track: "t2" },
      ]),
    );
    await r.drain();
    expect(playsOf(r.calls)).toBe(1);
    expect(r.engine.getState().current?.id).toBe("t2");
  });

  it("plays nothing for a make that was cancelled", async () => {
    const r = rig();
    const ask = r.make();
    r.autoplay.cancel(ask);
    expect(r.sent.at(-1)).toEqual({ type: "music_make_cancel", ask });
    r.tell(track(1));
    r.tell(r.job(ask, "ready", [{ take: 1, state: "ready", track: "t1" }]));
    await r.drain();
    expect(r.calls).toEqual([]);
  });

  it("forgets every ask when the connection changes", async () => {
    const r = rig();
    const ask = r.make();
    r.music.attach(undefined);
    r.tell(track(1));
    r.tell(r.job(ask, "ready", [{ take: 1, state: "ready", track: "t1" }]));
    await r.drain();
    expect(r.calls).toEqual([]);
  });
});
