// Notification previews have no setting: a device an earlier version left off is put back on, and one that is on is left alone.
import { beforeEach, describe, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => ({ phone: true, desktop: true as boolean | undefined, phoneWrites: [] as boolean[], desktopWrites: [] as boolean[] }));

vi.mock("../../../modules/sylo-notify/index.ts", () => ({
  // biome-ignore lint/style/useNamingConvention: the notification module's own export.
  SyloNotify: {
    previews: () => kept.phone,
    setPreviews: (on: boolean) => {
      kept.phoneWrites.push(on);
      kept.phone = on;
    },
  },
}));
vi.mock("../desktop/app.ts", () => ({
  readDesktopPreviews: async () => kept.desktop,
  setDesktopPreviews: async (on: boolean) => {
    kept.desktopWrites.push(on);
    return { ok: true as const, previews: on };
  },
}));

import { keepPreviewsOn } from "./previews.ts";

describe("keepPreviewsOn", () => {
  beforeEach(() => {
    kept.phone = true;
    kept.desktop = true;
    kept.phoneWrites = [];
    kept.desktopWrites = [];
  });

  it("puts a phone that an earlier version left off back on", async () => {
    kept.phone = false;
    await keepPreviewsOn(false);
    expect(kept.phoneWrites).toEqual([true]);
    expect(kept.phone).toBe(true);
  });

  it("writes nothing on a phone that is already on", async () => {
    await keepPreviewsOn(false);
    expect(kept.phoneWrites).toEqual([]);
  });

  it("does the same in the desktop app", async () => {
    kept.desktop = false;
    await keepPreviewsOn(true);
    expect(kept.desktopWrites).toEqual([true]);
  });

  it("writes nothing in a window with no app around it, or in an app that is already on", async () => {
    kept.desktop = undefined;
    await keepPreviewsOn(true);
    kept.desktop = true;
    await keepPreviewsOn(true);
    expect(kept.desktopWrites).toEqual([]);
  });
});
