import { describe, expect, it } from "vitest";
import { CacheHealth, CacheWatch, HEALTH_ENDPOINTS_KEPT, JUDGE_WITHIN_MS, POOR_FOR_MS, shapeOf } from "./cache-trace.ts";
import { ModelConfig } from "./config.ts";
import type { Message } from "./contract.ts";
import { buildChatRequest } from "./request.ts";

const config = new ModelConfig({ model: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });

function system(text: string, toolNames: readonly string[] = ["sylo"]): Message {
  return {
    role: "system",
    content: text,
    timestamp: 0,
    toolsAdded: toolNames.map((name) => ({ name, description: `The ${name} tool`, parameters: { type: "object", properties: {} } })),
  };
}

const user = (text: string): Message => ({ role: "user", content: text, timestamp: 0 });
const request = (...messages: Message[]) => buildChatRequest(config, { messages }, {});
const read = (prompt: number, cached: number) => ({ prompt, cached });
const watches = new Map<string, CacheWatch>();
function noteCall(series: string, body: ReturnType<typeof request>, usage: { prompt: number; cached: number }, upstream: string, at = 0) {
  const watch = watches.get(series) ?? new CacheWatch();
  watches.set(series, watch);
  return watch.note(body, usage, upstream, at);
}

describe("which part of a request changed since the series' last call", () => {
  it("names a series' first call, and then a request that only grew as none changed", () => {
    const prompt = system("Core.\n\nCommands.\n\nHome.");
    expect(noteCall("s", request(prompt, user("one")), read(1000, 0), "wafer")).toEqual({ hit: 0, changed: "first" });
    const next = noteCall("s", request(prompt, user("one"), user("two")), read(1100, 1000), "wafer");
    expect(next).toMatchObject({ hit: 91, changed: "none", sameEndpoint: true });
    // What was new in the request is the rest.
    expect(next.stable).toBeGreaterThan(70);
    expect(next.stable).toBeLessThan(100);
  });

  it("places a change inside the system prompt by its paragraph, and says how much came before it", () => {
    noteCall("s", request(system("Core.\n\nCommands.\n\nToday is Tue, 03 Nov, 17:41."), user("one")), read(1000, 0), "wafer");
    const moved = noteCall("s", request(system("Core.\n\nCommands.\n\nToday is Tue, 03 Nov, 17:42."), user("one"), user("two")), read(1100, 0), "wafer");
    expect(moved.changed).toBe("system:2");
    expect(moved.hit).toBe(0);
    // By part: the changed paragraph itself is not counted, so this is a floor on what a cache could have read.
    expect(moved.stable).toBeGreaterThan(50);
    expect(moved.stable).toBeLessThan(100);
  });

  it("places a change in the tools before any message, and in a message by its place and role", () => {
    const prompt = "Core.";
    noteCall("t", request(system(prompt), user("one")), read(500, 0), "wafer");
    expect(noteCall("t", request(system(prompt, ["sylo", "extra"]), user("one")), read(500, 0), "wafer").changed).toBe("tools");
    noteCall("m", request(system(prompt), user("one"), user("two")), read(500, 0), "wafer");
    expect(noteCall("m", request(system(prompt), user("one"), user("changed")), read(500, 250), "wafer").changed).toBe("message:2:user");
  });

  it("names a rebuild the caller declared as that, only for a change in the messages, and never for a change before them", () => {
    const watch = new CacheWatch();
    const note = (body: ReturnType<typeof request>, rebase?: "summary" | "cut" | "history") => watch.note(body, read(500, 250), "wafer", 0, undefined, rebase);
    note(request(system("Core."), user("one"), user("two")));
    // A change in the messages that the caller declared is that rebase; the same change undeclared is churn.
    expect(note(request(system("Core."), user("one"), user("rewritten")), "summary").changed).toBe("rebase:summary");
    expect(note(request(system("Core."), user("one"), user("rewritten again"))).changed).toBe("message:2:user");
    expect(note(request(system("Core."), user("one"), user("once more")), "history").changed).toBe("rebase:history");
    // A request that only grew is none, declared or not.
    expect(note(request(system("Core."), user("one"), user("once more"), user("three")), "cut").changed).toBe("none");
    // The tools and the system prompt are never rebuilt by a rebase: a declared one launders neither.
    expect(note(request(system("Core.", ["sylo", "extra"]), user("one"), user("once more"), user("three")), "summary").changed).toBe("tools");
    expect(note(request(system("Other."), user("one"), user("once more"), user("three")), "summary").changed).toBe("tools");
    expect(note(request(system("Third."), user("one"), user("once more"), user("three"))).changed).toBe("system:0");
    expect(note(request(system("Fourth."), user("one"), user("once more"), user("three")), "history").changed).toBe("system:0");
  });

  it("tells a change of endpoint from a change of request, and keeps series apart", () => {
    noteCall("a", request(system("Core."), user("one")), read(500, 0), "wafer");
    noteCall("b", request(system("Other."), user("one")), read(500, 0), "wafer");
    const moved = noteCall("a", request(system("Core."), user("one"), user("two")), read(600, 0), "together");
    expect(moved).toMatchObject({ changed: "none", sameEndpoint: false, hit: 0 });
    expect(moved.stable).toBeGreaterThan(70);
  });

  it("is content-free: the report holds only counts and kinds", () => {
    noteCall("c", request(system("Secret words."), user("a private thing")), read(100, 0), "wafer");
    const report = noteCall("c", request(system("Secret words."), user("a private thing"), user("more")), read(120, 100), "wafer");
    expect(JSON.stringify(report)).not.toMatch(/Secret|private/u);
  });

  it("leaves out an endpoint whose cache does not hold a stable prompt, and keeps one that only missed once", () => {
    const watch = new CacheWatch();
    const prompt = system("Core.\n\nCommands.\n\nHome files and the person's settings, long enough to be most of the request.");
    // Calls five seconds apart: the cache is warm for each.
    const call = (words: readonly string[], cached: number, at: number) =>
      watch.note(request(prompt, ...words.map(user)), { prompt: 1000, cached }, "Particle AI", at, "particle-ai");
    call(["a"], 0, 0);
    call(["a", "b"], 900, 5000);
    call(["a", "b", "c"], 0, 10_000);
    expect(watch.poorEndpoints(10_000)).toEqual([]);
    call(["a", "b", "c", "d"], 0, 15_000);
    expect(watch.poorEndpoints(15_000)).toEqual(["particle-ai"]);
    // A call after a change of endpoint, or of a request that moved early, says nothing of the endpoint's cache.
    const other = new CacheWatch();
    other.note(request(system("One."), user("a")), { prompt: 1000, cached: 0 }, "Together", 0, "together");
    other.note(request(system("Two, a different prompt altogether."), user("a")), { prompt: 1000, cached: 0 }, "Together", 5000, "together");
    other.note(request(system("Three, different again, entirely."), user("a")), { prompt: 1000, cached: 0 }, "Together", 10_000, "together");
    expect(other.poorEndpoints(10_000)).toEqual([]);
  });

  it("does not take a cache that expired in a pause for a broken endpoint", () => {
    const watch = new CacheWatch();
    const prompt = system("Core.\n\nCommands.\n\nHome files and the person's settings, long enough to be most of the request.");
    const call = (words: readonly string[], at: number) =>
      watch.note(request(prompt, ...words.map(user)), { prompt: 1000, cached: 0 }, "Particle AI", at, "particle-ai");
    // A person's pace: every call comes after a pause longer than a provider keeps its cache, and reads none of a prompt that did not change.
    const gap = JUDGE_WITHIN_MS + 30_000;
    const reports = [
      call(["a"], 0),
      call(["a", "b"], gap),
      call(["a", "b", "c"], 2 * gap),
      call(["a", "b", "c", "d"], 3 * gap),
      call(["a", "b", "c", "d", "e"], 4 * gap),
    ];
    expect(reports.at(-1)).toMatchObject({ hit: 0, changed: "none", sameEndpoint: true, gapSeconds: Math.round(gap / 1000) });
    expect(watch.poorEndpoints(4 * gap)).toEqual([]);
  });

  it("lets a poor mark go after a while, and a strike with it", () => {
    const watch = new CacheWatch();
    const prompt = system("Core.\n\nCommands.\n\nHome files and the person's settings, long enough to be most of the request.");
    const call = (count: number, at: number) =>
      watch.note(
        request(prompt, ...Array.from({ length: count }, (_, place) => user(`m${place}`))),
        { prompt: 1000, cached: 0 },
        "Particle AI",
        at,
        "particle-ai",
      );
    call(1, 0);
    call(2, 5000);
    call(3, 10_000);
    expect(watch.poorEndpoints(10_000)).toEqual(["particle-ai"]);
    expect(watch.poorEndpoints(10_000 + POOR_FOR_MS - 1)).toEqual(["particle-ai"]);
    expect(watch.poorEndpoints(10_000 + POOR_FOR_MS)).toEqual([]);
    // One miss long after the earlier ones is one strike, not the second.
    const later = 10_000 + 2 * POOR_FOR_MS;
    call(4, later);
    expect(watch.poorEndpoints(later)).toEqual([]);
  });

  it("does not add a miss to one from long ago: a strike is dropped once it is older than a poor mark lasts", () => {
    const watch = new CacheWatch();
    const prompt = system("Core.\n\nCommands.\n\nHome files and the person's settings, long enough to be most of the request.");
    const call = (count: number, at: number) =>
      watch.note(
        request(prompt, ...Array.from({ length: count }, (_, place) => user(`m${place}`))),
        { prompt: 1000, cached: 0 },
        "Particle AI",
        at,
        "particle-ai",
      );
    call(1, 0);
    // The first strike: a call five seconds after the one before it read nothing of a prompt that did not change.
    call(2, 5000);
    expect(watch.poorEndpoints(5000)).toEqual([]);
    // Half an hour and more later, the first call after the pause is not judged, and the next one, five seconds on, is a second miss: but not of the same spell.
    const later = 5000 + POOR_FOR_MS + 60_000;
    call(3, later);
    call(4, later + 5000);
    expect(watch.poorEndpoints(later + 5000)).toEqual([]);
    // A third miss within the spell of the second is the second strike of that spell.
    call(5, later + 10_000);
    expect(watch.poorEndpoints(later + 10_000)).toEqual(["particle-ai"]);
  });

  it("keeps a kind, a length and a hash of each part, never the request or a picture in it", () => {
    const picture = `data:image/png;base64,${"A".repeat(2_000_000)}`;
    const body = buildChatRequest(
      config,
      {
        messages: [
          system("Core.\n\nSecret words."),
          {
            role: "user",
            content: [
              { type: "text", text: "Look." },
              { type: "image", data: picture.slice(picture.indexOf(",") + 1), mimeType: "image/png" },
            ],
            timestamp: 0,
          },
        ],
      },
      {},
    );
    const shape = shapeOf(body);
    expect(JSON.stringify(shape).length).toBeLessThan(2000);
    expect(JSON.stringify(shape)).not.toMatch(/Secret|AAAA/u);
    expect(shape.parts.every((part) => Object.keys(part).sort().join() === "hash,kind,length")).toBe(true);
    // A different picture of the same size is a different part.
    const other = shapeOf(
      buildChatRequest(
        config,
        {
          messages: [
            system("Core.\n\nSecret words."),
            {
              role: "user",
              content: [
                { type: "text", text: "Look." },
                { type: "image", data: `${"B".repeat(1_000_000)}${"A".repeat(1_000_000)}`.slice(0, picture.length - 22), mimeType: "image/png" },
              ],
              timestamp: 0,
            },
          ],
        },
        {},
      ),
    );
    expect(other.parts.at(-1)?.hash).not.toBe(shape.parts.at(-1)?.hash);
  });
});

