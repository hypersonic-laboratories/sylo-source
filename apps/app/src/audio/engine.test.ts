import { describe, expect, it } from "vitest";

import { artHue } from "./art";
import { type AudioBackend, type BackendStatus, type EnginePresence, type LockScreenMetadata, MusicEngine } from "./engine-core";
import { fakeSource, fakeStore, settle, song } from "./test-kit";
import type { MusicTrack } from "./types";
import { PHONE_LIMITS, PlayWindow } from "./window";

type Call = string;

function rig(count = 4, over: { background?: boolean; noArt?: boolean } = {}) {
  const songs = Array.from({ length: count }, (_, i) => song(i + 1, over.noArt ? { artworkUrl: undefined, sizeBytes: 10 } : {}));
  const covers: number[] = [];
  const pictures: (string | undefined)[] = [];
  const calls: Call[] = [];
  const metadata: LockScreenMetadata[] = [];
  const addresses: string[] = [];
  let status: ((status: BackendStatus) => void) | undefined;
  let remote: ((next: boolean) => void) | undefined;
  let presenceListener: ((event: "hidden" | "away" | "back" | "front", ms: number) => void) | undefined;
  const state = { hidden: over.background ?? false, kept: undefined as (() => boolean) | undefined, plays: [] as string[][], modes: 0 };
  const backend: AudioBackend = {
    applyMode: () => {
      state.modes += 1;
      calls.push("mode");
    },
    activateLockScreen: (meta) => {
      calls.push("activate");
      metadata.push(meta);
    },
    replace: (address) => {
      calls.push("replace");
      addresses.push(address);
    },
    updateLockScreenMetadata: (meta) => {
      calls.push("meta");
      metadata.push(meta);
    },
    cover: (hue) => {
      covers.push(hue);
      return `file:///cache/music/art-v2-${hue}.png`;
    },
    picture: (uri) => {
      pictures.push(uri);
      return uri === undefined ? undefined : `file:///cache/music/${uri.slice(5)}`;
    },
    play: () => calls.push("play"),
    pause: () => calls.push("pause"),
    seek: (ms) => calls.push(`seek:${ms}`),
    unload: () => calls.push("unload"),
    onStatus: (listener) => {
      status = listener;
      return () => {};
    },
    onRemote: (listener) => {
      remote = listener;
      return () => {};
    },
    release: () => calls.push("release"),
  };
  const presence: EnginePresence = {
    keep: (holding) => {
      state.kept = holding;
      return () => {};
    },
    subscribe: (listener) => {
      presenceListener = listener;
      return () => {};
    },
    isHidden: () => state.hidden,
    isAway: () => false,
  };
  const source = fakeSource(songs);
  const store = fakeStore();
  const window = new PlayWindow(source, store, PHONE_LIMITS);
  const engine = new MusicEngine({
    backend,
    window,
    presence,
    sendPlays: async (ids) => {
      state.plays.push([...ids]);
    },
    timers: { setInterval: () => 1, clearInterval: () => {} },
    openToKeepListening: "Open Sylo to keep listening",
    random: () => 0.5,
  });
  const drain = async () => {
    for (let i = 0; i < 40; i += 1) {
      await settle();
    }
  };
  return {
    songs,
    calls,
    metadata,
    covers,
    pictures,
    addresses,
    state,
    engine,
    source,
    store,
    window,
    drain,
    finish: () => status?.({ positionMs: 0, playing: false, waiting: false, didJustFinish: true }),
    /** What the platform says it does now, and whether it is only loading or buffering. */
    platform: (playing: boolean, waiting = false) => status?.({ positionMs: 5000, playing, waiting, didJustFinish: false }),
    tick: (positionMs: number) => status?.({ positionMs, playing: true, waiting: false, didJustFinish: false }),
    remoteNext: () => remote?.(true),
    remotePrevious: () => remote?.(false),
    presenceEvent: (event: "hidden" | "away" | "back" | "front") => presenceListener?.(event, 0),
  };
}

const titles = (r: { metadata: LockScreenMetadata[] }): string[] => r.metadata.map((meta) => meta.title);

