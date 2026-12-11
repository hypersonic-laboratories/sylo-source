// `restart` (src/test-package.ts) ends an object's instance as a deploy does, with no alarm of its own left to come: a test that restarts its
// object must not hear that object's alarm in the test after it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sylo, syloStub } from "./sylo.ts";
import { restart } from "./test-package.ts";

/** How long after `restart` an alarm kept in the object's storage would have come due and run. */
const ALARM_IN_MS = 300;
const WAIT_MS = 1500;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("restart", () => {
  it("leaves the object no alarm that was already kept in its storage, which would run in a later test", async () => {
    const name = `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`;
    const stub = syloStub(env, name);
    // An alarm a running object had written out before the test ended it, as an object with work to do has.
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + ALARM_IN_MS);
      await state.storage.sync();
    });
    const alarms = vi.spyOn(Sylo.prototype, "alarm");
    await restart(stub);
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    expect(alarms).not.toHaveBeenCalled();
  });
});
