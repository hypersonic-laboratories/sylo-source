import { describe, expect, it } from "vitest";
import { hubSource } from "./hub.ts";

const HASH = "a".repeat(64);

/** Behaves like workerd, which throws on `redirect: "error"` instead of implementing it. */
const workerdFetch =
  (reply: () => Response): typeof fetch =>
  async (_url, init) => {
    if (init?.redirect === "error") {
      throw new TypeError(
        'Invalid redirect value, must be one of "follow" or "manual" ("error" won\'t be implemented since it does not make sense at the edge)',
      );
    }
    return reply();
  };

describe("hubSource", () => {
  it("reads the head on a runtime that rejects redirect: error", async () => {
    const source = hubSource(
      "staging",
      workerdFetch(() => new Response(new Uint8Array([1, 2, 3]))),
    );
    expect(await source.get("head", 2048)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("asks for the environment's own v1 path", async () => {
    let asked = "";
    const source = hubSource("production", async (url) => {
      asked = String(url);
      return new Response(new Uint8Array([1]));
    });
    await source.get(`blob/${HASH}`, 10);
    expect(asked).toBe(`https://hub.sylo.im/v1/blob/${HASH}`);
  });

  it("says why, content-free, and never follows a redirect", async () => {
    const reasons: string[] = [];
    const why = (reason: string) => reasons.push(reason);
    expect(
      await hubSource(
        "staging",
        workerdFetch(() => new Response(null, { status: 302, headers: { location: "https://example.invalid/" } })),
      ).get("head", 10, why),
    ).toBeUndefined();
    expect(
      await hubSource(
        "staging",
        workerdFetch(() => new Response("x", { status: 404 })),
      ).get("head", 10, why),
    ).toBeUndefined();
    expect(
      await hubSource(
        "staging",
        workerdFetch(() => new Response(new Uint8Array(20))),
      ).get("head", 10, why),
    ).toBeUndefined();
    expect(await hubSource("staging", async () => Promise.reject(new DOMException("t", "TimeoutError"))).get("head", 10, why)).toBeUndefined();
    expect(reasons).toEqual(["redirect", "status_404", "too_large", "TimeoutError"]);
  });
});
