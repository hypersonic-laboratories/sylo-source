// `language_set` in workerd, through the per-person object: in the lab mode the language is sealed in the object's storage (never in the clear) and survives the
// connection; in any other mode the frame changes nothing and nothing is kept. The real key-release Worker is bound; the model is not used.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LANGUAGE_KEY } from "./language-keeper.ts";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const TEST_MS = 60_000;

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** A person whose app says `tag` after its session opens; what their object's storage holds under the language key afterwards. */
async function told(tag: string): Promise<unknown> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["reply_language"] });
  const activationKey = activationKeyOf(await device.drain());
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  device.send({ type: "language_set", tag });
  device.send({ type: "ping" });
  await device.drain();
  return runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(person.name)) as DurableObjectStub<Sylo>, (_instance, state) =>
    state.storage.kv.get(LANGUAGE_KEY),
  );
}

describe("language_set", () => {
  it("is sealed in the object's storage, and is not the language in the clear", { timeout: TEST_MS }, async () => {
    const held = await told("ko-KR");
    expect(held instanceof ArrayBuffer || ArrayBuffer.isView(held)).toBe(true);
    const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array((held as ArrayBufferView).buffer);
    expect(bytes.length).toBeGreaterThan(2);
    expect(new TextDecoder().decode(bytes)).not.toContain("ko");
  });
});
