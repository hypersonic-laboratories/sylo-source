// Which custody a build gets: none in a browser tab (the web's Locked is the key page's), the window's commands in the desktop app, whose check is the presence key's.
import { afterEach, describe, expect, it, vi } from "vitest";
import { platformLockCustody } from "./lock-custody-platform";

afterEach(() => {
  vi.unstubAllGlobals();
});

const device = { presenceAlias: () => "sylo.t.passcode", locksWithCheck: () => ({ ok: true as const }) };

describe("the custody a platform gets", () => {
  it("is none in a browser tab, so no host is registered there", () => {
    expect(platformLockCustody(device)).toBeUndefined();
  });

  it("is the window's commands under the device's presence key in the desktop app", async () => {
    const invoked: string[] = [];
    vi.stubGlobal("__TAURI_INTERNALS__", {
      invoke: async (command: string) => {
        invoked.push(command);
        return { ok: true, bytes: [1, 2] };
      },
    });
    vi.stubGlobal("XMLHttpRequest", function Request() {});
    vi.stubGlobal("location", { protocol: "sylo:" });
    const where = platformLockCustody(device);
    expect(where?.platform).toBe("desktop");
    expect(await where?.custody?.open("Open")).toEqual({ ok: true, bytes: new Uint8Array([1, 2]) });
    expect(invoked).toEqual(["lock_open"]);
  });
});
