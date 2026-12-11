// The song maker with a scripted `send` at its one boundary: the guard asked before anything leaves, a booking per take at the computed price (also for a lost answer
// and a timeout, never for a 4xx), no redirect followed, the size cap and MP3 sniff, the body per path, the factory's own guard per maker, and the fake.
import { describe, expect, test } from "vitest";
import {
  assertAnonymousMusic,
  fakeMp3,
  fakeMusicSend,
  looksLikeMp3,
  MAX_MUSIC_BYTES,
  MUSIC_MODEL,
  MUSIC_RETENTION,
  MUSIC_SONG_ID_HEADER,
  type MusicFetch,
  musicBody,
  musicCost,
  musicMakerFromEnv,
  musicMakersFromEnv,
  musicRetention,
} from "./music-make.ts";
import type { SpendGuard } from "./spend.ts";

const KEY = "xi-test-key-0000";
const WITH_KEY = { ELEVENLABS_API_KEY: KEY };
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 1, 2, 3]);

interface Seen {
  url: string;
  init: RequestInit;
}

function scripted(answer: () => Promise<Response> | Response): { send: MusicFetch; seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    send: async (url, init) => {
      seen.push({ url, init });
      return answer();
    },
  };
}

const song = (bytes: Uint8Array = MP3, headers: Record<string, string> = { [MUSIC_SONG_ID_HEADER]: "song_abc-1" }) =>
  new Response(bytes, { status: 200, headers });

function guardOf(allows = true): SpendGuard & { booked: [number, number | undefined][] } {
  const booked: [number, number | undefined][] = [];
  return { allows: () => allows, record: (usd, calls) => void booked.push([usd, calls]), booked };
}

const WORDS = { prompt: "a paper boat on a rainy street", seconds: 150 } as const;

