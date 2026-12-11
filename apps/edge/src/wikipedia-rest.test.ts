// The pause Wikipedia asks for: a 429 rests every lookup until its Retry-After (seconds or a date) or for REST_MS, a failure of the service rests them
// only when it says when to come back, a request of a lookup already under way is not made while resting, and every request names Sylo in its User-Agent.
import { type FetchResult, type GuardedFetch, guardedFetch, type PlatformRequest, USER_AGENT } from "@sylo/cli/guarded-fetch";
import { describe, expect, it } from "vitest";
import { REST_MAX_MS, REST_MS, retryAfterMs, WikipediaRest, WikipediaResting } from "./wikipedia-rest.ts";

const AT = Date.UTC(2026, 9, 20, 9, 0, 0);
const URL_ = "https://en.wikipedia.org/api/rest_v1/page/summary/Lisbon";

function answering(status: number, retryAfter?: string) {
  const asked: string[] = [];
  const fetch = async (url: string): Promise<FetchResult> => {
    asked.push(url);
    return {
      url,
      status,
      contentType: "application/json",
      body: new Uint8Array(),
      truncated: false,
      headers: { get: (name) => (name.toLowerCase() === "retry-after" ? (retryAfter ?? null) : null) },
    };
  };
  return { fetch, asked };
}

const signal = () => AbortSignal.timeout(5_000);

/** The fetch `rest` gives while not resting; a test that expects one fails here when there is none. */
function heldBy(rest: WikipediaRest, fetch: GuardedFetch): GuardedFetch {
  const held = rest.held(fetch);
  if (held === undefined) {
    throw new Error("resting");
  }
  return held;
}

describe("the pause Wikipedia asks for", () => {
  it("rests every lookup after a 429 for as long as its Retry-After says, then lets them go again", async () => {
    const clock = { at: AT };
    const rest = new WikipediaRest(() => clock.at);
    const net = answering(429, "120");
    const held = heldBy(rest, net.fetch);
    expect((await held(URL_, { signal: signal() })).status).toBe(429);
    expect(rest.resting()).toBe(true);
    expect(rest.held(net.fetch)).toBeUndefined();
    // a request of a lookup that began before the pause is not made
    await expect(held(URL_, { signal: signal() })).rejects.toBeInstanceOf(WikipediaResting);
    expect(net.asked).toHaveLength(1);
    clock.at += 120_000;
    expect(rest.resting()).toBe(false);
    expect(rest.held(net.fetch)).toBeDefined();
  });

  it("rests for REST_MS after a 429 that names no time, and as long as a date says", async () => {
    const clock = { at: AT };
    const rest = new WikipediaRest(() => clock.at);
    await heldBy(rest, answering(429).fetch)(URL_, { signal: signal() });
    clock.at += REST_MS - 1;
    expect(rest.resting()).toBe(true);
    clock.at += 1;
    expect(rest.resting()).toBe(false);
    const until = new Date(clock.at + 30 * 60_000).toUTCString();
    await heldBy(rest, answering(503, until).fetch)(URL_, { signal: signal() });
    clock.at += 29 * 60_000;
    expect(rest.resting()).toBe(true);
    clock.at += 60_000;
    expect(rest.resting()).toBe(false);
  });

  it("does not rest for a failure that says nothing of when to come back, or for an answer", async () => {
    const rest = new WikipediaRest(() => AT);
    await heldBy(rest, answering(503).fetch)(URL_, { signal: signal() });
    await heldBy(rest, answering(200).fetch)(URL_, { signal: signal() });
    await heldBy(rest, answering(404).fetch)(URL_, { signal: signal() });
    expect(rest.resting()).toBe(false);
  });

  it("reads Retry-After as seconds or a date, and rests no more than a day", async () => {
    expect(retryAfterMs("90", AT)).toBe(90_000);
    expect(retryAfterMs(new Date(AT + 5_000).toUTCString(), AT)).toBe(5_000);
    expect(retryAfterMs("soon", AT)).toBeUndefined();
    expect(retryAfterMs(null, AT)).toBeUndefined();
    const clock = { at: AT };
    const rest = new WikipediaRest(() => clock.at);
    await heldBy(rest, answering(429, "99999999").fetch)(URL_, { signal: signal() });
    clock.at += REST_MAX_MS - 1;
    expect(rest.resting()).toBe(true);
    clock.at += 1;
    expect(rest.resting()).toBe(false);
  });

  it("sends a User-Agent that names Sylo and where to reach its makers on every request", async () => {
    const sent: PlatformRequest[] = [];
    const platform = guardedFetch({
      fetch: async (_url, init) => {
        sent.push(init);
        return { status: 200, headers: { get: () => "application/json" }, body: null };
      },
      timeout: (ms) => AbortSignal.timeout(ms),
    });
    await heldBy(new WikipediaRest(() => AT), platform)(URL_, { signal: signal(), accept: "application/json" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers["user-agent"]).toBe(USER_AGENT);
    expect(USER_AGENT).toMatch(/Sylo\/\d.*\+https:\/\/sylo\.im\//u);
  });
});
