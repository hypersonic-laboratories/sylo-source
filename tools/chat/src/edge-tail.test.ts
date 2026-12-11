// `pnpm edge:tail` prints our events and nothing else of a tail: a request's headers, where a device's session token rides, never pass.
import { describe, expect, it } from "vitest";
import { TailSplitter } from "./call-smoke.ts";
import { EDGE_TAIL_HELP, eventLinesOf, REDACTED, tailArgsOf } from "./edge-tail.ts";

/** A canary in the shape of a session token: a key's name, a payload and a signature, base64url, joined by dots. Nobody's. */
// biome-ignore lint/security/noSecrets: a canary in a token's shape, nobody's.
const CANARY = `session-1.${"eyJjYW5hcnkiOnRydWV9".repeat(3)}.${"Q2FuYXJ5U2lnbmF0dXJlMDEyMzQ1Njc4OQ".repeat(3)}`;

/** A tail event as `wrangler tail --format json` prints one for a device's connection, pretty-printed as wrangler does. */
function connectionEvent(): string {
  return JSON.stringify(
    {
      outcome: "ok",
      scriptName: "sylo-edge-dev",
      exceptions: [{ name: "Error", message: `bad offer sylo.bearer.${CANARY}`, timestamp: 1 }],
      logs: [
        { message: ['{"event":"session.opened","kind":"device","scopes":3}'], level: "log", timestamp: 2 },
        { message: [`offered sylo.bearer.${CANARY}`], level: "warn", timestamp: 3 },
        { message: ['{"event":"x"}', CANARY], level: "log", timestamp: 4 },
        { message: [{ event: "model.call", token: CANARY }], level: "log", timestamp: 5 },
      ],
      eventTimestamp: 1,
      event: {
        request: {
          url: `https://edge.dev.example.com/connect?t=${CANARY}`,
          method: "GET",
          headers: { "sec-websocket-protocol": `sylo, sylo.bearer.${CANARY}`, authorization: "REDACTED", upgrade: "websocket" },
          cf: { colo: "AMS" },
        },
      },
    },
    null,
    2,
  );
}

describe("the edge's events from a tail", () => {
  it("prints each of our events and nothing of the request, its headers, its address, exceptions or other console lines", () => {
    const splitter = new TailSplitter();
    const raw = `${connectionEvent()}\n${connectionEvent()}`;
    const lines = [raw.slice(0, 300), raw.slice(300)].flatMap((chunk) => splitter.push(chunk)).flatMap(eventLinesOf);
    expect(lines).toEqual(['{"event":"session.opened","kind":"device","scopes":3}', '{"event":"session.opened","kind":"device","scopes":3}']);
    expect(lines.join("\n")).not.toContain(CANARY.split(".")[2]);
  });

  it("prints a field of our event shaped like a credential as redacted, as the edge would, and drops an event named like one", () => {
    // As a version deployed before the edge redacted would write it, or a log site that built a field wrongly.
    const event = {
      logs: [
        {
          message: [
            JSON.stringify({ event: "session.refused", code: `sylo.bearer.${CANARY}`, auth: `Bearer ${CANARY}`, bare: CANARY, nested: { t: CANARY }, n: 1 }),
          ],
        },
        { message: [JSON.stringify({ event: CANARY, n: 2 })] },
        { message: [JSON.stringify({ event: "dev.loop_mode", mode: "lab", ok: true })] },
      ],
    };
    const lines = eventLinesOf(event);
    expect(lines).toEqual([
      JSON.stringify({ event: "session.refused", code: REDACTED, auth: REDACTED, bare: REDACTED, nested: REDACTED, n: 1 }),
      '{"event":"dev.loop_mode","mode":"lab","ok":true}',
    ]);
    for (const part of CANARY.split(".").slice(1)) {
      expect(lines.join("\n")).not.toContain(part);
    }
  });

  it("drops what isn't a tail event", () => {
    expect([null, "text", 3, [], { logs: "no" }, { logs: [{ message: "not a list" }] }].flatMap(eventLinesOf)).toEqual([]);
  });

  it("runs wrangler tail with the caller's worker and filters, always as JSON", () => {
    expect(tailArgsOf(["sylo-edge-dev"])).toEqual(["tail", "sylo-edge-dev", "--format", "json"]);
    expect(tailArgsOf(["--env", "staging", "--format", "pretty", "--status", "error"])).toEqual([
      "tail",
      "--env",
      "staging",
      "--status",
      "error",
      "--format",
      "json",
    ]);
    expect(tailArgsOf(["sylo-edge-dev", "--format=pretty"])).toEqual(["tail", "sylo-edge-dev", "--format", "json"]);
    expect(tailArgsOf([])).toEqual({ exit: 2, text: EDGE_TAIL_HELP });
    expect(tailArgsOf(["--help"])).toEqual({ exit: 0, text: EDGE_TAIL_HELP });
  });
});
