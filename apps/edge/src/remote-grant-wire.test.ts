// A Remote grant signed by a device's key and made by the Rust core, relayed end to end in workerd (client protocol, rule 1095): kept and told in the `apps`
// frame as `{ on, seq, signer }`, an older `seq` and another account's grant refused with what stands told again, and the object itself never in a frame.
import { env } from "cloudflare:workers";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const WITH_REMOTE = [
  { app: "chat", place: "tab" as const },
  { app: "remote", place: "tab" as const },
];

/** A grant `person`'s device signs: the presence key (`passcode`) for one that turns Remote on, the background key for one that turns it off. */
function signed(person: TestPerson, on: boolean, seq: number): string {
  const members = { account: person.account, bundle: person.chain.last().head, on, seq, nbf: Date.now() - 1000 };
  const made = person.device.sign("remote-grant", members, on ? "passcode" : "background");
  if (!made.ok) {
    throw new Error(`not signed: ${made.code}`);
  }
  return encodeBase64url(made.signed);
}

const grantOf = (frame: ServerFrame | undefined) => (frame?.type === "apps" ? frame.apps?.find((entry) => entry.app === "remote")?.grant : undefined);

/** Sends `grant` and returns the Remote entry's grant in the last `apps` frame the object told after it. */
async function standing(device: Device, grant: string) {
  device.send({ type: "remote_grant_set", grant });
  const told = (await device.drain()).filter((frame) => frame.type === "apps");
  return { told, grant: grantOf(told.at(-1)) };
}

async function opened(person: TestPerson, caps?: readonly string[]): Promise<Device> {
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const device = await connect(person.name, env);
  const frames = await device.open(0, CAPS_MINOR, "test/1.0", caps);
  const welcome = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  device.send({ type: "apps_set", apps: WITH_REMOTE });
  await device.until((frame) => frame.type === "apps" && frame.apps !== undefined);
  return device;
}

describe("a Remote grant the core signed, relayed by the edge", () => {
  it("keeps a newer seq and tells {on, seq, signer}, refuses an older seq and another account's, and never sends the object", { timeout: 30_000 }, async () => {
    const person = new TestPerson();
    const device = await opened(person, ["remote_grant"]);

    const on = signed(person, true, 1);
    const first = await standing(device, on);
    expect(first.grant).toMatchObject({ on: true, seq: 1 });
    // the signer is the id of the key that signed it, read by the core from the object
    const read = person.crypto.decodeRemoteGrant(decodeBase64url(on) ?? new Uint8Array());
    if (!read.ok) {
      throw new Error("the core could not read it");
    }
    expect(first.grant?.signer).toBe(encodeBase64url(read.signer));
    expect(JSON.stringify(first.told)).not.toContain(on);

    const off = await standing(device, signed(person, false, 2));
    expect(off.grant).toEqual({ on: false, seq: 2, signer: expect.any(String) });

    // a replay of the older yes cannot turn Remote back on: refused, and what stands is told again
    const replay = await standing(device, on);
    expect(replay.grant).toMatchObject({ on: false, seq: 2 });
    expect((await standing(device, signed(person, true, 2))).grant).toMatchObject({ on: false, seq: 2 });

    // another person's grant, whatever its seq, changes nothing
    const other = await standing(device, signed(new TestPerson(), true, 9));
    expect(other.grant).toMatchObject({ on: false, seq: 2 });

    // and a newer one from the same person still lands
    expect((await standing(device, signed(person, true, 3))).grant).toMatchObject({ on: true, seq: 3 });
  });

  it("takes nothing from a connection that did not say remote_grant", { timeout: 30_000 }, async () => {
    const person = new TestPerson();
    const device = await opened(person);
    device.send({ type: "remote_grant_set", grant: signed(person, true, 1) });
    const frames = await device.answered();
    expect(frames.find((frame) => frame.type === "error")).toMatchObject({ code: "unknown_frame" });
    expect(frames.filter((frame) => grantOf(frame) !== undefined)).toEqual([]);
  });
});