describe("a watch that outlives its object's restarts", () => {
  it("knows the last request after a restart, and keeps nothing but kinds, lengths and hashes", () => {
    let kept: unknown;
    const store = {
      read: () => (kept === undefined ? undefined : JSON.parse(JSON.stringify(kept))),
      write: (value: unknown) => {
        kept = value;
      },
    };
    const first = new CacheWatch(store);
    const prompt = system("Core.\n\nCommands.\n\nSecret words.");
    first.note(request(prompt, user("a private thing")), read(1000, 0), "wafer", 0, "wafer");
    expect(JSON.stringify(kept)).not.toMatch(/Secret|private/u);
    // The object restarted: a new watch over the same store compares with the request before it.
    const second = new CacheWatch(store);
    const report = second.note(request(prompt, user("a private thing"), user("more")), read(1100, 1000), "wafer", 20_000, "wafer");
    expect(report).toMatchObject({ hit: 91, changed: "none", sameEndpoint: true, gapSeconds: 20 });
  });

  it("keeps a poor mark across a restart, and shrugs off a store it cannot read", () => {
    let kept: unknown;
    const store = {
      read: () => kept,
      write: (value: unknown) => {
        kept = value;
      },
    };
    const watch = new CacheWatch(undefined, new CacheHealth(store));
    const prompt = system("Core.\n\nCommands.\n\nHome files and the person's settings, long enough to be most of the request.");
    for (const [at, words] of [["a"], ["a", "b"], ["a", "b", "c"]].entries()) {
      watch.note(request(prompt, ...words.map(user)), read(3000, 0), "particle", at * 5000, "particle-ai");
    }
    expect(new CacheHealth(store).poorEndpoints(15_000)).toEqual(["particle-ai"]);
    for (const junk of ["text", 7, { missed: "x", poor: [[1, "y"]] }, { missed: [["Not A Slug", []]], poor: [["Not A Slug", 1e12]] }]) {
      expect(new CacheHealth({ read: () => junk, write: () => undefined }).poorEndpoints(0)).toEqual([]);
    }
  });
});

