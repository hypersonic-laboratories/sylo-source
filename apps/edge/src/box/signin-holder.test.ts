// A Vault step says whether a full device can answer it (client protocol, rule 915, capability `vault_holder`), end to end in workerd with the real sign-in
// request, a fake box and a browser's web login: the edge alone knows its connections, so a task's update that waits on the Vault carries `holder` for the
// browser's web app, which then says at once that nothing could be signing in. A request opened with no full device connected carries `false`; a device
// that connects, or goes, changes it in a fresh update; and a connection that did not say the capability never sees it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { PROTOCOL_MINOR, type RunUpdateFrame, type ServerFrame, SIGNIN_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { roleOf } from "../sockets.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, type TestBackend, TestBrowser } from "../test-backend.ts";
import { connect, connectCompanion, type Device } from "../test-device.ts";
import { LOGIN, type Mocked, type SetUpOptions, setUp as setUpWorld, signins, WAIT_MS, type World } from "./test-signin.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** The key-release Worker behind the edge's binding, which a browser's grant is redeemed at. */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

function serve(backend: TestBackend): readonly string[] {
  const logged: string[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  return logged;
}

const setUp = (site: string, options?: SetUpOptions): Promise<World> => setUpWorld(mocked, serve, site, options);

/** A browser's web login, proven under a grant a device signed for it, speaking the newest minor and `caps` (the names its hello says). */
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

/** The task's updates that wait on the Vault, in the order a browser's web login heard them. */
function vaultUpdates(device: Device): RunUpdateFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "run_update" && frame.vault === true ? [frame] : []));
}

/** How many full devices are connected and synced to the person's object now, counted from the object's own sockets. */
function fullDevices(name: string): Promise<number> {
  return runInDurableObject(
    syloStub(env, name),
    (_instance, state) => state.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN && roleOf(socket) === "client").length,
  );
}

/** A request for the Vault that the person's devices answer holds the task, shown waiting and handed over; a sign-in attempt that Sylo does by itself shows no wait. */
const FILLING: SetUpOptions = { task: [{ commands: ["sylo browser fill --ref e2"] }, { text: ["You're signed in."] }] };

/** The task opens the sign-in page, then waits at `gate` before it asks for the password field to be filled: the test leaves every device first. */
function gated(gate: Promise<void>): SetUpOptions {
  return {
    task: [{ text: ["One moment."], hold: gate, commands: ["sylo browser fill --ref e2"] }, { text: ["You're signed in."] }],
  };
}

describe("a Vault step's update says whether a full device can answer it", () => {
  it(
    "carries holder=false for a request opened with no full device connected, true when one connects, and false when it goes",
    async () => {
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const world = await setUp(LOGIN, gated(gate));
      const web = await browserOf(world, ["vault_holder"]);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      // the task has opened the page and waits at the gate; now every full device goes
      await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
      world.phone.close();
      world.laptop.close();
      world.older.close();
      await Promise.all([world.phone.closed, world.laptop.closed, world.older.closed]);
      await vi.waitFor(async () => expect(await fullDevices(world.person.name)).toBe(0), { timeout: WAIT_MS });

      open();
      // The request opened with none connected: the first update that waits on the Vault says so.
      await web.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      expect(vaultUpdates(web).at(0)).toMatchObject({ state: "waiting", handover: true, vault: true, holder: false });
      expect(vaultUpdates(web).some((update) => update.holder === true)).toBe(false);

      // a full device connects and has its sync: the same request is told again with a device to answer it
      const phone = await connect(world.person.name);
      await phone.open(0, SIGNIN_MINOR);
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.holder).toBe(true), { timeout: WAIT_MS });
      const count = vaultUpdates(web).length;
      phone.close();
      await phone.closed;
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.holder).toBe(false), { timeout: WAIT_MS });
      expect(vaultUpdates(web).length).toBeGreaterThan(count);
      // the request itself was never declined or ended by any of it
      expect(signins(phone).map((frame) => frame.state)).not.toContain("declined");
      expect(web.arrivals.some(({ frame }) => frame.type === "run_end")).toBe(false);
    },
    WAIT_MS * 4,
  );

  it(
    "counts only a full device that can show a sign-in: an older app, or another browser's web login, is no one who can answer",
    async () => {
      const world = await setUp(LOGIN, { ...FILLING, minor: SIGNIN_MINOR });
      const web = await browserOf(world, ["vault_holder"]);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await world.phone.until((frame) => frame.type === "signin" && frame.state === "open", WAIT_MS);
      await web.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      // the phone and the laptop are connected: a device can answer
      expect(vaultUpdates(web).at(-1)?.holder).toBe(true);
      world.phone.close();
      world.laptop.close();
      await Promise.all([world.phone.closed, world.laptop.closed]);
      // only the older app is left, and a second browser: neither can finish it
      const other = await browserOf(world, ["vault_holder"]);
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.holder).toBe(false), { timeout: WAIT_MS });
      expect(vaultUpdates(other).at(-1)).toMatchObject({ vault: true, holder: false });
    },
    WAIT_MS * 4,
  );

  it(
    "sends a browser that did not say the capability the update as it always was, with no holder",
    async () => {
      const world = await setUp(LOGIN, FILLING);
      const web = await browserOf(world, ["vault_holder"]);
      const plain = await browserOf(world, []);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await web.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      await plain.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      expect(vaultUpdates(web).at(-1)?.holder).toBe(true);
      expect(vaultUpdates(plain).every((update) => update.holder === undefined)).toBe(true);
      // a browser that connects later is told in its sync
      world.phone.close();
      world.laptop.close();
      await Promise.all([world.phone.closed, world.laptop.closed]);
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.holder).toBe(false), { timeout: WAIT_MS });
    },
    WAIT_MS * 4,
  );
});