// biome-ignore lint/security/noSecrets: a function name, not a secret
describe("musicMakerFromEnv", () => {
  test("is undefined with no key and no fake", () => {
    expect(musicMakerFromEnv({})).toBeUndefined();
    expect(musicMakerFromEnv({ ELEVENLABS_API_KEY: "" })).toBeUndefined();
  });

  test("asks the guard again before it sends, and sends nothing when the day is used up", async () => {
    const { send, seen } = scripted(() => song());
    const maker = musicMakerFromEnv(WITH_KEY, send, undefined, guardOf(false));
    await expect(maker?.make(WORDS)).rejects.toMatchObject({ code: "day_limit" });
    expect(seen).toHaveLength(0);
  });

  test("books a take once at the computed price and meters it, with the key in the header and the one fixed address", async () => {
    const { send, seen } = scripted(() => song());
    const guard = guardOf();
    const spent: number[] = [];
    const made = await musicMakerFromEnv(WITH_KEY, send, { add: (usd) => void spent.push(usd) }, guard)?.make(WORDS);
    expect(made).toMatchObject({ costUsd: 0.38, seconds: 150, songId: "song_abc-1" });
    expect(guard.booked).toEqual([[0.38, 1]]);
    expect(spent).toEqual([0.38]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128");
    expect(new Headers(seen[0]?.init.headers).get("xi-api-key")).toBe(KEY);
    expect(seen[0]?.init.redirect).toBe("manual");
  });

  test("prices a take: 2:30 is $0.38 and 4:00 is $0.60", () => {
    expect(musicCost(150)).toBe(0.38);
    expect(musicCost(240)).toBe(0.6);
    expect(musicCost(30)).toBe(0.08);
  });

  test("books a lost answer and a timeout at the same price, and a take cut off by the person", async () => {
    for (const fail of [() => Promise.reject(new Error("connection reset")), () => Promise.reject(new DOMException("t", "TimeoutError"))]) {
      const guard = guardOf();
      await expect(musicMakerFromEnv(WITH_KEY, scripted(fail).send, undefined, guard)?.make(WORDS)).rejects.toMatchObject({ code: "lost", booked: true });
      expect(guard.booked).toEqual([[0.38, 1]]);
    }
    const stopped = new AbortController();
    const hung: MusicFetch = () => new Promise(() => undefined);
    const guard = guardOf();
    const pending = musicMakerFromEnv(WITH_KEY, hung, undefined, guard)?.make(WORDS, stopped.signal);
    stopped.abort(new Error("cancelled"));
    await expect(pending).rejects.toMatchObject({ code: "lost", booked: true });
    expect(guard.booked).toHaveLength(1);
  });

  test("books nothing for a 4xx, and says busy for 429", async () => {
    for (const [status, code] of [
      [400, "refused"],
      [422, "refused"],
      [429, "busy"],
      [500, "unavailable"],
    ] as const) {
      const guard = guardOf();
      const { send } = scripted(() => new Response("no", { status }));
      await expect(musicMakerFromEnv(WITH_KEY, send, undefined, guard)?.make(WORDS)).rejects.toMatchObject({ code, booked: false });
      expect(guard.booked).toEqual([]);
    }
  });

  test("does not follow a 3xx: it answers unavailable and books nothing", async () => {
    const guard = guardOf();
    const { send, seen } = scripted(() => new Response(null, { status: 302, headers: { location: "https://example.invalid/steal" } }));
    await expect(musicMakerFromEnv(WITH_KEY, send, undefined, guard)?.make(WORDS)).rejects.toMatchObject({ code: "unavailable" });
    expect(seen).toHaveLength(1);
    expect(guard.booked).toEqual([]);
  });

  test("cuts a body past 10 MiB and keeps nothing of a non-MP3, both booked as made", async () => {
    const big = scripted(() => song(new Uint8Array(MAX_MUSIC_BYTES + 1).fill(0x49)));
    const guard = guardOf();
    await expect(musicMakerFromEnv(WITH_KEY, big.send, undefined, guard)?.make(WORDS)).rejects.toMatchObject({ code: "none", booked: true });
    expect(guard.booked).toHaveLength(1);
    const html = scripted(() => song(new TextEncoder().encode("<html>not a song</html>")));
    await expect(musicMakerFromEnv(WITH_KEY, html.send, undefined, guardOf())?.make(WORDS)).rejects.toMatchObject({ code: "none", booked: true });
  });

  test("a missing or malformed id header is no pending delete, not an error", async () => {
    const none = await musicMakerFromEnv(WITH_KEY, scripted(() => song(MP3, {})).send)?.make(WORDS);
    expect(none?.songId).toBeUndefined();
    const bad = await musicMakerFromEnv(WITH_KEY, scripted(() => song(MP3, { [MUSIC_SONG_ID_HEADER]: "../../etc" })).send)?.make(WORDS);
    expect(bad?.songId).toBeUndefined();
  });

  test("a refused request takes nothing: a plan refusal never reaches send", async () => {
    const { send, seen } = scripted(() => song());
    const guard = guardOf();
    await expect(musicMakerFromEnv(WITH_KEY, send, undefined, guard)?.make({ lyrics: "one line", seconds: 150 })).rejects.toMatchObject({
      code: "invalid_flag_value",
    });
    expect(seen).toHaveLength(0);
    expect(guard.booked).toEqual([]);
  });

  test("error messages hold no word of the prompt, the lyrics or the key", async () => {
    const { send } = scripted(() => Promise.reject(new Error(`boom ${KEY} secret words`)));
    const error = await musicMakerFromEnv(WITH_KEY, send)
      ?.make({ prompt: "secret words", seconds: 60 })
      .catch((caught: unknown) => caught);
    expect(String(error)).not.toContain(KEY);
    expect(String(error)).not.toContain("secret words");
    expect(JSON.stringify(error)).not.toContain(KEY);
  });
});

describe("forget", () => {
  test("sends one DELETE to the history item with the key, no body, redirects manual; 200 and 404 are gone, anything else again", async () => {
    for (const [status, outcome] of [
      [200, "gone"],
      [404, "gone"],
      [500, "again"],
      [302, "again"],
    ] as const) {
      const { send, seen } = scripted(() => new Response(null, { status }));
      expect(await musicMakerFromEnv(WITH_KEY, send)?.forget("song_abc-1")).toBe(outcome);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.url).toBe("https://api.elevenlabs.io/v1/history/song_abc-1");
      expect(seen[0]?.init).toMatchObject({ method: "DELETE", redirect: "manual" });
      expect(seen[0]?.init.body).toBeUndefined();
    }
  });

  test("a failure of the connection is again, and an id that is no id is never put in a path", async () => {
    expect(await musicMakerFromEnv(WITH_KEY, () => Promise.reject(new Error("down")))?.forget("song_abc")).toBe("again");
    const { send, seen } = scripted(() => new Response(null, { status: 200 }));
    await musicMakerFromEnv(WITH_KEY, send)?.forget("../v1/user");
    expect(seen).toHaveLength(0);
  });
});

