// The roots a home keeps for its renewals, in a Durable Object's storage: only the kinds a renewal may name, each once, and each until its end.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { expect, it } from "vitest";
import { type Sylo, syloStub } from "../sylo.ts";
import { LocalIntents, type RegisteredIntent } from "./intents.ts";

const HOUR = 3_600_000;

function anyStorage(): DurableObjectStub<Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

/** An intent as registration hands it over, of `kind`, its id and bytes all `n`. */
function intent(n: number, kind: string, exp: number): RegisteredIntent {
  return { id: new Uint8Array(32).fill(n), kind, bytes: new Uint8Array([n]), reads: 100 * n, exp };
}

it("keeps routine and task intents, which a renewal may name, and no other kind", async () => {
  await runInDurableObject(anyStorage(), (_instance, state) => {
    const intents = new LocalIntents(state.storage);
    const exp = Date.now() + HOUR;
    const kinds = ["routine", "task", "session", "sub", "web", "renewal"];
    for (const [n, kind] of kinds.entries()) {
      intents.keep(intent(n + 1, kind, exp));
    }
    expect(kinds.map((_kind, n) => intents.root(new Uint8Array(32).fill(n + 1)))).toEqual([
      { intent: new Uint8Array([1]), reads: 100 },
      { intent: new Uint8Array([2]), reads: 200 },
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

it("keeps a root once: registered again, the first is kept as it was", async () => {
  await runInDurableObject(anyStorage(), (_instance, state) => {
    const intents = new LocalIntents(state.storage);
    const exp = Date.now() + HOUR;
    intents.keep(intent(1, "routine", exp));
    intents.keep({ ...intent(1, "routine", exp), bytes: new Uint8Array([9]), reads: 9 });
    expect(intents.root(new Uint8Array(32).fill(1))).toEqual({ intent: new Uint8Array([1]), reads: 100 });
    // Made again over the same storage, as the object's next start does: what it kept is there.
    expect(new LocalIntents(state.storage).root(new Uint8Array(32).fill(1))).toEqual({ intent: new Uint8Array([1]), reads: 100 });
  });
});

it("lets a root go at its end, once another is kept", async () => {
  await runInDurableObject(anyStorage(), (_instance, state) => {
    const clock = { now: Date.now() };
    const intents = new LocalIntents(state.storage, () => clock.now);
    intents.keep(intent(1, "routine", clock.now + HOUR));
    intents.keep(intent(2, "task", clock.now + 2 * HOUR));
    clock.now += HOUR;
    expect(intents.root(new Uint8Array(32).fill(1))).toBeDefined();
    intents.keep(intent(3, "routine", clock.now + HOUR));
    expect(intents.root(new Uint8Array(32).fill(1))).toBeUndefined();
    expect(intents.root(new Uint8Array(32).fill(2))).toBeDefined();
    expect(intents.root(new Uint8Array(32).fill(3))).toBeDefined();
  });
});
