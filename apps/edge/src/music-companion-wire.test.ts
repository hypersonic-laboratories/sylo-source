// Music on a browser's companion, end to end in workerd (client protocol rules 253 and 836; Music follows Files): every music frame and broadcast passes the Files gate,
// which for a browser is its own live grant naming `files`. A grant that names none is refused `no_keys` and hears nothing of Music, while a device on the account is served.

import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "./test-backend.ts";
import { connectCompanion, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const FILE = `f${"A".repeat(21)}`;

async function world(scopes: readonly string[]): Promise<{ readonly person: TestPerson; readonly browser: TestBrowser; readonly grant: SignedRoutine }> {
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = person.grant(browser.publicKey, { scopes });
  backend.putDeposit(person, grant);
  return { person, browser, grant };
}

async function companionOf(w: Awaited<ReturnType<typeof world>>): Promise<Device> {
  const device = await connectCompanion(w.person.name, encodeBase64url(w.grant.id), undefined, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["music"] } as never);
  const welcome = (await device.drain()).find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
  const proof = await w.browser.proof({
    account: w.person.account,
    grant: w.grant.id,
    activationKey: welcome?.activationKey ?? "",
    challenge: welcome?.challenge ?? "",
  });
  device.send({ type: "companion", grant: w.grant.intent, proof });
  await device.answered();
  await device.drain();
  return device;
}

const musicFrames = (frames: readonly ServerFrame[]) => frames.filter((frame) => frame.type.startsWith("music_") || frame.type === "playlist");

describe("a browser's Music is under its own grant", () => {
  it("is served a page when its grant names files, and refused no_keys when it names core and conversation only", async () => {
    const named = await world(["connectors", "conversation", "core", "files"]);
    const open = await companionOf(named);
    open.send({ type: "music_list", requestId: "r1" });
    expect(musicFrames(await open.drain())).toMatchObject([{ type: "music_page", requestId: "r1" }]);

    const bare = await world(["connectors", "conversation", "core"]);
    const shut = await companionOf(bare);
    shut.send({ type: "music_list", requestId: "r1" });
    shut.send({ type: "music_add", opId: "o2", files: [FILE] });
    shut.send({ type: "music_make", ask: "a".repeat(22), prompt: "harbour lights", length: 60, takes: 1 });
    const refused = musicFrames(await shut.drain());
    expect(refused).toMatchObject([
      { type: "music_result", ref: "r1", outcome: "refused", code: "no_keys" },
      { type: "music_result", ref: "o2", outcome: "refused", code: "no_keys" },
      { type: "music_result", ref: "a".repeat(22), outcome: "refused", code: "no_keys" },
    ]);
  });
});
