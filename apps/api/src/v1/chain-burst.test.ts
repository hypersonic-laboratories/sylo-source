// A burst of one person's writes, more than the backend's pool has connections, against the real backend with the real crypto core. Each
// write checks its request proof or intent against the person's chain, then takes their row and the chain again in one transaction, so the
// burst runs through both waits at once: every write answers, none waiting out the pool's connection timeout.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RawAnswer, TestBackend } from "../test/backend.ts";
import { startBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { changeset, enrollPerson, ok, openKeys, proven, recordContext, register, request, service, sessionIntent, syloChain, syloOf } from "../test/sylo.ts";

let backend: TestBackend;
const encoder = new TextEncoder();
// Twice the test backend's pool of eight, half proof-checked app writes and half intent-checked Sylo writes.
const EACH = 8;

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), devNames: ["person-1"] });
});
afterAll(() => backend.close());

function address(id: string) {
  return { scope: "core", kind: "memory", id, version: 1 };
}

describe("a burst of one person's writes past the pool's size", () => {
  it("all answer, each with its own changeset, well inside the pool's connection timeout", async () => {
    const person = await enrollPerson(backend, "person-1");
    const sylo = await syloOf(person);
    const { intent, id } = sessionIntent(sylo, {});
    expect((await register(sylo, intent)).status).toBe(200);
    openKeys(sylo, intent);
    const now = backend.clock.now;
    const sent: Promise<RawAnswer>[] = [];
    const started = performance.now();
    for (let index = 0; index < EACH; index++) {
      const fromApp = address(`app-${index}`);
      const appEnvelope = ok(
        person.device.seal({
          chain: person.chain,
          scope: "core",
          ctx: recordContext("core", "memory", fromApp.id, 1),
          plaintext: encoder.encode(`app ${index}`),
          now,
        }),
      ).envelope;
      const fromSylo = address(`sylo-${index}`);
      const syloEnvelope = ok(
        sylo.activation.seal({
          chain: syloChain(sylo),
          scope: "core",
          ctx: recordContext("core", "memory", fromSylo.id, 1),
          plaintext: encoder.encode(`sylo ${index}`),
          now,
        }),
      ).envelope;
      sent.push(backend.send(proven(person, request("POST", "/v1/changesets", changeset([{ op: "put", ...fromApp, envelope: appEnvelope }])))));
      sent.push(
        backend.send(service(sylo, request("POST", "/v1/changesets", changeset([{ op: "put", ...fromSylo, envelope: syloEnvelope }])), { intent: id })),
      );
    }
    const answers = await Promise.all(sent);
    const took = performance.now() - started;
    expect(answers.map((answer) => [answer.status, answer.json?.at])).toEqual(Array(2 * EACH).fill([200, now]));
    // Every write took its own place in the person's changes.
    expect(new Set(answers.map((answer) => answer.json?.cursor))).toEqual(new Set(Array.from({ length: 2 * EACH }, (_, index) => index + 1)));
    const stored = await backend.pool.query("SELECT count(*)::int AS n FROM api.records WHERE user_id = $1", [person.user.user]);
    expect(stored.rows[0]).toEqual({ n: 2 * EACH });
    // The pool gives up on a connection after five seconds; a burst caught waiting on itself would take at least that.
    expect(took).toBeLessThan(4_000);
  });
});
