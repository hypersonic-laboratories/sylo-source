// The call voices' samples in workerd, on the bucket wrangler simulates for the tests: the test puts a sample where `pnpm voices:samples`
// does, then asks as the app does, from the web and a phone.
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkEnv } from "./config.ts";
import { answerVoices, SAMPLE_VOICES, sampleKey } from "./voices.ts";

const bucket = (env as LinkEnv).DESKTOP_DOWNLOADS as R2Bucket;
const HOST = "https://link.example.com";
const MP3 = new Uint8Array([0xff, 0xf3, 0xc4, 0xc4, 1, 2, 3, 4, 5, 6, 7, 8]);

async function empty(): Promise<void> {
  const listed = await bucket.list();
  await Promise.all(listed.objects.map((object) => bucket.delete(object.key)));
}

beforeEach(empty);
afterEach(() => vi.restoreAllMocks());

function get(path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Response> {
  return SELF.fetch(`${HOST}${path}`, { method, redirect: "manual", headers });
}

describe("a voice's sample", () => {
  it("is the MP3 at its key, as audio/mpeg, readable from any page, kept an hour with its ETag", async () => {
    await bucket.put(sampleKey("hazel"), MP3);
    const response = await get("/voices/hazel.mp3", { origin: "http://localhost:8081" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("content-length")).toBe(`${MP3.length}`);
    expect(response.headers.get("etag")).toMatch(/^"/);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MP3);
  });

  it("is there for each of the twelve voices, at voices/<voice>.mp3", async () => {
    expect(SAMPLE_VOICES).toHaveLength(12);
    for (const voice of SAMPLE_VOICES) {
      expect(sampleKey(voice)).toBe(`voices/${voice}.mp3`);
      await bucket.put(sampleKey(voice), MP3);
      expect((await get(`/voices/${voice}.mp3`)).status).toBe(200);
    }
  });

  it("answers HEAD as GET without a body, and an unchanged copy with 304", async () => {
    await bucket.put(sampleKey("wren"), MP3);
    const head = await get("/voices/wren.mp3", {}, "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("audio/mpeg");
    expect(head.headers.get("content-length")).toBe(`${MP3.length}`);
    expect(await head.text()).toBe("");
    const etag = head.headers.get("etag") ?? "";
    const again = await get("/voices/wren.mp3", { "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);
  });

  it("is 404 while the bucket has none for that voice yet", async () => {
    const response = await get("/voices/aster.mp3");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("the list of voices", () => {
  it("is all a request can reach: any other name, path or ending is 404, whatever the bucket holds", async () => {
    await bucket.put("voices/own.mp3", MP3);
    await bucket.put("voices/../desktop/current.json", "{}");
    await bucket.put("desktop/current.json", "{}");
    for (const path of [
      "/voices",
      "/voices/",
      "/voices/own.mp3",
      "/voices/Aster.mp3",
      "/voices/aster",
      "/voices/aster.wav",
      "/voices/aster.mp3/",
      "/voices/aster.mp3.json",
      "/voices/sub/aster.mp3",
      "/voices/..%2Fdesktop%2Fcurrent.json",
      "/voices/%61ster.mp3",
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
    }
  });

  it("is checked before the bucket is asked: a name off it never reaches the store", async () => {
    const store = { get: vi.fn(), head: vi.fn() };
    const answered = await answerVoices(new Request(`${HOST}/voices/desktop.mp3`), store);
    expect(answered.response.status).toBe(404);
    expect(store.get).not.toHaveBeenCalled();
    expect(store.head).not.toHaveBeenCalled();
  });
});

describe("a request the samples don't take", () => {
  it("is 405 for a method other than GET and HEAD", async () => {
    const response = await get("/voices/aster.mp3", {}, "PUT");
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });

  it("is 404 without the bucket, and 503 when it fails, logged by its route alone", async () => {
    const request = new Request(`${HOST}/voices/moss.mp3`);
    expect((await answerVoices(request, undefined)).response.status).toBe(404);
    const failing = { get: () => Promise.reject(new Error("down")), head: () => Promise.reject(new Error("down")) };
    const answered = await answerVoices(request, failing);
    expect(answered.response.status).toBe(503);
    expect(answered.failure).toBe("store");
    expect(answered.route).toBe("voice-sample");
  });

  it("logs the route by name, never the path", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await get("/voices/heron.mp3");
    expect(log).toHaveBeenCalledWith(JSON.stringify({ event: "link", route: "voice-sample", status: 404, redirected: false }));
  });
});