describe("the engine", () => {
  it("fetches the first song, then plays it with its own lock-screen words straight after replace", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    expect(r.engine.getState().status).toBe("loading");
    await r.drain();
    expect(r.calls.slice(0, 5)).toEqual(["pause", "replace", "activate", "meta", "play"]);
    expect(r.engine.getState().status).toBe("playing");
    expect(titles(r)).toEqual(["Song 1", "Song 1"]);
    expect(r.metadata[0]).toEqual({ title: "Song 1", artist: "Artist 1", albumTitle: "Album 1", artworkUrl: "https://example.com/art/1.jpg" });
  });

  it("draws one cover for a queue of 5,000 songs with no picture, and only for the song that starts", async () => {
    const r = rig(5000, { noArt: true });
    r.engine.playNow(r.songs);
    await r.drain();
    expect(r.covers).toEqual([artHue("Song 1")]);
    expect(r.metadata[0]?.artworkUrl).toBe(`file:///cache/music/art-v2-${artHue("Song 1")}.png`);
    r.finish();
    expect(r.covers).toEqual([artHue("Song 1"), artHue("Song 2")]);
  });

  it("puts a song's own cover on the lock screen and in the state, also one that arrives after the song started, and asks for the window's songs", async () => {
    const r = rig(3, { noArt: true });
    const held = new Map([["t1", "data:one"]]);
    const asked: (readonly string[])[] = [];
    let arrived = () => {};
    r.engine.showCovers({
      of: (id) => held.get(id),
      want: (ids) => void asked.push(ids),
      subscribe: (listener) => {
        arrived = listener;
        return () => {};
      },
    });
    r.engine.playNow(r.songs);
    expect(asked.at(-1)).toEqual(["t1", "t2", "t3"]);
    await r.drain();
    expect(r.metadata[0]?.artworkUrl).toBe("file:///cache/music/one");
    expect(r.engine.getState().artwork).toBe("data:one");
    // let go of by the store it came from, it stays for as long as its song does
    held.clear();
    expect(r.engine.getState().artwork).toBe("data:one");
    r.finish();
    expect(r.metadata.at(-1)?.artworkUrl).toBe(`file:///cache/music/art-v2-${artHue("Song 2")}.png`);
    expect(r.engine.getState().artwork).toBeUndefined();
    const before = r.metadata.length;
    held.set("t2", "data:two");
    arrived();
    arrived();
    expect(r.metadata.slice(before).map((meta) => [meta.title, meta.artworkUrl])).toEqual([["Song 2", "file:///cache/music/two"]]);
    expect(r.engine.getState().artwork).toBe("data:two");
    r.engine.clear();
    expect(r.pictures.at(-1)).toBeUndefined();
    expect(asked.at(-1)).toEqual([]);
  });

  it("stops a song that is gone at once and goes on with the next from its held copy, its own copy deleted", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.calls.length = 0;
    r.engine.leave((track) => track.id === "t1" || track.id === "t3");
    // in the same call: nothing of the song is left playing, loaded or on the lock screen
    expect(r.calls).toEqual(["replace", "meta", "play"]);
    expect(titles(r).at(-1)).toBe("Song 2");
    expect(r.engine.getState()).toMatchObject({ status: "playing", current: { id: "t2" } });
    expect(r.engine.queued().map((track) => track.id)).toEqual(["t2", "t4"]);
    expect([...r.store.files.values()].sort()).toEqual(["t2", "t4"]);
  });

  it("leaves nothing loaded of a song that is gone while the next is fetched, while it is paused, or when it was the last", async () => {
    const r = rig(3);
    r.engine.playNow([r.songs[0] as MusicTrack]);
    await r.drain();
    r.engine.addToQueue(r.songs.slice(1));
    r.calls.length = 0;
    r.pictures.length = 0;
    r.engine.leave((track) => track.id === "t1");
    expect(r.calls.slice(0, 2)).toEqual(["pause", "unload"]);
    // its cover's file goes in the same call, not once the next song's picture takes its place
    expect(r.pictures).toEqual([undefined]);
    expect(r.engine.getState().status).toBe("loading");
    await r.drain();
    expect(r.calls.slice(-4)).toEqual(["replace", "activate", "meta", "play"]);
    expect(r.engine.getState()).toMatchObject({ status: "playing", current: { id: "t2" } });

    r.engine.pause();
    r.calls.length = 0;
    r.engine.leave((track) => track.id === "t2");
    expect(r.calls).toEqual(["pause", "unload"]);
    expect(r.engine.getState()).toMatchObject({ status: "ended", positionMs: 0, current: { id: "t3" } });
    r.engine.resume();
    await r.drain();
    expect(r.engine.getState()).toMatchObject({ status: "playing", current: { id: "t3" } });

    r.calls.length = 0;
    r.engine.leave(() => true);
    expect(r.calls).toContain("unload");
    expect(r.calls).not.toContain("play");
    expect(r.engine.getState()).toMatchObject({ status: "idle", current: undefined });
    expect(r.engine.queued()).toEqual([]);
    expect(r.store.files.size).toBe(0);
  });

  it("does not start a song that is gone again when a voice message is done, and plays on as it was when another one is", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.calls.length = 0;
    r.engine.leave((track) => track.id === "t4");
    expect(r.calls).toEqual([]);
    expect(r.engine.getState().status).toBe("playing");
    r.engine.voiceBegan();
    r.engine.leave((track) => track.id === "t1");
    r.engine.voiceEnded();
    expect(r.calls).not.toContain("play");
    expect(r.engine.getState()).toMatchObject({ status: "ended", current: { id: "t2" } });
  });

  it("never replaces a real cover with the generated one", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    expect(r.covers).toEqual([]);
  });

  it("moves on when a song ends from the held copy, with replace and the metadata in the same call and no network", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.calls.length = 0;
    r.source.asked.length = 0;
    r.finish();
    // nothing awaited: the whole hand-over has already happened
    expect(r.calls).toEqual(["replace", "meta", "play"]);
    expect(r.engine.getState().current?.id).toBe("t2");
    expect(titles(r).at(-1)).toBe("Song 2");
    expect(r.source.asked).toEqual([]);
  });

  it("does the same for the lock screen's next and previous, and names the song each time", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.calls.length = 0;
    r.remoteNext();
    expect(r.calls).toEqual(["replace", "meta", "play"]);
    r.remoteNext();
    expect(titles(r).at(-1)).toBe("Song 3");
    // song 2 left the window when song 3 began: going back fetches it again
    r.calls.length = 0;
    r.remotePrevious();
    expect(r.engine.getState().status).toBe("loading");
    await r.drain();
    expect(r.calls).toEqual(["pause", "replace", "meta", "play"]);
    expect(titles(r).at(-1)).toBe("Song 2");
  });

  it("updates the lock screen after a tap on another song too", async () => {
    const r = rig();
    r.engine.playNow(r.songs, 0);
    await r.drain();
    r.calls.length = 0;
    r.engine.playNow(r.songs, 2);
    await r.drain();
    const at = r.calls.indexOf("replace");
    expect(r.calls[at + 1]).toBe("meta");
    expect(titles(r).at(-1)).toBe("Song 3");
  });

  it("restarts the song on previous after 3 s", async () => {
    const r = rig();
    r.engine.playNow(r.songs, 1);
    await r.drain();
    r.tick(10_000);
    r.calls.length = 0;
    r.remotePrevious();
    expect(r.calls).toEqual(["seek:0"]);
    expect(r.engine.getState().current?.id).toBe("t2");
  });

  it("repeat one replays the song that ended; the end of the queue stops with repeat off", async () => {
    const r = rig(2);
    r.engine.setRepeat("one");
    r.engine.playNow(r.songs);
    await r.drain();
    r.finish();
    expect(r.engine.getState().current?.id).toBe("t1");
    r.engine.setRepeat("off");
    r.engine.next();
    await r.drain();
    r.finish();
    expect(r.engine.getState().status).toBe("ended");
  });

  it("shuffles the rest and keeps the song that plays", async () => {
    const r = rig(5);
    r.engine.playNow(r.songs);
    await r.drain();
    r.engine.setShuffle(true);
    expect(r.engine.getState().current?.id).toBe("t1");
    expect(
      r.engine
        .queued()
        .map((track) => track.id)
        .sort(),
    ).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  });

  it("pauses when a voice clip plays and takes the audio session back after the last one", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.calls.length = 0;
    r.engine.voiceBegan();
    r.engine.voiceBegan();
    expect(r.calls).toEqual(["pause"]);
    expect(r.engine.getState().status).toBe("paused");
    r.engine.voiceEnded();
    expect(r.calls).toEqual(["pause"]);
    r.engine.voiceEnded();
    expect(r.calls).toEqual(["pause", "mode", "play"]);
    expect(r.engine.getState().status).toBe("playing");
  });

  it("does not start by itself after a voice clip when it was not playing", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.engine.pause();
    r.calls.length = 0;
    r.engine.voiceBegan();
    r.engine.voiceEnded();
    expect(r.calls).toEqual([]);
  });

  it("shows a pause and a play from the lock screen, and the in-app control's next tap does what it says", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.platform(true);
    r.platform(false);
    expect(r.engine.getState().status).toBe("paused");
    r.calls.length = 0;
    r.engine.toggle();
    expect(r.calls).toEqual(["play"]);
    expect(r.engine.getState().status).toBe("playing");
    r.platform(true);
    r.platform(false);
    r.platform(true);
    expect(r.engine.getState().status).toBe("playing");
  });

  it("keeps playing through a song that loads or buffers", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.platform(false, true);
    r.platform(true);
    r.platform(false, true);
    expect(r.engine.getState().status).toBe("playing");
  });

  it("takes no status from before a tap for an answer to it", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.platform(true);
    r.engine.pause();
    // the platform's last word on the song that was playing, still on its way when the person paused
    r.platform(true);
    expect(r.engine.getState().status).toBe("paused");
    r.platform(false);
    r.engine.resume();
    r.platform(false);
    expect(r.engine.getState().status).toBe("playing");
  });

  it("moves on when the platform says stopped before it says finished, and not when the person paused at the end", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.platform(true);
    r.platform(false);
    r.finish();
    expect(r.engine.getState()).toMatchObject({ status: "playing", current: { id: "t2" } });
    r.platform(true);
    r.engine.pause();
    r.finish();
    expect(r.engine.getState()).toMatchObject({ status: "paused", current: { id: "t2" } });
  });

  it("holds the connection through the grace only while the window fills", async () => {
    const r = rig();
    expect(r.state.kept?.()).toBe(false);
    r.engine.playNow(r.songs);
    expect(r.state.kept?.()).toBe(true);
    await r.drain();
    expect(r.state.kept?.()).toBe(false);
  });

  it("stops at the window's end in the background with the notification asking to open Sylo, and resumes in front", async () => {
    const r = rig(3);
    r.engine.playNow(r.songs, 0);
    await r.drain();
    // the window loses song 2 (the person cleared and went to the background before it was held)
    r.window.drop();
    r.state.hidden = true;
    r.calls.length = 0;
    r.finish();
    expect(r.calls).toEqual(["pause", "meta"]);
    expect(titles(r).at(-1)).toBe("Open Sylo to keep listening");
    expect(r.engine.getState().needsApp).toBe(true);
    r.state.hidden = false;
    r.presenceEvent("front");
    await r.drain();
    expect(r.engine.getState().needsApp).toBe(false);
    expect(r.engine.getState().status).toBe("playing");
    expect(titles(r).at(-1)).toBe("Song 2");
  });

  it("sends its counted plays in a frame when the app goes to the background", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    r.tick(31_000);
    r.presenceEvent("hidden");
    await r.drain();
    expect(r.state.plays).toEqual([["t1"]]);
  });

  it("deletes every held copy when the queue is cleared", async () => {
    const r = rig();
    r.engine.playNow(r.songs);
    await r.drain();
    expect(r.store.files.size).toBe(4);
    r.engine.clear();
    expect(r.store.files.size).toBe(0);
    expect(r.engine.getState().status).toBe("idle");
  });

  it("ignores a song that finished loading after another was chosen", async () => {
    const r = rig();
    r.engine.playNow(r.songs, 0);
    r.engine.playNow(r.songs, 2);
    await r.drain();
    expect(r.addresses).toHaveLength(1);
    expect(r.engine.getState().current?.id).toBe("t3");
    expect(titles(r).every((title) => title === "Song 3")).toBe(true);
  });
});

export type { MusicTrack };
