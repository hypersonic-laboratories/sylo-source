// biome-ignore-all lint/style/useNamingConvention: the service's own field names (content_urls, LicenseShortName, Artist).
// biome-ignore-all lint/security/noSecrets: a document id and an encoded fixture, not secrets.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { guardedFetch, type PlatformResponse } from "@sylo/cli/guarded-fetch";
import type { PictureFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { DocumentPictures, type DocumentPicturesHost, PAGES_ROOM } from "./document-pictures.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

const AT = Date.UTC(2026, 9, 26, 9, 0, 0);
const ID = "k3J9x0Qm1uV2aB7cD4eF5g";

// A 16 by 16 baseline JPEG, as another encoder than the server's wrote it.
const THUMBNAIL = Uint8Array.from(
  atob(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDz+x0Lp8ldNYaF0+SulsNC6fJXT2OhdPkrTF5r5i4fzvbU/9k=",
  ),
  (letter) => letter.charCodeAt(0),
);

const encoder = new TextEncoder();
const NAMED = (file: string, width = 330) =>
  `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/${file}/${width}px-${file}?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail`;

const SONG = {
  type: "standard",
  title: "Semi-Charmed Life",
  description: "1997 single by Third Eye Blind",
  thumbnail: { source: NAMED("Semi-Charmed_Life.jpg") },
  content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Semi-Charmed_Life" } },
};
const BAND = {
  ...SONG,
  title: "Stephan Jenkins",
  description: "American singer (born 1965)",
  content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Stephan_Jenkins" } },
};

/** A scripted Wikipedia under the real guard: the summaries given, the thumbnail at any width, the categories and the file's licence. */
function wikipedia(known: Record<string, Record<string, unknown>>) {
  const asked: string[] = [];
  const fetch = guardedFetch({
    fetch: async (url): Promise<PlatformResponse> => {
      asked.push(url);
      const u = new URL(url);
      let status = 404;
      let type = "application/json; charset=utf-8";
      let bytes: Uint8Array = new Uint8Array();
      if (u.hostname === "upload.wikimedia.org") {
        status = 200;
        type = "image/jpeg";
        bytes = THUMBNAIL;
      } else if (u.hostname === "en.wikipedia.org" && u.pathname.startsWith("/api/rest_v1/page/summary/")) {
        const found = known[decodeURIComponent(u.pathname.slice("/api/rest_v1/page/summary/".length)).replaceAll("_", " ")];
        if (found !== undefined) {
          status = 200;
          bytes = encoder.encode(JSON.stringify(found));
        }
      } else if (u.hostname === "en.wikipedia.org" && u.pathname === "/w/api.php") {
        status = 200;
        const title = (u.searchParams.get("titles") ?? "").replaceAll("_", " ");
        const body =
          u.searchParams.get("prop") === "categories"
            ? { query: { pages: [{ pageid: 1, ns: 0, title, categories: [{ ns: 14, title: "Category:1997 singles" }] }] } }
            : {
                query: {
                  pages: [
                    { title, imageinfo: [{ extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" }, Artist: { value: "<b>Ana  Photographer</b>" } } }] },
                  ],
                },
              };
        bytes = encoder.encode(JSON.stringify(body));
      }
      const headers: Record<string, string | undefined> = { "content-type": type };
      return {
        status,
        headers: { get: (name) => headers[name.toLowerCase()] ?? null },
        body: {
          getReader: () => {
            const chunks = [bytes];
            return {
              read: async () => {
                const value = chunks.shift();
                return value === undefined ? { done: true } : { done: false, value };
              },
              cancel: async () => undefined,
            };
          },
          cancel: async () => undefined,
        },
      };
    },
    timeout: (ms) => AbortSignal.timeout(ms),
  });
  return { fetch, asked };
}

/** A page document whose sources are the given lines. */
const pageWith = (...sources: string[]): string =>
  [
    ":::sylo-page",
    "template: story",
    "title: The song",
    "lede: A song.",
    ...sources.map((one) => `source: ${one}`),
    ":::",
    "",
    "## The idea",
    "",
    "Words.",
  ].join("\n");

interface Rig {
  readonly desk: DocumentPictures;
  readonly store: PlainStore;
  readonly frames: PictureFrame[];
  readonly logs: string[];
  readonly docs: Map<string, { text: string; state: string }>;
  readonly net: ReturnType<typeof wikipedia>;
  readonly setting: { forgets: boolean; ready: boolean };
}

async function withRig<T>(
  name: string,
  known: Record<string, Record<string, unknown>>,
  run: (rig: Rig) => Promise<T>,
  extra: Partial<DocumentPicturesHost> = {},
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const frames: PictureFrame[] = [];
    const logs: string[] = [];
    const docs = new Map<string, { text: string; state: string }>();
    const net = wikipedia(known);
    const setting = { forgets: false, ready: true };
    const desk = new DocumentPictures({
      log: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
      document: async (id) => docs.get(id),
      pictures: store.pictures,
      fetch: () => net.fetch,
      ready: () => setting.ready,
      forgets: async () => setting.forgets,
      broadcast: (frame) => frames.push(frame),
      failed: (error) => {
        throw error;
      },
      now: () => AT,
      ...extra,
    });
    return run({ desk, store, frames, logs, docs, net, setting });
  });
}

describe("the picture at the head of a page", () => {
  it("is the lead picture of the Wikipedia article the page cites, kept under the document and told to every device", () =>
    withRig("doc-picture-found", { "Semi-Charmed Life": SONG }, async (rig) => {
      rig.docs.set(ID, {
        text: pageWith("Semi-Charmed Life | https://en.wikipedia.org/wiki/Semi-Charmed_Life", "Genius | https://genius.com/x"),
        state: "ready",
      });
      await rig.desk.written(ID);
      const held = await rig.store.pictures.get(ID);
      expect(held?.credit).toMatchObject({ page: "https://en.wikipedia.org/wiki/Semi-Charmed_Life", licence: "CC BY-SA 4.0" });
      expect(rig.frames).toHaveLength(1);
      expect(rig.frames[0]).toMatchObject({ type: "picture", key: ID });
      // plain GETs to Wikipedia's two hosts, at most five of them
      expect(rig.net.asked.length).toBeLessThanOrEqual(5);
      expect(rig.net.asked.every((url) => /^https:\/\/(?:en\.wikipedia\.org|upload\.wikimedia\.org)\//u.test(url))).toBe(true);
      expect(rig.logs.join("\n")).not.toContain("Semi-Charmed");
    }));

  it("is not asked for without a Wikipedia source, for a page still being written, or for a person's article", () =>
    withRig("doc-picture-none", { "Semi-Charmed Life": SONG, "Stephan Jenkins": BAND }, async (rig) => {
      rig.docs.set(ID, { text: pageWith("Genius | https://genius.com/x"), state: "ready" });
      await rig.desk.written(ID);
      rig.docs.set(ID, { text: pageWith("Semi-Charmed Life | https://en.wikipedia.org/wiki/Semi-Charmed_Life"), state: "writing" });
      await rig.desk.written(ID);
      expect(rig.net.asked).toEqual([]);
      rig.docs.set(ID, { text: pageWith("Stephan Jenkins | https://en.wikipedia.org/wiki/Stephan_Jenkins"), state: "ready" });
      await rig.desk.written(ID);
      expect(await rig.store.pictures.get(ID)).toBeUndefined();
      expect(rig.frames).toEqual([]);
    }));

  it("is never fetched for a person who asked to be remembered for nothing, without keys, or past the room pages keep", () =>
    withRig("doc-picture-off", { "Semi-Charmed Life": SONG }, async (rig) => {
      rig.docs.set(ID, { text: pageWith("Semi-Charmed Life | https://en.wikipedia.org/wiki/Semi-Charmed_Life"), state: "ready" });
      rig.setting.forgets = true;
      await rig.desk.written(ID);
      rig.setting.forgets = false;
      rig.setting.ready = false;
      await rig.desk.written(ID);
      expect(rig.net.asked).toEqual([]);
      expect(PAGES_ROOM).toBeGreaterThan(0);
    }));

  it("is kept once: a page written again asks nothing more, and a deleted document takes its picture with it", () =>
    withRig("doc-picture-once", { "Semi-Charmed Life": SONG }, async (rig) => {
      rig.docs.set(ID, { text: pageWith("Semi-Charmed Life | https://en.wikipedia.org/wiki/Semi-Charmed_Life"), state: "ready" });
      await rig.desk.written(ID);
      const asked = rig.net.asked.length;
      await rig.desk.written(ID);
      expect(rig.net.asked).toHaveLength(asked);
      await rig.desk.gone(ID);
      expect(await rig.store.pictures.get(ID)).toBeUndefined();
      expect(rig.frames.at(-1)).toEqual({ type: "picture", key: ID });
    }));

  it("gets nothing, and says so in a code, when the service has no such article", () =>
    withRig("doc-picture-missing", {}, async (rig) => {
      rig.docs.set(ID, { text: pageWith("Nowhere | https://en.wikipedia.org/wiki/Nowhere"), state: "ready" });
      await rig.desk.written(ID);
      expect(rig.frames).toEqual([]);
      expect(rig.logs.join("\n")).toContain('"outcome":"none"');
    }));
});
