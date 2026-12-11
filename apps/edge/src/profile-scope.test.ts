// An account made before the `profile` scope, end to end in workerd: your Sylo, pinned on the account's older chain, takes a device's
// sub-intent naming `profile` at the newer head the device added it in, fetching that head from the backend and moving its pin to it, and
// holds the scope's keys beside the session's, whose epochs the head left as they were. The backend registers the sub-intent.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

// Your Sylo's turns would call a model; nothing here starts one.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** Sends the Worker's requests for the backend's address to `backend`, and every other one on as before; undone after each test. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  const key = found?.type === "welcome" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function heldScopes(person: TestPerson): Promise<readonly { readonly scope: string; readonly epoch: number }[]> {
  return runInDurableObject(syloStub(env, person.name), (instance) => instance.heldScopes());
}

/** The heads of the account's chain your Sylo keeps, the last its pin, base64url. */
function keptHeads(person: TestPerson): Promise<string[]> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) =>
    state.storage.sql
      .exec<{ head: ArrayBuffer }>("SELECT head FROM chain_heads ORDER BY seq")
      .toArray()
      .map((row) => encodeBase64url(new Uint8Array(row.head))),
  );
}

const byScope = (a: { readonly scope: string }, b: { readonly scope: string }) => a.scope.localeCompare(b.scope);

describe("the profile scope on an account made before it", () => {
  it("is taken at the head a device added it in: your Sylo fetches that head, moves its pin to it and holds the scope's keys", async () => {
    const person = new TestPerson(["connectors", "conversation", "core"]);
    const backend = new TestBackend(person);
    serve(backend);
    const device = await connect(person.name);
    const activationKey = activationKeyOf(await device.open());
    const { id: _session, ...session } = person.session(activationKey);
    device.send(session);
    await vi.waitFor(async () => expect((await heldScopes(person)).map((held) => held.scope).sort()).toEqual(["conversation", "core"]));
    expect(await keptHeads(person)).toEqual(person.heads.map(encodeBase64url));

    const added = person.addEpoch("profile", 1);
    const { id, ...sub } = person.session(activationKey, { kind: "sub", scopes: [{ scope: "profile", epoch: 1 }] });
    device.send(sub);
    await vi.waitFor(async () => expect([...(await heldScopes(person))].sort(byScope)).toContainEqual({ scope: "profile", epoch: 1 }));
    expect([...(await heldScopes(person))].sort(byScope)).toEqual([
      { scope: "conversation", epoch: 1 },
      { scope: "core", epoch: 1 },
      { scope: "profile", epoch: 1 },
    ]);
    expect(await keptHeads(person)).toEqual([...person.heads.slice(0, 1), added].map(encodeBase64url));
    await vi.waitFor(() => expect(backend.registered).toContain(encodeBase64url(id)));
    device.close();
  });
});
