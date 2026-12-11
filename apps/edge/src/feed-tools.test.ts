// What the reader's page read keeps for the edition's choice of pictures, and what it does not hand the model.
import type { FetchResult } from "@sylo/cli/guarded-fetch";
import { describe, expect, it } from "vitest";
import { newReadLog, readerTools, type ToolsHost } from "./feed-tools.ts";

const SIGNAL = new AbortController().signal;
const FOUND = "https://example.com/story";
const OG = '<meta property="og:image" content="/img/lead.jpg">';

function html(head: string, extra: Partial<FetchResult> = {}): FetchResult {
  return {
    url: FOUND,
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: new TextEncoder().encode(`<html><head><title>The story</title>${head}</head><body><p>Something happened today, in some detail.</p></body></html>`),
    truncated: false,
    ...extra,
  };
}

function host(answer: (url: string) => FetchResult | Error): ToolsHost {
  return {
    search: { search: async () => [{ url: FOUND, title: "The story", snippet: "" }] },
    fetch: async (url) => {
      const result = answer(url);
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },
    query: { personNames: [], cities: [], briefAsksLocal: false },
    planned: ["the story"],
    refused: () => undefined,
    settle: () => undefined,
    maySearch: () => true,
  };
}

async function readStory(answer: (url: string) => FetchResult | Error): Promise<{ log: ReturnType<typeof newReadLog>; result: string | Error }> {
  const log = newReadLog();
  const tools = readerTools(host(answer), log);
  await tools.search("the story", SIGNAL);
  const result = await tools.read(FOUND, SIGNAL).catch((error: unknown) => error as Error);
  return { log, result };
}

describe("a page read, for pictures", () => {
  it("keeps the candidates from the raw markup on the run's log, judged against the address that answered, and none in what the model gets", async () => {
    const { log, result } = await readStory(() => html(OG, { url: "https://www.example.com/news/story" }));
    expect(log.images.get(FOUND)).toEqual({
      pageUrl: "https://www.example.com/news/story",
      candidates: [{ kind: "og", url: "https://www.example.com/img/lead.jpg" }],
    });
    expect(typeof result === "string" ? result : "").toContain("Page 1");
    expect(String(result)).not.toMatch(/og:image|lead\.jpg|\/img\//u);
  });

  it("keeps none from a page that offers none, that isn't HTML, that failed, or whose bytes can't be read as markup", async () => {
    expect((await readStory(() => html(""))).log.images.size).toBe(0);
    expect((await readStory(() => html(OG, { contentType: "text/plain" }))).log.images.size).toBe(0);
    expect((await readStory(() => html(OG, { status: 404 }))).log.images.size).toBe(0);
    expect((await readStory(() => new Error("down"))).log.images.size).toBe(0);
    expect((await readStory(() => html(OG, { contentType: undefined }))).log.images.size).toBe(0);
  });

  it("keeps the first read's candidates when the same page is read again", async () => {
    const log = newReadLog();
    let reads = 0;
    const tools = readerTools(
      host(() => html(`<meta property="og:image" content="/img/${reads++ === 0 ? "first" : "second"}.jpg">`)),
      log,
    );
    await tools.search("the story", SIGNAL);
    await tools.read(FOUND, SIGNAL);
    await tools.read(FOUND, SIGNAL);
    expect(log.images.get(FOUND)?.candidates.map((each) => each.url)).toEqual(["https://example.com/img/first.jpg"]);
  });
});