describe("musicBody", () => {
  test("the words path merges the style into the one prompt and sends force_instrumental and music_length_ms", () => {
    expect(musicBody({ prompt: "rain", style: "lofi", instrumental: true, seconds: 60 })).toEqual({
      model_id: MUSIC_MODEL,
      prompt: "rain\n\nStyle: lofi",
      music_length_ms: 60_000,
      force_instrumental: true,
    });
    expect(musicBody({ prompt: "rain", seconds: 60 })).toMatchObject({ prompt: "rain", force_instrumental: false });
  });

  test("the lyrics path sends only the model and the plan", () => {
    const body = musicBody({ lyrics: "la la\nla la\n\nda da\nda da", style: "pop", seconds: 60 });
    expect(Object.keys(body).sort()).toEqual(["composition_plan", "model_id"]);
    assertAnonymousMusic(body);
  });

  test("refuses lyrics with instrumental, both or neither of prompt and lyrics, and a length outside 30 to 240, before anything else", () => {
    const refused = (input: Parameters<typeof musicBody>[0]) => {
      try {
        musicBody(input);
      } catch (error) {
        return (error as { code?: string }).code;
      }
      return "passed";
    };
    expect(refused({ lyrics: "la", instrumental: true, seconds: 60 })).toBe("invalid_flag_value");
    expect(refused({ prompt: "a", lyrics: "b", seconds: 60 })).toBe("invalid_flag_value");
    expect(refused({ seconds: 60 })).toBe("invalid_flag_value");
    expect(refused({ prompt: "a", seconds: 29 })).toBe("invalid_flag_value");
    expect(refused({ prompt: "a", seconds: 241 })).toBe("invalid_flag_value");
    expect(refused({ prompt: "x".repeat(1501), seconds: 60 })).toBe("invalid_flag_value");
    expect(refused({ prompt: "a", style: "y".repeat(201), seconds: 60 })).toBe("invalid_flag_value");
  });

  test("refuses a plan the provider would refuse: a one-line verse sung past 2 minutes", () => {
    expect(() => musicBody({ lyrics: "only line", seconds: 150 })).toThrowError(/at most 2 minutes/u);
  });

  test("assertAnonymousMusic refuses what names the person or asks the provider to keep the song, and a plan beside prompt fields", () => {
    for (const field of ["store_for_inpainting", "seed", "finetune_id", "sign_with_c2pa", "conditioning_ref", "user", "metadata"]) {
      expect(() => assertAnonymousMusic({ model_id: "m", prompt: "p", [field]: 1 }), field).toThrowError(field);
    }
    expect(() => assertAnonymousMusic({ composition_plan: { chunks: [] }, prompt: "p" })).toThrowError("prompt");
    expect(() => assertAnonymousMusic({ composition_plan: { chunks: [] }, music_length_ms: 3000 })).toThrowError("music_length_ms");
    expect(() => assertAnonymousMusic({ composition_plan: { chunks: [] }, force_instrumental: false })).toThrowError("force_instrumental");
  });

  test("a plan that fails checkPlan makes no fetch: a maker refuses it before send", async () => {
    // A hand-built request cannot reach send with a bad plan, since musicBody is the only body builder and checks every one.
    const { send, seen } = scripted(() => song());
    await expect(musicMakerFromEnv(WITH_KEY, send)?.make({ lyrics: lines(11), seconds: 30 })).rejects.toMatchObject({ code: "invalid_flag_value" });
    expect(seen).toHaveLength(0);
  });
});

const lines = (count: number): string => Array.from({ length: count }, (_, i) => `l${i}`).join("\n\n");

describe("retention", () => {
  test("is retained, and enable_logging=false is sent only with MUSIC_ZERO_RETENTION=on", async () => {
    expect(MUSIC_RETENTION).toBe("retained");
    expect(musicRetention(WITH_KEY)).toBe("retained");
    expect(musicRetention({ ...WITH_KEY, MUSIC_ZERO_RETENTION: "on" })).toBe("zero");
    const off = scripted(() => song());
    await musicMakerFromEnv(WITH_KEY, off.send)?.make(WORDS);
    expect(off.seen[0]?.url).not.toContain("enable_logging");
    const on = scripted(() => song());
    await musicMakerFromEnv({ ...WITH_KEY, MUSIC_ZERO_RETENTION: "on" }, on.send)?.make(WORDS);
    expect(on.seen[0]?.url).toContain("enable_logging=false");
    expect(musicMakersFromEnv({ ...WITH_KEY, MUSIC_ZERO_RETENTION: "on" })?.retention).toBe("zero");
  });
});

