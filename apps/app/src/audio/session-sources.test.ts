// The session takes an item from any source and keeps one queue: a play from chat replaces what plays and leaves the earlier queue behind it; an attachment is
// checked by size alone; an interruption pauses it and the last release resumes it only if it was playing, on the web as on a phone.
import { describe, expect, it, vi } from "vitest";

import { dockOwnedElsewhere, dockShown, timeLine } from "./dock-model";
import { MusicEngine } from "./engine-core";
import { fakeBackend, fakeSource, fakeStore, quietPresence, settle, song } from "./test-kit";
import type { MusicTrack } from "./types";
import { PHONE_LIMITS, PlayWindow } from "./window";

const drain = async () => {
  for (let i = 0; i < 40; i += 1) {
    await settle();
  }
};

function make(songs: ReturnType<typeof song>[]) {
  const backend = fakeBackend();
  const engine = new MusicEngine({
    backend,
    window: new PlayWindow(fakeSource(songs), fakeStore(), PHONE_LIMITS),
    presence: quietPresence,
    sendPlays: async () => {},
    timers: { setInterval: () => 1, clearInterval: () => {} },
    openToKeepListening: "Open Sylo to keep listening",
    random: () => 0.5,
  });
  return { backend, engine };
}

const chatItem = (n: number): ReturnType<typeof song> =>
  song(n, { source: { kind: "attachment", id: `att${n}` }, origin: { app: "chat", href: "/chat" }, sha256: "", title: `Clip ${n}` });

describe("the session's sources", () => {
  it("plays a chat item over Music's queue and keeps that queue behind it", async () => {
    const music = [song(1), song(2), song(3)];
    const clip = chatItem(9);
    const { engine } = make([...music, clip]);
    engine.playNow(music, 0);
    await drain();
    engine.playItem(clip);
    await drain();
    expect(engine.getState().current?.id).toBe(clip.id);
    expect(engine.getState().current?.origin?.app).toBe("chat");
    engine.next();
    await drain();
    expect(engine.getState().current?.id).toBe("t1");
    expect(engine.queued().map((t) => t.id)).toEqual(["t9", "t1", "t2", "t3"]);
  });

  it("takes an attachment on its size alone and refuses one that is not the size it says", async () => {
    const ok = chatItem(4);
    const { engine } = make([ok]);
    engine.playItem(ok);
    await drain();
    expect(engine.getState().status).toBe("playing");
    const liar = { ...chatItem(5), sizeBytes: 999 } satisfies MusicTrack;
    const other = make([chatItem(5)]);
    other.engine.playItem(liar);
    await drain();
    expect(other.engine.getState().status).toBe("paused");
  });

  it("pauses for an interruption and resumes after the last release only if it was playing", async () => {
    const { engine, backend } = make([song(1)]);
    engine.playNow([song(1)]);
    await drain();
    const first = engine.interrupt("voice-clip");
    const second = engine.interrupt("call");
    expect(engine.getState().status).toBe("paused");
    first();
    first();
    expect(engine.getState().status).toBe("paused");
    second();
    expect(engine.getState().status).toBe("playing");
    expect(backend.calls.filter((c) => c === "play").length).toBe(2);
    engine.pause();
    const quiet = engine.interrupt("video");
    quiet();
    expect(engine.getState().status).toBe("paused");
  });

  it("counts plays only for Music's items", async () => {
    const sent: string[][] = [];
    const backend = fakeBackend();
    const clip = chatItem(7);
    const engine = new MusicEngine({
      backend,
      window: new PlayWindow(fakeSource([clip]), fakeStore(), PHONE_LIMITS),
      presence: quietPresence,
      sendPlays: async (ids) => {
        sent.push([...ids]);
      },
      timers: { setInterval: () => 1, clearInterval: () => {} },
      openToKeepListening: "",
    });
    engine.playItem(clip);
    await drain();
    backend.status({ positionMs: 170_000, playing: true, waiting: false, didJustFinish: false });
    engine.dispose();
    await drain();
    expect(sent.flat()).toEqual([]);
  });
});