/** A full device of the newest minor, saying `caps` in its hello, with its sync read. */
async function deviceOf(world: World, caps: readonly string[]): Promise<Device> {
  const device = await connect(world.person.name);
  device.send({ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: "test/1.0", caps: [...caps] });
  await device.drain();
  return device;
}

describe("a Vault step's update carries what the devices said of it (capability signin_hold)", () => {
  it(
    "says nothing until a device that speaks the capability is connected, then waiting, then the device's word, and answering is not taken back",
    async () => {
      const world = await setUp(LOGIN, { ...FILLING, minor: SIGNIN_MINOR });
      const web = await browserOf(world, ["vault_holder", "signin_hold"]);
      const plain = await browserOf(world, ["vault_holder"]);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await web.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      // the phone and the laptop are full devices but speak no capability: a screen keeps its own clock
      expect(vaultUpdates(web).every((update) => update.hold === undefined)).toBe(true);

      const device = await deviceOf(world, ["signin_hold", "signin_answers"]);
      const opened = await device.until((frame) => frame.type === "signin" && frame.state === "open", WAIT_MS);
      const requestId = opened.frame.type === "signin" ? opened.frame.requestId : "";
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.hold).toEqual({ state: "waiting" }), { timeout: WAIT_MS });

      device.send({ type: "signin_hold", requestId, state: "needs_you", why: "not_exact_site" });
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.hold).toEqual({ state: "needs_you", why: "not_exact_site" }), { timeout: WAIT_MS });

      device.send({ type: "signin_hold", requestId, state: "answering" });
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.hold).toEqual({ state: "answering" }), { timeout: WAIT_MS });
      device.send({ type: "signin_hold", requestId, state: "needs_you", why: "caps" });
      device.send({ type: "ping" });
      await device.until((frame) => frame.type === "pong", WAIT_MS);
      expect(vaultUpdates(web).at(-1)?.hold).toEqual({ state: "answering" });

      // a browser that did not say the capability is told nothing of it, and the request was never declined by any of it
      expect(vaultUpdates(plain).every((update) => update.hold === undefined)).toBe(true);
      expect(signins(world.phone).map((frame) => frame.state)).not.toContain("declined");
    },
    WAIT_MS * 4,
  );

  it(
    "refuses the word from a connection that did not say the capability",
    async () => {
      const world = await setUp(LOGIN, { ...FILLING, minor: SIGNIN_MINOR });
      world.phone.send({ type: "signin_hold", requestId: "AAAAAAAAAAAAAAAAAAAAAA", state: "answering" });
      const refused = await world.phone.until((frame) => frame.type === "error", WAIT_MS);
      expect(refused.frame).toMatchObject({ type: "error", code: "unknown_frame" });
    },
    WAIT_MS * 2,
  );
});

describe("a Vault step's holder counts only devices that can answer it (capability signin_answers)", () => {
  it(
    "does not count a device that speaks signin_hold without signin_answers, counts one that says it, and counts an older build that speaks neither",
    async () => {
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const world = await setUp(LOGIN, gated(gate));
      const web = await browserOf(world, ["vault_holder", "signin_hold"]);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
      world.phone.close();
      world.laptop.close();
      world.older.close();
      await Promise.all([world.phone.closed, world.laptop.closed, world.older.closed]);
      await vi.waitFor(async () => expect(await fullDevices(world.person.name)).toBe(0), { timeout: WAIT_MS });

      // a Mac with software keys: it is connected and synced, and says it cannot answer by leaving the name out
      await deviceOf(world, ["signin_hold"]);
      open();
      await web.until((frame) => frame.type === "run_update" && frame.vault === true, WAIT_MS);
      expect(vaultUpdates(web).at(-1)).toMatchObject({ vault: true, holder: false });
      // and its being there is no reason to wait for it: the devices said nothing, so there is no `waiting` either
      expect(vaultUpdates(web).at(-1)?.hold).toBeUndefined();

      // a device that can answer connects: the same request is told again with someone to answer it
      const answering = await deviceOf(world, ["signin_hold", "signin_answers"]);
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.holder).toBe(true), { timeout: WAIT_MS });
      expect(vaultUpdates(web).at(-1)?.hold).toEqual({ state: "waiting" });
      answering.close();
      await answering.closed;
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.holder).toBe(false), { timeout: WAIT_MS });

      // a build that has no word for it counts, as it always did
      const older = await connect(world.person.name);
      await older.open(0, SIGNIN_MINOR);
      await vi.waitFor(() => expect(vaultUpdates(web).at(-1)?.holder).toBe(true), { timeout: WAIT_MS });
    },
    WAIT_MS * 6,
  );
});
