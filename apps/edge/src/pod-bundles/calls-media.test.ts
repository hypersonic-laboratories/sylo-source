// The metered media and search methods of the app API (spec addendum B), the POST of `net.fetch`, and the notes, facts and reminders an app reaches: that each needs its own grant, is
// booked under the app that asked, is held to the app's own day whatever the loop mode, and answers the app in its fixed words.
import { appManifest } from "@sylo/bundle/manifest";
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import { describe, expect, it, vi } from "vitest";
import { HubAppCaps } from "../hub-apps/caps.ts";
import { AppFilesDesk, type AppFilesStore, type StoredPut, type StoredRead } from "../hub-apps/files.ts";
import { PictureError } from "../model/picture-make.ts";
import { AppCalls, type AppCallsHost, type InstalledApp } from "./calls.ts";
import type { AppMedia } from "./calls-media.ts";
import type { AppMemory } from "./calls-memory.ts";
import { PodGrants } from "./grants.ts";
import { PodStore } from "./store.ts";
import { MapKv, ScramblingSealer } from "./test-rig.ts";

const signal = new AbortController().signal;
const encoder = new TextEncoder();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ALL = ["ai.image", "ai.video", "ai.see", "ai.transcribe", "ai.embed", "web.search", "web.news", "net", "memory.read", "memory.propose", "notify"];

function manifest() {
  return appManifest.parse({
    sylo: 1,
    kind: "app",
    id: "usage",
    version: 1,
    title: "Usage",
    subtitle: "Limits",
    description: "Shows limits.",
    by: "Me",
    can: ["Read"],
    cannot: ["Write"],
    app: { view: "view/index.html", capabilities: ALL.map((api) => ({ api, why: "Needed", ...(api === "net" ? { origins: ["https://example.com"] } : {}) })) },
  });
}

/** A store of files held in memory, as the desk keeps an app's own. */
function filesStore(): AppFilesStore & { readonly kept: Map<string, { name: string; media: string; bytes: Uint8Array }> } {
  const kept = new Map<string, { name: string; media: string; bytes: Uint8Array }>();
  return {
    kept,
    async put(bytes: Uint8Array, name: string, media: string): Promise<StoredPut> {
      const id = `f${String(kept.size).padStart(21, "0")}`;
      kept.set(id, { name, media, bytes });
      return { ok: true, file: { id, name, media, size: bytes.length, at: 1 } };
    },
    async read(id: string, room: number): Promise<StoredRead> {
      const held = kept.get(id);
      if (held === undefined) {
        return { ok: false, why: "not_found" };
      }
      return held.bytes.length > room
        ? { ok: false, why: "too_large" }
        : { ok: true, file: { id, name: held.name, media: held.media, size: held.bytes.length, at: 1 }, bytes: held.bytes };
    },
    async list() {
      return { ok: true as const, files: [] };
    },
    async remove(id: string) {
      return kept.delete(id) ? ("removed" as const) : ("not_found" as const);
    },
    async wipe() {
      return { gone: 0, left: 0 };
    },
    async keep() {
      return 0;
    },
  };
}

