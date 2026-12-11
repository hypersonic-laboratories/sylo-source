// The creatures a phone's notification has a portrait for are the creatures the app draws.
import { describe, expect, it, vi } from "vitest";

vi.mock("../../modules/sylo-notify/index.ts", () => ({ SyloNotify: null }));

import { NOTICE_CREATURES } from "../core/notifications/notice-look.ts";
import { SPECIES } from "../presence/rig/species.ts";

describe("NOTICE_CREATURES", () => {
  it("is the app's creatures", () => {
    expect([...NOTICE_CREATURES].sort()).toEqual(SPECIES.map((each) => each.id).sort());
  });
});
