// A browser's companion adds Music to the record of apps, end to end in workerd (client protocol, rules 253 and 836, capability companion_offered_apps): the
// add of an offered app is kept and told to every connection, and every other add, a `shown` hash and the soul stay a full device's word.
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { APPS_MINOR, DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_VERSION } from "./sylo.ts";
import { type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "./test-backend.ts";
import { connect, connectCompanion, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const HASH = "a".repeat(64);
const WITH_MUSIC = [...DEFAULT_APPS, { app: "music", place: "sidebar" as const }];

async function world(): Promise<{ readonly person: TestPerson; readonly browser: TestBrowser; readonly grant: SignedRoutine }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = person.grant(browser.publicKey, {});
  backend.putDeposit(person, grant);
  return { person, browser, grant };
}

/** A companion that said `caps` in its hello, proved and synced. */
async function companionWith(w: Awaited<ReturnType<typeof world>>, caps: readonly string[]): Promise<Device> {
  const device = await connectCompanion(w.person.name, encodeBase64url(w.grant.id));
  device.send({
    type: "hello",
    minor: caps.length === 0 ? APPS_MINOR : CAPS_MINOR,
    afterSeq: 0,
    client: "test/1.0",
    ...(caps.length === 0 ? {} : { caps: [...caps] }),
  } as never);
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

const told = async (device: Device) => (await device.drain()).filter((frame) => frame.type === "error" || frame.type === "apps");
const refused = [{ type: "error", code: "device_required", version: SERVER_VERSION }];

describe("a companion's add of an offered app", () => {
  it("is kept and told to a device and the companion alike, and nothing else a companion adds is", async () => {
    const w = await world();
    const device = await connect(w.person.name);
    device.send({ type: "hello", minor: APPS_MINOR, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    const browser = await companionWith(w, ["companion_offered_apps"]);
    browser.send({ type: "apps_set", apps: WITH_MUSIC });
    const [mine] = await told(browser);
    expect(mine).toMatchObject({ type: "apps" });
    expect(mine?.type === "apps" ? mine.apps?.map((entry) => entry.app) : []).toContain("music");
    const theirs = (await told(device)).filter((frame) => frame.type === "apps");
    expect(theirs.at(-1)?.type === "apps" ? theirs.at(-1)?.apps?.map((entry) => entry.app) : []).toContain("music");

    // Remote, a Hub app, `shown` for Music and the soul stay a device's word, and the record is as it was.
    for (const change of [
      { apps: [...WITH_MUSIC, { app: "remote", place: "sidebar" as const }] },
      { apps: [...WITH_MUSIC, { app: "some-hub-app", place: "hidden" as const }] },
      { apps: WITH_MUSIC, shown: { music: HASH } },
      { soul: { entry: "gentle", hash: HASH } },
      { soulOff: true },
    ]) {
      browser.send({ type: "apps_set", ...change } as never);
      expect(await told(browser)).toEqual(refused);
    }
  });

  it("is refused device_required, nothing kept, from a companion that did not say the capability", async () => {
    const w = await world();
    const browser = await companionWith(w, []);
    browser.send({ type: "apps_set", apps: WITH_MUSIC });
    expect(await told(browser)).toEqual(refused);
    const again = await companionWith(w, []);
    again.send({ type: "apps_set", saved: ["gentle"] });
    const [record] = await told(again);
    expect(record?.type === "apps" ? (record.apps ?? []).map((entry) => entry.app) : []).not.toContain("music");
  });
});
