import { describe, expect, it } from "vitest";
import { GIVE_UP_AFTER_MS, type JsUpdatePorts, JsUpdates } from "./js-updates-core.ts";
import { CHECK_EVERY_MS } from "./manifest.ts";

const START = 1_000_000;

/** A phone whose expo-updates launched at START and checked cleanly; each part of it can be changed. */
function device(overrides: Partial<JsUpdatePorts> = {}) {
  const calls = { check: 0, fetch: 0, slept: [] as number[] };
  const native = { checkedAt: START as number | undefined, failed: false, working: false };
  let clock = START;
  let found = true;
  let failChecks = 0;
  let pending = false;
  let active = true;
  const ports: JsUpdatePorts = {
    enabled: true,
    check: async () => {
      calls.check += 1;
      if (failChecks > 0) {
        failChecks -= 1;
        throw new Error("offline");
      }
      return found;
    },
    fetch: async () => {
      calls.fetch += 1;
    },
    pending: () => pending,
    native: () => ({ ...native }),
    active: () => active,
    sleep: async (ms) => {
      calls.slept.push(ms);
      clock += ms;
    },
    now: () => clock,
    ...overrides,
  };
  return {
    calls,
    native,
    updates: new JsUpdates(ports),
    advance: (ms: number) => {
      clock += ms;
    },
    setFound: (value: boolean) => {
      found = value;
    },
    failNext: (count: number) => {
      failChecks = count;
    },
    setPending: (value: boolean) => {
      pending = value;
    },
    setActive: (value: boolean) => {
      active = value;
    },
  };
}

describe("JsUpdates", () => {
  it("does not ask again right after the launch's own check", async () => {
    const d = device();
    d.advance(60_000);
    await d.updates.foreground();
    expect(d.calls.check).toBe(0);
  });

  it("asks when the app comes to the front ten minutes after the last check, and downloads what it finds", async () => {
    const d = device();
    d.advance(CHECK_EVERY_MS);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 1, fetch: 1 });
  });

  it("downloads nothing when nothing newer is published, and waits ten minutes before asking again", async () => {
    const d = device();
    d.setFound(false);
    d.advance(CHECK_EVERY_MS);
    await d.updates.foreground();
    d.advance(CHECK_EVERY_MS - 1);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 1, fetch: 0 });
  });

  it("stops asking once an update is downloaded: the next launch runs it", async () => {
    const d = device();
    d.advance(CHECK_EVERY_MS);
    await d.updates.foreground();
    d.advance(CHECK_EVERY_MS * 2);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 1, fetch: 1 });
  });

  it("asks for nothing when an earlier run's download still waits for the next launch", async () => {
    const d = device();
    d.setPending(true);
    d.advance(CHECK_EVERY_MS);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 0, fetch: 0 });
  });

  it("does nothing in a build that takes no updates", async () => {
    const d = device({ enabled: false });
    d.advance(CHECK_EVERY_MS * 4);
    await d.updates.foreground();
    expect(d.calls.check).toBe(0);
  });
});

describe("JsUpdates when the app is switched away from mid-download", () => {
  it("asks again at the first return to the front when the launch's own check ended in an error, without waiting ten minutes", async () => {
    const d = device();
    d.native.failed = true;
    d.advance(5_000);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 1, fetch: 1 });
  });

  it("asks at the first return to the front when the launch's own check never finished", async () => {
    const d = device();
    d.native.checkedAt = undefined;
    d.advance(5_000);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 1, fetch: 1 });
  });

  it("leaves it to expo-updates while its own check or download is running", async () => {
    const d = device();
    d.native.checkedAt = undefined;
    d.native.working = true;
    await d.updates.foreground();
    expect(d.calls.check).toBe(0);
  });

  it("tries again twice, 20 and 90 seconds on, when the attempt fails with the app in front, and the second try downloads", async () => {
    const d = device();
    d.failNext(1);
    d.advance(CHECK_EVERY_MS);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 2, fetch: 1, slept: [20_000] });
  });

  it("gives up after two retries and leaves it to the next foreground", async () => {
    const d = device();
    d.failNext(3);
    d.advance(CHECK_EVERY_MS);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 3, fetch: 0, slept: [20_000, 90_000] });
    d.failNext(0);
    d.advance(1_000);
    await d.updates.foreground();
    expect(d.calls).toMatchObject({ check: 4, fetch: 1 });
  });

  it("does not retry once the app has gone to the background again", async () => {
    const d = device({
      sleep: async () => {
        d.setActive(false);
      },
    });
    d.failNext(5);
    d.advance(CHECK_EVERY_MS);
    await d.updates.foreground();
    expect(d.calls.check).toBe(1);
  });

  it("waits on an attempt that is running, and starts a fresh one when it never answered", async () => {
    let release: () => void = () => undefined;
    let first = true;
    const d = device({
      check: async () => {
        if (first) {
          first = false;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return true;
      },
    });
    d.advance(CHECK_EVERY_MS);
    const stuck = d.updates.foreground();
    d.advance(GIVE_UP_AFTER_MS - 1);
    await d.updates.foreground();
    expect(d.calls.fetch).toBe(0);
    d.advance(2);
    await d.updates.foreground();
    expect(d.calls.fetch).toBe(1);
    release();
    await stuck;
    expect(d.calls.fetch).toBe(1);
  });
});
