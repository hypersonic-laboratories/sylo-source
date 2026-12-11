import { describe, expect, test } from "vitest";

import type { ClipPlayer, MakePlayer, PlayerEvents } from "../voice/player";
import type { SyloVoiceId } from "./voice";
import { fetchSample, SAMPLE_MAX_BYTES, VoicePreview } from "./voice-preview";

/** A platform player that records what it was told, and lets a test say what the latest one hears. */
function fakeMake() {
  const told: string[] = [];
  let events: PlayerEvents | undefined;
  const make: MakePlayer = (clip, heard) => {
    events = heard;
    told.push(`make ${clip.format} ${clip.bytes.length}`);
    const player: ClipPlayer = {
      play: () => told.push("play"),
      pause: () => told.push("pause"),
      seek: (ms) => told.push(`seek ${ms}`),
      setRate: () => undefined,
      dispose: () => told.push("dispose"),
    };
    return player;
  };
  return { make, told, events: () => events as PlayerEvents };
}

/** Samples that come when the test says, one waiting load per voice. */
function slowLoads() {
  const waiting = new Map<SyloVoiceId, { ok: (bytes: Uint8Array) => void; no: (error: Error) => void }>();
  const asked: SyloVoiceId[] = [];
  const load = (voice: SyloVoiceId) =>
    new Promise<Uint8Array>((ok, no) => {
      asked.push(voice);
      waiting.set(voice, { ok, no });
    });
  const settle = async (voice: SyloVoiceId, bytes: Uint8Array | Error) => {
    const one = waiting.get(voice);
    waiting.delete(voice);
    if (bytes instanceof Error) one?.no(bytes);
    else one?.ok(bytes);
    await Promise.resolve();
    await Promise.resolve();
  };
  return { load, settle, asked };
}

describe("a voice's preview", () => {
  test("loads, plays, and goes quiet when its sample ends; heard again, it plays at once from memory", async () => {
    const fake = fakeMake();
    let paused = 0;
    const preview = new VoicePreview({ load: async () => new Uint8Array(120), make: fake.make, pauseOthers: () => (paused += 1) });
    const playing = preview.play("hazel");
    expect(preview.getView()).toEqual({ voice: "hazel", phase: "loading" });
    expect(preview.isOn("hazel")).toBe(true);
    await playing;
    expect(preview.getView()).toEqual({ voice: "hazel", phase: "playing" });
    expect(fake.told).toEqual(["make mp3 120", "play"]);
    expect(paused).toBe(1);
    fake.events().onEnded();
    expect(preview.getView()).toEqual({ voice: undefined, phase: "idle" });
    expect(fake.told.at(-1)).toBe("dispose");
    await preview.play("hazel");
    expect(preview.getView()).toEqual({ voice: "hazel", phase: "playing" });
  });

  test("stops on a second press of the same voice, while it plays or while it still loads", async () => {
    const fake = fakeMake();
    const loads = slowLoads();
    const preview = new VoicePreview({ load: loads.load, make: fake.make });
    preview.toggle("wren");
    expect(preview.getView().phase).toBe("loading");
    preview.toggle("wren");
    expect(preview.getView()).toEqual({ voice: undefined, phase: "idle" });
    await loads.settle("wren", new Uint8Array(10));
    // the sample came after the stop: kept for next time, never played
    expect(fake.told).toEqual([]);
    preview.toggle("wren");
    await Promise.resolve();
    expect(preview.getView()).toEqual({ voice: "wren", phase: "playing" });
    preview.toggle("wren");
    expect(preview.getView()).toEqual({ voice: undefined, phase: "idle" });
    expect(fake.told).toEqual(["make mp3 10", "play", "dispose"]);
  });

  test("plays one at a time: another voice stops the first, and a slow first sample arriving late is dropped", async () => {
    const fake = fakeMake();
    const loads = slowLoads();
    const preview = new VoicePreview({ load: loads.load, make: fake.make });
    void preview.play("aster");
    void preview.play("moss");
    await loads.settle("moss", new Uint8Array(20));
    expect(preview.getView()).toEqual({ voice: "moss", phase: "playing" });
    await loads.settle("aster", new Uint8Array(30));
    expect(preview.getView()).toEqual({ voice: "moss", phase: "playing" });
    expect(fake.told).toEqual(["make mp3 20", "play"]);
    const mossEvents = fake.events();
    void preview.play("aster");
    await Promise.resolve();
    expect(fake.told).toEqual(["make mp3 20", "play", "dispose", "make mp3 30", "play"]);
    // the first player's end, said after it was replaced, changes nothing
    mossEvents.onEnded();
    expect(preview.getView()).toEqual({ voice: "aster", phase: "playing" });
  });

  test("goes back to quiet when its sample can't be had or played, and the next press tries again", async () => {
    const fake = fakeMake();
    let fails = true;
    const preview = new VoicePreview({
      load: async () => {
        if (fails) throw new Error("offline");
        return new Uint8Array(5);
      },
      make: fake.make,
    });
    await preview.play("cedar");
    expect(preview.getView()).toEqual({ voice: undefined, phase: "idle" });
    expect(fake.told).toEqual([]);
    fails = false;
    await preview.play("cedar");
    expect(preview.getView().phase).toBe("playing");
    fake.events().onError();
    expect(preview.getView()).toEqual({ voice: undefined, phase: "idle" });
    const throwing = new VoicePreview({
      load: async () => new Uint8Array(5),
      make: () => {
        throw new Error("no audio");
      },
    });
    await throwing.play("sage");
    expect(throwing.getView()).toEqual({ voice: undefined, phase: "idle" });
  });

  test("goes quiet when the screen goes, and tells its listeners each change", async () => {
    const fake = fakeMake();
    const preview = new VoicePreview({ load: async () => new Uint8Array(8), make: fake.make });
    let heard = 0;
    const unsubscribe = preview.subscribe(() => (heard += 1));
    await preview.play("finch");
    preview.dispose();
    expect(preview.getView()).toEqual({ voice: undefined, phase: "idle" });
    expect(fake.told).toEqual(["make mp3 8", "play", "dispose"]);
    expect(heard).toBe(3);
    unsubscribe();
    preview.stop();
    expect(heard).toBe(3);
  });
});

describe("a voice's sample", () => {
  const answer = (status: number, bytes: number) => (async () => new Response(status === 200 ? new Uint8Array(bytes) : null, { status })) as typeof fetch;

  test("is fetched from the link host's /voices as <voice>.mp3", async () => {
    let asked = "";
    const fetcher = (async (url: string) => {
      asked = url;
      return new Response(new Uint8Array(64));
    }) as unknown as typeof fetch;
    expect((await fetchSample("https://link.example.com/voices", "heron", fetcher)).length).toBe(64);
    expect(asked).toBe("https://link.example.com/voices/heron.mp3");
  });

  test("is refused when it isn't there, empty, or too big to be one", async () => {
    await expect(fetchSample("https://link.example.com/voices", "alder", answer(404, 0))).rejects.toThrow("sample 404");
    await expect(fetchSample("https://link.example.com/voices", "alder", answer(200, 0))).rejects.toThrow("0 bytes");
    await expect(fetchSample("https://link.example.com/voices", "alder", answer(200, SAMPLE_MAX_BYTES + 1))).rejects.toThrow("bytes");
  });
});