describe("the web backend hears a voice message", () => {
  it("pauses the session when a clip begins on the web and resumes it when the clip is let go", async () => {
    vi.resetModules();
    const calls: string[] = [];
    const player = {
      play: () => calls.push("play"),
      pause: () => calls.push("pause"),
      seekTo: () => {},
      replace: () => {},
      addListener: () => ({ remove: () => {} }),
      remove: () => {},
    };
    vi.doMock("expo-audio", () => ({ createAudioPlayer: () => player, setAudioModeAsync: async () => {} }));
    vi.doMock("@/core/app-presence-platform", () => ({ appPresence: quietPresence }));
    const web = await import("./engine.web");
    const { voiceAudio } = await import("@/features/voice/voice-audio");
    const clip = song(1);
    const engine = web.createMusicEngine({ source: fakeSource([clip]), sendPlays: async () => {}, openToKeepListening: "" });
    engine.playNow([clip]);
    await drain();
    expect(engine.getState().status).toBe("playing");
    voiceAudio.began();
    expect(engine.getState().status).toBe("paused");
    voiceAudio.ended();
    expect(engine.getState().status).toBe("playing");
    engine.dispose();
    vi.doUnmock("expo-audio");
    vi.doUnmock("@/core/app-presence-platform");
  });
});

describe("chat audio to the global player, and across tabs", () => {
  it("plays a chat card's item, shows the dock for it, and keeps playing while the route changes", async () => {
    vi.resetModules();
    const clip = chatItem(3);
    const { backend, engine } = make([clip]);
    vi.doMock("./engine", () => ({ createMusicEngine: () => engine }));
    // vitest has no `require` that the transform reaches: the web twin of the loader is the same door through import()
    vi.doMock("./load-session", () => ({ loadSession: () => import("./session") }));
    vi.doMock("@/session/session", () => ({ useSession: { subscribe: () => () => {} } }));
    vi.doMock("@/features/chat/live-chat", () => ({ liveChat: () => undefined }));
    vi.doMock("@/core/files/files", () => ({ fileBytes: async () => ({ kind: "gone", code: "gone" }), fileLibrary: async () => [] }));
    vi.doMock("@/features/chat/attachments/desk", () => ({ useDesk: { getState: () => ({ held: {} }) } }));
    vi.doMock("@/features/chat/attachments/preview/read-source", () => ({ readBytes: async () => new Uint8Array() }));
    const { toggleAudio } = await import("./play-audio");
    const { useAudioNow } = await import("./now-playing");
    expect(dockShown(useAudioNow.getState().state)).toBe(false);
    await toggleAudio(clip);
    await drain();
    const state = useAudioNow.getState().state;
    expect(dockShown(state)).toBe(true);
    expect(state?.current?.id).toBe(clip.id);
    expect(state?.status).toBe("playing");
    // the card's own press again pauses the same item, never a second play
    backend.status({ positionMs: 48_000, playing: true, waiting: false, didJustFinish: false });
    expect(timeLine(useAudioNow.getState().state?.positionMs ?? 0, clip.durationMs, 390)).toBe("0:48 / 3:00");
    // the person goes from Chat to Drive to Settings: no route owns or stops the session, and the global dock is drawn on each but Chat (the composer carries it there)
    for (const route of ["/mepedia", "/library", "/settings", "/music"]) {
      expect(dockOwnedElsewhere(route)).toBe(false);
    }
    expect(dockOwnedElsewhere("/chat")).toBe(true);
    backend.status({ positionMs: 52_000, playing: true, waiting: false, didJustFinish: false });
    expect(useAudioNow.getState().state?.status).toBe("playing");
    expect(useAudioNow.getState().state?.positionMs).toBe(52_000);
    await toggleAudio(clip);
    expect(useAudioNow.getState().state?.status).toBe("paused");
    vi.doUnmock("./engine");
  });
});