function rig() {
  const now = () => 1_800_000_000_000;
  const store = new PodStore({ kv: new MapKv(), sealer: new ScramblingSealer(), failed: () => undefined });
  const grants = new PodGrants({ store, failed: () => undefined });
  const installed: InstalledApp = { version: 1, title: "Usage", manifest: manifest() };
  const limits = new HubAppCaps(now);
  const files = filesStore();
  const chain = new Map<string, Promise<unknown>>();
  const desk = new AppFilesDesk(
    { store: () => files, owners: () => [], now, log: () => undefined, take: () => true, give: () => undefined },
    async (app, task) => {
      const run = (chain.get(app) ?? Promise.resolve()).then(task, task);
      chain.set(
        app,
        run.catch(() => undefined),
      );
      return run;
    },
  );
  const guards: { record: string; category: string }[] = [];
  const booked: number[] = [];
  const spent = { allows: true };
  const guard = (record: string, category: string) => {
    guards.push({ record, category });
    return {
      allows: () => spent.allows,
      record: (usd: number) => {
        booked.push(usd);
      },
    } as never;
  };
  const make = vi.fn(async () => ({ bytes: PNG, costUsd: 0.1 }));
  const clip = vi.fn(async () => ({ bytes: encoder.encode("mp4"), costUsd: 0.4, seconds: 5 }));
  const see = vi.fn(async () => ({ ok: true as const, text: "a cat" }));
  const hear = vi.fn(async (_audio: Uint8Array, _request: { terms?: string; format: string }, _signal?: AbortSignal) => ({
    text: "the silo app",
    seconds: 3,
    costUsd: 0.001,
  }));
  const embed = vi.fn(async (texts: readonly string[]) => ({ vectors: texts.map(() => new Float32Array([0.123456789, 0.5])), tokens: 3, costUsd: 0 }));
  const search = vi.fn(async () => [{ title: "T", url: "https://example.com/a", snippet: "S" }]);
  const news = {
    feeUsd: 0.005,
    search: vi.fn(async () => ({ items: [{ title: "N", snippet: "s", source: "BBC", at: undefined, url: "https://example.com/n" }], calls: 1 })),
  };
  const media: AppMedia = {
    guard,
    picture: () => ({ sourcesMax: 0, make }),
    video: () => ({ make: clip }),
    see: () => see,
    transcriber: () => ({ transcribe: hear }),
    embedder: () => ({ model: "m", embed }),
    search: () => ({ search }),
    news: () => news,
    words: () => [{ word: "Sylo", heard: ["silo"] }],
  };
  const memory = {
    notes: vi.fn(async () => [{ text: "likes tea", at: 5 }]),
    remember: vi.fn(async (): Promise<"done" | "present" | "full" | "refused" | "unavailable"> => "done"),
    remind: vi.fn(async () => ({ ok: true as const, id: "r1", at: 1_800_000_000_000 + 86_400_000 })),
  };
  const fetched = vi.fn<GuardedFetch>(async () => ({
    url: "https://example.com/",
    status: 200,
    contentType: "application/json",
    body: encoder.encode('{"a":1}'),
    truncated: false,
  }));
  const host: AppCallsHost = {
    offered: () => true,
    installed: (app) => (app === "usage" ? installed : undefined),
    grants,
    now,
    random: () => 0.5,
    log: () => undefined,
    kv: undefined,
    files: desk,
    limits,
    ask: async () => ({ ok: true, text: "x" }),
    fetch: fetched,
    media,
    memory: memory as AppMemory,
  };
  const calls = new AppCalls(host);
  let n = 0;
  return {
    calls,
    files,
    guards,
    booked,
    spent,
    make,
    clip,
    see,
    hear,
    embed,
    search,
    news,
    memory,
    fetched,
    grant: (...capabilities: string[]) => grants.set("usage", 1, capabilities, { version: 1, capabilities: ALL }),
    call: (method: string, args?: Record<string, unknown>) => {
      n += 1;
      return calls.receive("v1:usage", { app: "usage", call: `c${n}`, method, ...(args === undefined ? {} : { args }) }, signal);
    },
  };
}

describe("a metered method needs its own grant", () => {
  it("runs nothing for a capability that was not granted, and no other capability opens it", async () => {
    const r = rig();
    r.grant("ai.see");
    for (const [method, args] of [
      ["ai.image", { prompt: "a cat" }],
      ["ai.video", { prompt: "a cat" }],
      ["ai.job", { id: "x" }],
      ["ai.embed", { texts: ["a"] }],
      ["web.search", { q: "a" }],
      ["web.news", { q: "a" }],
      ["memory.search", { q: "a" }],
      ["remind", { text: "a", at: 1_800_000_000_000 + 86_400_000 }],
    ] as const) {
      expect(await r.call(method, args)).toEqual({ ok: false, code: "not_granted" });
    }
    expect(r.make).not.toHaveBeenCalled();
    expect(r.search).not.toHaveBeenCalled();
    expect(r.guards).toEqual([]);
  });
});

