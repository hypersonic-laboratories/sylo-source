// The Sparks week renewing while an account's Sylo is sealed (the Hub apps' figures, `sparks-usage.md`): every real account's Sylo is sealed, so after the idle tail
// the alarm that comes at the renewal holds no keys and cannot read the apps' record to tell the devices. The renewal is told as soon as the keys come back, to the
// connections that stayed open, and the alarm asks for no wake in the past meanwhile.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { WEEK_MS } from "./sparks.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

// The Hub this build carries: the signed seed of the app as published, as hub-apps-wire.test.ts has it.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return Object.defineProperty({}, "HUB_SEED_TEXT", { get: () => JSON.stringify(fixture.published), enumerable: true });
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
const manifest = (JSON.parse(seeds.published.index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.published.issued + DAY);
});
afterEach(() => {
  vi.useRealTimers();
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
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

const appsOf = (frames: readonly ServerFrame[]) => frames.flatMap((frame) => (frame.type === "apps" ? [frame] : []));

describe("the Sparks week renewing in a sealed Sylo", () => {
  it("tells the connections that stayed in sync as the keys come back, and asks for no alarm in the past meanwhile", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const stub = syloStub(env, person.name);
    const device: Device = await connect(person.name);
    const opening = await device.open(0, SERVER_MINOR);
    const watcher: Device = await connect(person.name);
    await watcher.open(0, SERVER_MINOR);
    // The session ends a few seconds on, the way the loop's keys go while a connection stays open (they are held while one is, so the tail never passes).
    const issued = Date.now();
    const sessionEnds = issued + 7000;
    const { id: _, ...session } = person.session(activationKeyOf(opening), { nbf: issued - 1000, exp: sessionEnds });
    device.send(session);
    await device.drain();
    device.send({ type: "apps_set", apps: WITH_APP, shown: { "meeting-notes": manifest } });
    await watcher.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);

    // An app booked in this window: its Sparks, and the end of the week the devices must be told again at (what `AccountSpend.record` keeps for an app's booking).
    const start = Date.now();
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.kv.put("sparks.week", { start, usd: 0.002, by: {}, apps: { "meeting-notes": 0.002 } });
      state.storage.kv.put("hubapp.retell", start + WEEK_MS);
    });
    // The session has ended: the keys are gone, and so is the record in memory, with the connections still open.
    // (the clock is the test's own: Date is faked, so the end is reached by setting it)
    vi.setSystemTime(sessionEnds + 1000);
    expect(await runInDurableObject(stub, (instance) => instance.settleKeys(Date.now()))).toBe(false);
    await device.drain();
    await watcher.drain();

    // The week renews while the person is away, and the alarm comes: no keys, so nothing is told, and no wake is asked for in the past.
    const quiet = watcher.arrivals.length;
    vi.setSystemTime(start + WEEK_MS + DAY);
    await runDurableObjectAlarm(stub);
    await watcher.drain();
    expect(appsOf(watcher.arrivals.slice(quiet).map((each) => each.frame))).toEqual([]);
    const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(alarm === null || alarm > Date.now()).toBe(true);

    // The person's device brings a session (for the activation key a fresh connection is welcomed with): the other connection, which stayed open and in sync, hears the new week.
    const probe: Device = await connect(person.name);
    const { id: __, ...again } = person.session(activationKeyOf(await probe.open(0, SERVER_MINOR)));
    device.send(again);
    const told = await vi.waitFor(
      () => {
        const found = appsOf(watcher.arrivals.slice(quiet).map((each) => each.frame)).find((frame) => frame.hub?.["meeting-notes"]?.sparks !== undefined);
        if (found === undefined) {
          throw new Error("not told yet");
        }
        return found;
      },
      { timeout: WAIT_MS },
    );
    expect(told.hub?.["meeting-notes"]?.sparks).toEqual({ today: 0, week: 0 });
  });
});
