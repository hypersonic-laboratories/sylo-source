// A task's update that waits on the Vault names the sign-in attempt's own word as its label (`sylo.ts #holderSaid`, box/signin-flow.ts `wordOf`), end to end in
// workerd with the real object, the real request and a fake box: the web reads the task's line from that label, not a bare wait on the person.

import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { PROTOCOL_MINOR, type RunUpdateFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend, TestBrowser } from "../test-backend.ts";
import { connectCompanion, type Device } from "../test-device.ts";
import { WORDS } from "./signin-flow.ts";
import { LOGIN, type Mocked, setUp as setUpWorld, WAIT_MS, type World } from "./test-signin.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** The key-release Worker behind the edge's binding, which a browser's grant is redeemed at. */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

function serve(backend: TestBackend): readonly string[] {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  return [];
}

/** A browser's web login, proven under a grant a device signed for it, speaking the newest minor and `caps`. */
async function browserOf(world: World, caps: readonly string[]): Promise<Device> {
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = world.person.grant(browser.publicKey);
  world.backend.putDeposit(world.person, grant);
  const device = await connectCompanion(world.person.name, encodeBase64url(grant.id));
  device.send({ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: "test/1.0", ...(caps.length === 0 ? {} : { caps: [...caps] }) });
  const welcome = (await device.drain()).find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
  expect(welcome?.minor).toBeGreaterThanOrEqual(CAPS_MINOR);
  const proof = await browser.proof({
    account: world.person.account,
    grant: grant.id,
    activationKey: welcome?.activationKey ?? "",
    challenge: welcome?.challenge ?? "",
  });
  device.send({ type: "companion", grant: grant.intent, proof });
  await device.answered();
  return device;
}

const vaultUpdates = (device: Device): RunUpdateFrame[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "run_update" && frame.vault === true ? [frame] : []));

describe("a task's update that waits on the Vault, while its sign-in attempt works", () => {
  it(
    "carries the attempt's own word as its label, one of the fixed sign-in words",
    async () => {
      const world = await setUpWorld(mocked, serve, LOGIN, {
        // (a device that says what it does with a sign-in but holds no key to answer one is no holder, and the older app below is closed: nothing can answer, so the attempt waits on the person)
        minor: PROTOCOL_MINOR,
        caps: ["signin_hold"],
        // (the page marks a sign-in's fields as the box does: an unmarked password field is a sign-up's new one, which has no attempt to name)
        configure: (broker) => {
          broker.marked = true;
        },
        task: [{ commands: ["sylo browser signin"] }, { text: ["Done."] }],
      });
      world.older.close();
      await world.older.closed;
      const web = await browserOf(world, ["vault_holder"]);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await web.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      const label = vaultUpdates(web).at(-1)?.label;
      expect(label).toBe(WORDS.waiting);
      // (a browser that connects later is synced the same wait: the hand-over, the Vault flag and the word)
      const later = await browserOf(world, ["vault_holder"]);
      await later.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      expect(vaultUpdates(later).at(-1)).toMatchObject({ state: "waiting", handover: true, vault: true, label: WORDS.waiting });
    },
    WAIT_MS * 4,
  );
});