describe("ai.image", () => {
  it("draws, keeps the picture as one of the app's files, books it under the app and the images category", async () => {
    const r = rig();
    r.grant("ai.image");
    const reply = await r.call("ai.image", { prompt: "a cat", shape: "wide" });
    expect(reply).toMatchObject({ ok: true, result: { bytes: PNG.length } });
    expect(r.make).toHaveBeenCalledWith({ prompt: "a cat", shape: "wide" }, expect.anything());
    expect(r.guards).toContainEqual({ record: "a-usage", category: "images" });
    expect([...r.files.kept.values()].map((file) => file.media)).toEqual(["image/png"]);
  });

  it("refuses a shape it does not know, and an empty prompt, before the service", async () => {
    const r = rig();
    r.grant("ai.image");
    expect(await r.call("ai.image", { prompt: "a", shape: "huge" })).toEqual({ ok: false, code: "invalid" });
    expect(await r.call("ai.image", { prompt: "  " })).toEqual({ ok: false, code: "invalid" });
    expect(r.make).not.toHaveBeenCalled();
  });

  it("holds the app to its own day", async () => {
    const r = rig();
    r.grant("ai.image");
    for (let i = 0; i < 20; i += 1) {
      expect((await r.call("ai.image", { prompt: "a cat" })).ok).toBe(true);
    }
    expect(await r.call("ai.image", { prompt: "a cat" })).toMatchObject({ ok: false, code: "rate_limited" });
    expect(r.make).toHaveBeenCalledTimes(20);
  });

  it("tells the account's spent day as out_of_sparks and gives the app its call back", async () => {
    const r = rig();
    r.grant("ai.image");
    r.make.mockRejectedValueOnce(new PictureError("day_limit"));
    expect(await r.call("ai.image", { prompt: "a cat" })).toEqual({ ok: false, code: "out_of_sparks" });
    for (let i = 0; i < 20; i += 1) {
      expect((await r.call("ai.image", { prompt: "a cat" })).ok).toBe(true);
    }
  });
});

describe("ai.video and ai.job", () => {
  it("starts a clip at once, then the job answers done with the clip as a file, to the app that started it", async () => {
    const r = rig();
    r.grant("ai.video");
    const started = await r.call("ai.video", { prompt: "waves", shape: "tall" });
    expect(started.ok).toBe(true);
    const id = (started as { result: { job: string } }).result.job;
    await vi.waitFor(async () => expect(await r.call("ai.job", { id })).toMatchObject({ ok: true, result: { state: "done", file: expect.any(String) } }));
    expect([...r.files.kept.values()].map((file) => file.name)).toEqual(["clip.mp4"]);
    expect(r.guards).toContainEqual({ record: "a-usage", category: "video" });
    expect(await r.call("ai.job", { id: "nope" })).toEqual({ ok: false, code: "not_found" });
  });

  it("tells a clip that failed in a fixed word, and holds the app to 3 clips a day", async () => {
    const r = rig();
    r.grant("ai.video");
    r.clip.mockRejectedValueOnce(new PictureError("refused"));
    const first = (await r.call("ai.video", { prompt: "x" })) as { result: { job: string } };
    await vi.waitFor(async () =>
      expect(await r.call("ai.job", { id: first.result.job })).toMatchObject({ result: { state: "failed", error: "content_refused" } }),
    );
    expect((await r.call("ai.video", { prompt: "x" })).ok).toBe(true);
    expect((await r.call("ai.video", { prompt: "x" })).ok).toBe(true);
    expect(await r.call("ai.video", { prompt: "x" })).toMatchObject({ ok: false, code: "rate_limited" });
  });
});

describe("ai.see, ai.transcribe and ai.embed", () => {
  it("looks at one of the app's own pictures, and only a picture", async () => {
    const r = rig();
    r.grant("ai.see", "ai.image");
    const made = (await r.call("ai.image", { prompt: "a cat" })) as { result: { file: string } };
    expect(await r.call("ai.see", { file: made.result.file, prompt: "what is it?" })).toEqual({ ok: true, result: { text: "a cat" } });
    expect(r.see).toHaveBeenCalledWith({ bytes: PNG, mimeType: "image/png" }, "what is it?", expect.anything());
    expect(await r.call("ai.see", { file: "f-missing", prompt: "x" })).toMatchObject({ ok: false });
  });

  it("writes an audio file down with the person's custom words first and put right, and the app's own after", async () => {
    const r = rig();
    r.grant("ai.transcribe");
    await r.files.put(encoder.encode("audio"), "clip.mp3", "application/octet-stream");
    const id = [...r.files.kept.keys()][0] as string;
    const reply = await r.call("ai.transcribe", { file: id, words: ["Hedgehog"] });
    expect(reply).toEqual({ ok: true, result: { text: "the Sylo app", seconds: 3 } });
    const request = r.hear.mock.calls[0]?.[1];
    expect(request?.format).toBe("mp3");
    expect(request?.terms).toBe("Names and terms: Sylo, Hedgehog.");
  });

  it("masks the app's own words as it masks every other word it sends out", async () => {
    const r = rig();
    r.grant("ai.transcribe");
    await r.files.put(encoder.encode("audio"), "clip.mp3", "application/octet-stream");
    const id = [...r.files.kept.keys()][0] as string;
    await r.call("ai.transcribe", { file: id, words: ["4242 4242 4242 4242"] });
    expect(r.hear.mock.calls[0]?.[1]?.terms).not.toContain("4242 4242 4242 4242");
  });

  it("embeds up to 32 texts to rounded vectors, and refuses more", async () => {
    const r = rig();
    r.grant("ai.embed");
    expect(await r.call("ai.embed", { texts: ["a", "b"] })).toEqual({
      ok: true,
      result: {
        vectors: [
          [0.12346, 0.5],
          [0.12346, 0.5],
        ],
      },
    });
    expect(await r.call("ai.embed", { texts: Array.from({ length: 33 }, () => "a") })).toEqual({ ok: false, code: "invalid" });
  });
});

