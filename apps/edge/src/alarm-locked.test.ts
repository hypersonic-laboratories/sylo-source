// The alarm's passes when a pass finds the store locked, end to end in workerd: a lock on one scope the keys don't cover leaves the later passes
// to run, while no keys left at all, or an instance the runtime reset, stops them.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CleanupDesk } from "./cleanup-desk.ts";
import { IdeasDesk } from "./ideas.ts";
import { KnowHowDesk } from "./know-how-desk.ts";
import { RejudgeDesk } from "./rejudge-desk.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs an alarm in which the first pass after the feed throws `error`; says which of the passes after it ran. */
async function alarmAfter(error: () => Error, keysGone: boolean): Promise<readonly string[]> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const name = person.name;
  const device = await connect(name);
  const frames: ServerFrame[] = await device.open();
  const welcome = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  const ran: string[] = [];
  vi.spyOn(IdeasDesk.prototype, "alarm").mockImplementation(async () => {
    if (keysGone) {
      vi.spyOn(SyloKeys.prototype, "conversation").mockReturnValue(undefined);
    }
    throw error();
  });
  vi.spyOn(RejudgeDesk.prototype, "alarm").mockImplementation(async () => void ran.push("rejudge"));
  vi.spyOn(CleanupDesk.prototype, "alarm").mockImplementation(async () => void ran.push("cleanup"));
  vi.spyOn(KnowHowDesk.prototype, "alarm").mockImplementation(async () => void ran.push("know-how"));
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  await runDurableObjectAlarm(syloStub(env, name));
  return ran;
}

describe("an alarm whose pass finds the store locked", () => {
  it("runs the passes after it when the lock is on a scope the keys don't cover", { timeout: 30_000 }, async () => {
    expect(await alarmAfter(() => new SealedStoreLocked(), false)).toEqual(["rejudge", "cleanup", "know-how"]);
  });

  it("stops the passes after it when no keys are left", { timeout: 30_000 }, async () => {
    expect(await alarmAfter(() => new SealedStoreLocked(), true)).toEqual([]);
  });

  it("stops the passes after it when the runtime reset the object", { timeout: 30_000 }, async () => {
    const reset = () => Object.assign(new Error("reset"), { durableObjectReset: true });
    expect(await alarmAfter(reset, false)).toEqual([]);
  });
});
