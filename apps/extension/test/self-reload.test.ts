// A build kept current on disk reloads itself when the build file's id is not its own, and not while Sylo is working in the person's Chrome.
import { describe, expect, it, vi } from "vitest";
import { buildIdOf, isUnpacked, SelfReload } from "../src/self-reload.ts";

const OLD = "a".repeat(24);
const NEW = "b".repeat(24);

function make(disk: () => Promise<unknown>, busy: () => boolean = () => false) {
  const reload = vi.fn();
  const log = vi.fn();
  return { reload, log, self: new SelfReload({ id: OLD, read: disk, reload, busy, log }) };
}

describe("self reload", () => {
  it("reloads once the build file names another build", async () => {
    const { self, reload } = make(async () => ({ id: NEW }));
    expect(await self.check()).toBe("reloaded");
    expect(reload).toHaveBeenCalledTimes(1);
    // A second ring before the worker is gone does not reload again.
    await self.check();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("leaves a worker alone when the build file names its own build", async () => {
    const { self, reload } = make(async () => ({ id: OLD }));
    expect(await self.check()).toBe("same");
    expect(reload).not.toHaveBeenCalled();
  });

  it("waits while Sylo is working, and reloads at the first look after it stops", async () => {
    let working = true;
    const { self, reload, log } = make(
      async () => ({ id: NEW }),
      () => working,
    );
    expect(await self.check()).toBe("busy");
    expect(reload).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("box.chrome", { selfReload: "deferred" });
    working = false;
    expect(await self.check()).toBe("reloaded");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // A task that waits on the person for an hour holds its window the whole time, and a reload closes it: the wait has no end while the task holds a window.
  it("waits for Sylo to stop working however long that takes, and reloads at the first look after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_000);
      let working = true;
      const reload = vi.fn();
      const log = vi.fn();
      const self = new SelfReload({ id: OLD, read: async () => ({ id: NEW }), reload, busy: () => working, log });
      for (const hours of [0, 0.5, 1, 6, 24, 24 * 7]) {
        vi.setSystemTime(1_000 + hours * 60 * 60_000);
        expect(await self.check(), `after ${hours} h`).toBe("busy");
      }
      expect(reload).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalledWith("box.chrome", expect.objectContaining({ selfReload: "reloading" }));
      working = false;
      expect(await self.check()).toBe("reloaded");
      expect(reload).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenLastCalledWith("box.chrome", { selfReload: "reloading", from: OLD, to: NEW });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing when the build file can't be read or isn't one (mid-swap, missing, damaged)", async () => {
    for (const disk of [
      async () => undefined,
      async () => Promise.reject(new Error("net::ERR_FILE_NOT_FOUND")),
      async () => ({}),
      async () => ({ id: "../x" }),
      async () => "text",
    ]) {
      const { self, reload } = make(disk);
      expect(await self.check()).toBe("unreadable");
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it("reads only a hex id from the build file", () => {
    expect(buildIdOf({ id: NEW, commit: "x" })).toBe(NEW);
    expect(buildIdOf({ id: "NOT-HEX" })).toBeUndefined();
    expect(buildIdOf(null)).toBeUndefined();
  });

  it("takes a copy the Web Store installed (its manifest names an update address) for one that never reloads itself", () => {
    expect(isUnpacked({})).toBe(true);
    expect(isUnpacked({ update_url: "https://clients2.google.com/service/update2/crx" })).toBe(false);
  });
});
