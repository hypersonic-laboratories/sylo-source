// A store copy asks Chrome for a newer version soon and often enough, never faster than Chrome lets it, and takes the new version when Sylo is not working.
import { describe, expect, it, vi } from "vitest";
import { IDLE_LIMIT_MS, IDLE_LOOK_MS, type Kept, keptOf, MIN_ASK_MS, StoreUpdate, THROTTLED_WAIT_MS } from "../src/store-update.ts";

function make(status: string | Error = "no_update", busy: () => boolean = () => false) {
  let clock = 1_000_000;
  let kept: Kept | undefined;
  const reload = vi.fn();
  const log = vi.fn();
  const check = vi.fn(async () => {
    if (status instanceof Error) {
      throw status;
    }
    return { status };
  });
  const waits: number[] = [];
  const self = new StoreUpdate({
    check,
    reload,
    busy,
    now: () => clock,
    wait: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    read: async () => kept,
    write: async (next) => {
      kept = next;
    },
    log,
  });
  const tick = (ms: number): void => {
    clock += ms;
  };
  return { self, check, reload, log, waits, tick, kept: () => kept };
}

describe("store update: asking Chrome", () => {
  it("asks on the first reason and not again within the minimum gap", async () => {
    const { self, check, tick } = make();
    expect(await self.ask("start")).toBe("asked");
    expect(await self.ask("connected")).toBe("too_soon");
    expect(check).toHaveBeenCalledTimes(1);
    tick(MIN_ASK_MS);
    expect(await self.ask("connected")).toBe("asked");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("backs off for longer once Chrome says throttled", async () => {
    const { self, check, tick } = make("throttled");
    expect(await self.ask("start")).toBe("throttled");
    tick(MIN_ASK_MS);
    expect(await self.ask("wake")).toBe("too_soon");
    tick(THROTTLED_WAIT_MS - MIN_ASK_MS);
    expect(await self.ask("wake")).toBe("throttled");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("treats a check that fails as a try used, and never rejects", async () => {
    const { self, check, tick } = make(new Error("update check failed"));
    expect(await self.ask("start")).toBe("failed");
    expect(await self.ask("connected")).toBe("too_soon");
    tick(MIN_ASK_MS);
    expect(await self.ask("connected")).toBe("failed");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("asks once when two reasons come together", async () => {
    const { self, check } = make();
    await Promise.all([self.ask("start"), self.ask("connected")]);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("does not ask while a newer version is already on its way in", async () => {
    const { self, check } = make();
    await self.available("0.1.3");
    expect(await self.ask("wake")).toBe("pending");
    expect(check).not.toHaveBeenCalled();
  });

  it("remembers only well-formed kept times", () => {
    expect(keptOf({ at: 1, until: 2 })).toEqual({ at: 1, until: 2 });
    for (const bad of [undefined, null, "x", {}, { at: "1", until: 2 }, { at: 1, until: Number.NaN }]) {
      expect(keptOf(bad)).toBeUndefined();
    }
  });
});

describe("store update: taking the new version", () => {
  it("reloads at once when Sylo is not working", async () => {
    const { self, reload, waits } = make();
    await self.available("0.1.3");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
  });

  it("waits while Sylo is working and reloads at the first look after it stops", async () => {
    let looks = 0;
    const { self, reload, waits, log } = make("no_update", () => ++looks <= 3);
    await self.available("0.1.3");
    expect(waits).toEqual([IDLE_LOOK_MS, IDLE_LOOK_MS, IDLE_LOOK_MS]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("box.chrome", { storeUpdate: "deferred", version: "0.1.3" });
  });

  it("reloads anyway once the limit has passed, however long Sylo keeps working", async () => {
    const { self, reload, waits } = make("no_update", () => true);
    await self.available();
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(IDLE_LIMIT_MS);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThan(IDLE_LIMIT_MS + IDLE_LOOK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads once for two announcements", async () => {
    const { self, reload } = make();
    await Promise.all([self.available("0.1.3"), self.available("0.1.3")]);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
