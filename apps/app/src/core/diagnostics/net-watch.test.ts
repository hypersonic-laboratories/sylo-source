// A failed backend request in the log: its route's pattern, the status and how long, and nothing of what was sent or came back.
// biome-ignore-all lint/security/noSecrets: urls shaped like ones with ids in them, not secrets.
import { describe, expect, it } from "vitest";
import { AppLog } from "./app-log.ts";
import { routeCode, watchRequests } from "./net-watch.ts";

describe("routeCode", () => {
  it("is the path as a code, with no host, query or id", () => {
    expect(routeCode("https://api.example.com/v1/auth/token?refresh=secret123#x")).toBe("v1.auth.token");
    expect(routeCode("https://api.example.com/v1/devices/3f9a1c7e-22b0/approve")).toBe("v1.devices._.approve");
    expect(routeCode("https://api.example.com/")).toBe("root");
    expect(routeCode("https://api.example.com/users/jane@example.com")).toBe("users._");
  });
});

function fetching(answer: () => Promise<Response>) {
  return (_url: string, _init: RequestInit) => answer();
}

describe("watchRequests", () => {
  it("writes a net.failed for a 4xx or 5xx, with the status and the time, and returns the answer untouched", async () => {
    const log = new AppLog();
    let at = 1000;
    const response = new Response("nope", { status: 503 });
    const fetched = watchRequests(
      fetching(async () => {
        at += 40;
        return response;
      }),
      log,
      () => at,
    );
    expect(await fetched("https://api.example.com/v1/sessions?x=1", {})).toBe(response);
    expect(log.getSnapshot().map((entry) => ({ event: entry.event, level: entry.level, fields: entry.fields }))).toEqual([
      { event: "net.failed", level: "warn", fields: { route: "v1.sessions", status: 503, ms: 40 } },
    ]);
  });

  it("writes status 0 when the call threw, and throws the same error on", async () => {
    const log = new AppLog();
    const boom = new TypeError("Network request failed for https://api.example.com/v1/x?token=abc");
    const fetched = watchRequests(
      fetching(() => Promise.reject(boom)),
      log,
      () => 5,
    );
    await expect(fetched("https://api.example.com/v1/x", {})).rejects.toBe(boom);
    expect(log.getSnapshot()[0]?.fields).toEqual({ route: "v1.x", status: 0, ms: 0 });
    expect(JSON.stringify(log.getSnapshot())).not.toContain("abc");
  });

  it("writes nothing for a good answer or a call the app gave up on", async () => {
    const log = new AppLog();
    const ok = watchRequests(
      fetching(async () => new Response("{}", { status: 200 })),
      log,
    );
    await ok("https://api.example.com/v1/x", {});
    const controller = new AbortController();
    controller.abort();
    const aborted = watchRequests(
      fetching(() => Promise.reject(new DOMException("aborted", "AbortError"))),
      log,
    );
    await expect(aborted("https://api.example.com/v1/x", { signal: controller.signal })).rejects.toThrow();
    expect(log.getSnapshot()).toEqual([]);
  });
});

describe("routeCode and codes in a path", () => {
  it("keeps only lower-case words: a pairing code or a name in the path is an id", () => {
    expect(routeCode("https://api.example.com/v1/pairings/find/ABCD")).toBe("v1.pairings.find._");
    expect(routeCode("https://api.example.com/v1/pairings/find/abcd")).toBe("v1.pairings.find.abcd");
    expect(routeCode("https://api.example.com/v1/Jane")).toBe("v1._");
  });
});