describe("musicMakersFromEnv", () => {
  test("is undefined with no key and no fake, and undefined for the fake in production", () => {
    expect(musicMakersFromEnv({})).toBeUndefined();
    expect(musicMakersFromEnv({ MUSIC_PROVIDER: "fake", SYLO_ENV: "production" })).toBeUndefined();
    expect(musicMakersFromEnv({ MUSIC_PROVIDER: "fake", SYLO_ENV: "production", ELEVENLABS_API_KEY: KEY })).toBeUndefined();
    expect(musicMakersFromEnv({ MUSIC_PROVIDER: "fake", SYLO_ENV: "staging" })).toBeDefined();
    expect(musicMakersFromEnv({ MUSIC_PROVIDER: "fake", SYLO_ENV: "local" })).toBeDefined();
    expect(musicMakersFromEnv({ MUSIC_PROVIDER: "fake", SYLO_ENV: "dev" })).toBeDefined();
    expect(musicMakersFromEnv({ MUSIC_PROVIDER: "fake" })).toBeUndefined();
    expect(musicMakersFromEnv({ MUSIC_PROVIDER: "fake", SYLO_ENV: "other" })).toBeUndefined();
    expect(musicMakersFromEnv(WITH_KEY)).toBeDefined();
  });

  test("makes each maker with the guard it is given: two makers from one service book to their own guards", async () => {
    const { send } = scripted(() => song());
    const service = musicMakersFromEnv(WITH_KEY, send);
    const one = guardOf();
    const two = guardOf();
    await service?.maker(undefined, one).make(WORDS);
    await service?.maker(undefined, two).make({ ...WORDS, seconds: 240 });
    await service?.maker(undefined, two).make({ ...WORDS, seconds: 240 });
    expect(one.booked).toEqual([[0.38, 1]]);
    expect(two.booked).toEqual([
      [0.6, 1],
      [0.6, 1],
    ]);
  });
});

describe("the fake", () => {
  test("answers an MP3 that sniffs as one, as long as asked within one frame, with an id header", async () => {
    const send = fakeMusicSend(0);
    const response = await send("https://api.elevenlabs.io/v1/music", { method: "POST", body: JSON.stringify({ music_length_ms: 150_000 }) });
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(looksLikeMp3(bytes)).toBe(true);
    const frames = (bytes.length - 10) / 417;
    expect(Math.abs((frames * 1152) / 44_100 - 150)).toBeLessThan(1152 / 44_100);
    expect(response.headers.get(MUSIC_SONG_ID_HEADER)).toMatch(/^[A-Za-z0-9_-]{1,64}$/u);
    expect(bytes.subarray(0, 3)).toEqual(new Uint8Array([0x49, 0x44, 0x33]));
  });

  test("takes the length of a plan from its chunks, answers a delete with 200, and names no person in the file", async () => {
    const send = fakeMusicSend(0);
    const plan = { composition_plan: { chunks: [{ duration_ms: 30_000 }, { duration_ms: 30_000 }] } };
    const bytes = new Uint8Array(await (await send("u", { method: "POST", body: JSON.stringify(plan) })).arrayBuffer());
    expect(Math.abs(((bytes.length - 10) / 417) * 0.026122 - 60)).toBeLessThan(0.1);
    expect(fakeMp3(5).length).toBeGreaterThan(417);
    expect((await send("https://api.elevenlabs.io/v1/history/x", { method: "DELETE" })).status).toBe(200);
  });

  test("a maker built from the fake env books the real price and keeps nothing named in production", async () => {
    const guard = guardOf();
    const made = await musicMakersFromEnv({ MUSIC_PROVIDER: "fake", MUSIC_FAKE_DELAY_MS: "0", SYLO_ENV: "staging" })?.maker(undefined, guard).make(WORDS);
    expect(made?.costUsd).toBe(0.38);
    expect(guard.booked).toEqual([[0.38, 1]]);
    expect(looksLikeMp3(made?.bytes ?? new Uint8Array())).toBe(true);
  });
});
