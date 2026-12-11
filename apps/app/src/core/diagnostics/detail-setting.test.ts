// "Include error text": off until the person turns it on, kept per device, and told to whoever listens.
import { describe, expect, it, vi } from "vitest";
import { DetailSetting } from "./detail-setting.ts";
import type { FlagStore } from "./local-store.ts";

function memory(kept?: boolean): FlagStore & { kept: boolean | undefined } {
  const store = {
    kept,
    read: () => store.kept,
    write: (on: boolean) => {
      store.kept = on;
    },
  };
  return store;
}

describe("DetailSetting", () => {
  it("is off with nothing kept, and with nowhere to keep it", () => {
    const setting = new DetailSetting();
    expect(setting.get()).toBe(false);
    setting.attach(memory());
    expect(setting.get()).toBe(false);
    setting.attach(undefined);
    expect(setting.get()).toBe(false);
  });

  it("is on only when this device kept a yes", () => {
    const setting = new DetailSetting();
    setting.attach(memory(true));
    expect(setting.get()).toBe(true);
  });

  it("keeps a change and tells its listeners once", () => {
    const store = memory();
    const setting = new DetailSetting();
    setting.attach(store);
    const heard = vi.fn();
    setting.subscribe(heard);
    setting.set(true);
    setting.set(true);
    expect(setting.get()).toBe(true);
    expect(store.kept).toBe(true);
    expect(heard).toHaveBeenCalledOnce();
    setting.set(false);
    expect(store.kept).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("carries on when the store refuses", () => {
    const setting = new DetailSetting();
    setting.attach({
      read: () => {
        throw new Error("blocked");
      },
      write: () => {
        throw new Error("full");
      },
    });
    expect(() => setting.set(true)).not.toThrow();
    expect(setting.get()).toBe(true);
  });
});
