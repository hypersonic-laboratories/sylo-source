import { describe, expect, it } from "vitest";
import { listen } from "./frame.ts";
import type { Outcome } from "./key-page.ts";
import { OP_MEMBERS, readRequest } from "./protocol.ts";

const parent = { name: "the app's window" };
const expected = { origin: "https://app.sylo.im", source: parent };

describe("the key page's messages", () => {
  it("reads a request from the app's origin and window", () => {
    expect(readRequest({ origin: "https://app.sylo.im", source: parent, data: { v: 1, id: "r1", op: "unlock" } }, expected)).toEqual({
      v: 1,
      id: "r1",
      op: "unlock",
    });
  });

  it("ignores anyone else, unanswered: another origin, another window, a page with no parent", () => {
    const data = { v: 1, id: "r1", op: "unlock" };
    expect(readRequest({ origin: "https://evil.example", source: parent, data }, expected)).toBeUndefined();
    expect(readRequest({ origin: "https://app.sylo.im", source: { other: true }, data }, expected)).toBeUndefined();
    expect(readRequest({ origin: "https://app.sylo.im", source: null, data }, { origin: expected.origin, source: null })).toBeUndefined();
    expect(readRequest({ origin: "https://app.sylo.im", source: parent, data: "unlock" }, expected)).toBeUndefined();
    expect(readRequest({ origin: "https://app.sylo.im", source: parent, data: { v: 1, op: "unlock" } }, expected)).toBeUndefined();
  });

  it("refuses a request of the app's that isn't one of this version, with its id", () => {
    for (const data of [
      { v: 2, id: "r2", op: "unlock" },
      { v: 1, id: "r2", op: "export" },
      { v: 1, id: "r2", op: "unlock", prf: "AAAA" },
    ]) {
      expect(readRequest({ origin: "https://app.sylo.im", source: parent, data }, expected)).toEqual({ refused: "bad_request", id: "r2" });
    }
  });
});

describe("the signin op", () => {
  const from = (data: unknown) => readRequest({ origin: "https://app.sylo.im", source: parent, data }, expected);

  it("reads a signin for a task: the run alone, and no other member", () => {
    expect(OP_MEMBERS.signin).toEqual(["run"]);
    expect(from({ v: 1, id: "s1", op: "signin", run: "run-1" })).toEqual({ v: 1, id: "s1", op: "signin", run: "run-1" });
  });

  it("refuses a signin with any extra member, a missing or odd run, as bad_request with its id", () => {
    for (const data of [
      { v: 1, id: "s2", op: "signin" },
      { v: 1, id: "s2", op: "signin", run: "" },
      { v: 1, id: "s2", op: "signin", run: "run 1" },
      { v: 1, id: "s2", op: "signin", run: 7 },
      { v: 1, id: "s2", op: "signin", run: "run-1", requestId: "request-1" },
      { v: 1, id: "s2", op: "signin", run: "run-1", origin: "https://login.example.com" },
      { v: 1, id: "s2", op: "signin", run: "run-1", username: "ana" },
    ]) {
      expect(from(data)).toEqual({ refused: "bad_request", id: "s2" });
    }
  });

  /** What the page puts on the wire for a signin, from the outcome its card ended with. */
  function answered(outcome: Outcome | Error) {
    const posted: unknown[] = [];
    let onMessage: (event: never) => void = () => undefined;
    listen(
      {
        parent,
        addEventListener: (type, listener) => {
          if (type === "message") {
            onMessage = listener;
          }
        },
        document: { addEventListener: () => undefined },
      },
      {
        onState: () => () => undefined,
        lock: () => undefined,
        signin: async () => {
          if (outcome instanceof Error) {
            throw outcome;
          }
          return outcome;
        },
      } as never,
      "https://app.sylo.im",
    );
    onMessage({
      origin: "https://app.sylo.im",
      source: Object.assign(parent, { postMessage: (message: unknown) => posted.push(message) }),
      data: { v: 1, id: "s3", op: "signin", run: "run-1" },
    } as never);
    return new Promise<unknown[]>((resolve) => setTimeout(() => resolve(posted), 0));
  }

  it("answers with the state and the device's id alone, or a code alone: nothing of the request, the site or the login", async () => {
    expect(await answered({ ok: true, result: { state: "unlocked", device: "AAAA" } })).toEqual([
      { v: 1, id: "s3", ok: true, result: { state: "unlocked", device: "AAAA" } },
    ]);
    // a result carrying more than the known members is cut to them
    const wide = { state: "unlocked", device: "AAAA", username: "ana", requestId: "request-1", origin: "https://login.example.com" } as never;
    expect(await answered({ ok: true, result: wide })).toEqual([{ v: 1, id: "s3", ok: true, result: { state: "unlocked", device: "AAAA" } }]);
    for (const code of ["locked", "none", "level", "cancelled", "busy", "not_verified", "offline"] as const) {
      expect(await answered({ ok: false, code })).toEqual([{ v: 1, id: "s3", ok: false, code }]);
    }
    // a card that fails for a reason of its own is damaged, with no word of it
    expect(await answered(new Error("https://login.example.com ana@example.com"))).toEqual([{ v: 1, id: "s3", ok: false, code: "damaged" }]);
  });
});
