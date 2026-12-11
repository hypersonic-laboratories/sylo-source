// How the pool reads a page, as the Durable Object wires it (`poolPageFetch`): the security notes of the pull request say https at every hop, 160 KB at most, a
// stop at the end of the head and one fixed `accept`, and every one of them is set only in that wiring, so each is held to here.
import { FetchError, type PlatformRequest, type PlatformResponse } from "@sylo/cli/guarded-fetch";
import { describe, expect, it } from "vitest";
import { PAGE_ACCEPT, poolPageFetch } from "./news-pool.ts";
import { HEAD_BYTES_MAX } from "./news-pool-pictures.ts";

const RUN = new AbortController().signal;
const encoder = new TextEncoder();

/** A response of the given chunks, with a note of whether the reader was cancelled. */
function respond(
  chunks: readonly string[],
  init: { status?: number; location?: string } = {},
): { response: PlatformResponse; cancelled: () => boolean; read: () => number } {
  let next = 0;
  let cancelled = false;
  let read = 0;
  const reader = {
    read: async () => {
      const chunk = chunks[next++];
      if (chunk === undefined) {
        return { done: true as const };
      }
      read += chunk.length;
      return { done: false as const, value: encoder.encode(chunk) };
    },
    cancel: async () => {
      cancelled = true;
    },
  };
  const headers: Record<string, string | undefined> = { "content-type": "text/html", location: init.location };
  return {
    response: {
      status: init.status ?? 200,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      body: { getReader: () => reader, cancel: async () => undefined },
    },
    cancelled: () => cancelled,
    read: () => read,
  };
}

function wired(answer: (url: string, init: PlatformRequest) => PlatformResponse): {
  pages: ReturnType<typeof poolPageFetch>;
  requests: { url: string; init: PlatformRequest }[];
} {
  const requests: { url: string; init: PlatformRequest }[] = [];
  const pages = poolPageFetch({
    fetch: async (url, init) => {
      requests.push({ url, init });
      return answer(url, init);
    },
    timeout: (ms) => AbortSignal.timeout(ms),
  });
  return { pages, requests };
}

describe("the pool's page read as it is wired", () => {
  it("sends only the constant user agent and the one accept, no cookie and no referer", async () => {
    const { pages, requests } = wired(() => respond(["<html></html>"]).response);
    await pages("https://www.example.com/a", RUN);
    expect(requests).toHaveLength(1);
    const headers = requests[0]?.init.headers ?? {};
    expect(Object.keys(headers).sort()).toEqual(["accept", "user-agent"]);
    expect(headers.accept).toBe(PAGE_ACCEPT);
    expect(PAGE_ACCEPT).toBe("text/html,application/xhtml+xml;q=0.9");
  });

  it("refuses a redirect from https to http, and one to a private address", async () => {
    for (const location of ["http://www.example.com/plain", "https://127.0.0.1/a", "https://10.0.0.5/a", "https://printer.local/a"]) {
      const { pages, requests } = wired(() => respond([], { status: 302, location }).response);
      await expect(pages("https://www.example.com/a", RUN), location).rejects.toBeInstanceOf(FetchError);
      expect(requests, location).toHaveLength(1);
    }
    // an https hop is followed, to at most three redirects
    let hops = 0;
    const { pages } = wired((url) => (hops++ < 3 ? respond([], { status: 301, location: `${url}x` }).response : respond(["<html></html>"]).response));
    expect((await pages("https://www.example.com/a", RUN)).status).toBe(200);
    hops = -1;
    await expect(pages("https://www.example.com/a", RUN)).rejects.toBeInstanceOf(FetchError);
  });

  it("reads no more than the head cap of a page, and stops the download there", async () => {
    const chunk = "a".repeat(50_000);
    const body = respond(Array.from({ length: 20 }, () => chunk));
    const { pages } = wired(() => body.response);
    const page = await pages("https://www.example.com/a", RUN);
    expect(HEAD_BYTES_MAX).toBe(160_000);
    expect(page.body.byteLength).toBe(160_000);
    expect(body.cancelled()).toBe(true);
    expect(body.read()).toBeLessThan(1_000_000);
  });

  it("stops reading at the end of the head, whichever its case, even when a chunk ends inside it", async () => {
    const body = respond(["<html><head><title>x</title></he", "AD><body>", "never read"]);
    const { pages } = wired(() => body.response);
    const page = await pages("https://www.example.com/a", RUN);
    expect(new TextDecoder().decode(page.body)).toBe("<html><head><title>x</title></heAD><body>");
    expect(body.cancelled()).toBe(true);
    expect(body.read()).toBeLessThan("<html><head><title>x</title></he".length + "AD><body>".length + 1);
  });
});