describe("what an endpoint showed is shared by all of a person's series", () => {
  const prompt = system("Core.\n\nCommands.\n\nHome files and the person's settings, long enough to be most of the request.");
  const call = (watch: CacheWatch, count: number, at: number, tokens = 3000, slug = "particle-ai") =>
    watch.note(request(prompt, ...Array.from({ length: count }, (_, place) => user(`m${place}`))), read(tokens, 0), "Particle AI", at, slug);

  it("marks an endpoint poor for a watch whose own calls never struck it, because another watch on the same health did", () => {
    const health = new CacheHealth();
    const chat = new CacheWatch(undefined, health);
    const task = new CacheWatch(undefined, health);
    call(chat, 1, 0);
    call(chat, 2, 5000);
    call(chat, 3, 10_000);
    expect(task.poorEndpoints(10_000)).toEqual(["particle-ai"]);
    // Another person's health shares nothing.
    expect(new CacheWatch(undefined, new CacheHealth()).poorEndpoints(10_000)).toEqual([]);
  });

  it("never judges a call whose prompt is under every cache's minimum, where a good endpoint reads nothing too", () => {
    const watch = new CacheWatch(undefined, new CacheHealth());
    for (const [at, count] of [1, 2, 3, 4, 5].entries()) {
      call(watch, count, at * 5000, 2047);
    }
    expect(watch.poorEndpoints(25_000)).toEqual([]);
    call(watch, 6, 30_000, 2048);
    call(watch, 7, 35_000, 2048);
    expect(watch.poorEndpoints(35_000)).toEqual(["particle-ai"]);
  });

  it("keeps slugs, times and booleans only, and at most so many endpoints", () => {
    let kept: unknown;
    const watch = new CacheWatch(undefined, new CacheHealth({ read: () => kept, write: (value) => (kept = value) }));
    const secret = system("Secret words of the person.\n\nMore secret words.");
    for (let place = 0; place < HEALTH_ENDPOINTS_KEPT + 6; place += 1) {
      const slug = `endpoint-${place}`;
      for (const [at, count] of [1, 2, 3].entries()) {
        watch.note(request(secret, ...Array.from({ length: count }, () => user("private thing"))), read(3000, 0), "Host", place * 100_000 + at * 5000, slug);
      }
    }
    const text = JSON.stringify(kept);
    expect(text).not.toMatch(/secret|private/iu);
    const stored = kept as { missed: unknown[]; poor: unknown[] };
    expect(stored.missed.length).toBeLessThanOrEqual(HEALTH_ENDPOINTS_KEPT);
    expect(stored.poor.length).toBeLessThanOrEqual(HEALTH_ENDPOINTS_KEPT);
    // the endpoints marked last are the ones kept
    expect(stored.poor.at(-1)).toEqual([`endpoint-${HEALTH_ENDPOINTS_KEPT + 5}`, expect.any(Number)]);
  });
});