describe("web.search and web.news", () => {
  it("searches with the app's own guard and cuts the answer to what was asked", async () => {
    const r = rig();
    r.grant("web.search");
    expect(await r.call("web.search", { q: "tea", limit: 3 })).toEqual({
      ok: true,
      result: { results: [{ title: "T", url: "https://example.com/a", snippet: "S" }] },
    });
    expect(r.search).toHaveBeenCalledWith({ query: "tea", limit: 3, sites: [] }, expect.anything());
    expect(r.guards).toContainEqual({ record: "a-usage", category: "other" });
    expect(await r.call("web.search", { q: "tea", limit: 99 })).toEqual({ ok: false, code: "invalid" });
  });

  it("books a news request's fee under the app, and refuses when the account's day is spent", async () => {
    const r = rig();
    r.grant("web.news");
    expect((await r.call("web.news", { q: "tea" })).ok).toBe(true);
    expect(r.booked).toEqual([0.005]);
    r.spent.allows = false;
    expect(await r.call("web.news", { q: "tea" })).toEqual({ ok: false, code: "out_of_sparks" });
    expect(r.news.search).toHaveBeenCalledTimes(1);
  });
});

describe("net.fetch", () => {
  it("posts a body and headers to a listed origin and refuses a header that would pass as another", async () => {
    const r = rig();
    r.grant("net");
    expect(
      (
        await r.call("net.fetch", {
          url: "https://example.com/hook",
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Key": "k" },
          body: '{"a":1}',
        })
      ).ok,
    ).toBe(true);
    expect(r.fetched.mock.calls[0]?.[1]).toMatchObject({ post: { body: '{"a":1}', headers: { "content-type": "application/json", "x-key": "k" } } });
    for (const headers of [{ host: "evil.example" }, { cookie: "a=b" }, { "x-a": "line\nbreak" }]) {
      expect(await r.call("net.fetch", { url: "https://example.com/hook", method: "POST", headers, body: "" })).toEqual({ ok: false, code: "invalid" });
    }
    expect(await r.call("net.fetch", { url: "https://example.com/hook", method: "GET", body: "x" })).toEqual({ ok: false, code: "invalid" });
    expect(await r.call("net.fetch", { url: "https://example.com/hook", method: "PUT" })).toEqual({ ok: false, code: "invalid" });
    expect(await r.call("net.fetch", { url: "https://other.example/hook", method: "POST", body: "" })).toEqual({ ok: false, code: "not_allowed" });
    expect(r.fetched).toHaveBeenCalledTimes(1);
  });
});

describe("memory and remind", () => {
  it("reads notes through the person's own search, never more than 20", async () => {
    const r = rig();
    r.grant("memory.read");
    expect(await r.call("memory.search", { q: "tea" })).toEqual({ ok: true, result: { notes: [{ text: "likes tea", at: 5 }] } });
    expect(r.memory.notes).toHaveBeenCalledWith("tea", 20, expect.anything());
  });

  it("files a fact as a note and tells a refusal in a fixed word", async () => {
    const r = rig();
    r.grant("memory.propose");
    expect(await r.call("memory.propose", { fact: "likes tea" })).toEqual({ ok: true, result: { proposed: true } });
    expect(r.memory.remember).toHaveBeenCalledWith("likes tea", "a-usage", expect.anything());
    r.memory.remember.mockResolvedValueOnce("refused");
    expect(await r.call("memory.propose", { fact: "x" })).toEqual({ ok: false, code: "content_refused" });
  });

  it("sets a reminder for a time ahead and refuses one in the past", async () => {
    const r = rig();
    r.grant("notify");
    expect(await r.call("remind", { text: "stretch", at: 1_800_000_000_000 + 86_400_000 })).toEqual({
      ok: true,
      result: { id: "r1", at: 1_800_000_000_000 + 86_400_000 },
    });
    expect(await r.call("remind", { text: "stretch", at: 1_000 })).toEqual({ ok: false, code: "invalid" });
  });
});
