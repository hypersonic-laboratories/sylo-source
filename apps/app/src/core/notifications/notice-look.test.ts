// The look the notification module is told: a creature by its id, anything the module has no portrait for as "".
import { beforeEach, describe, expect, it, vi } from "vitest";

const told = vi.hoisted(() => ({ looks: [] as string[] }));

vi.mock("../../../modules/sylo-notify/index.ts", () => ({
  // biome-ignore lint/style/useNamingConvention: the notification module's own export.
  SyloNotify: { setLook: (look: string) => told.looks.push(look) },
}));

import { keepNoticeLook, noticeLookOf } from "./notice-look.ts";

describe("noticeLookOf", () => {
  it("is the creature's id for a creature", () => {
    expect(noticeLookOf("fox")).toBe("fox");
    expect(noticeLookOf("owl")).toBe("owl");
  });

  it("is empty for a shape bot, and for a look a newer app gave, whose portraits the phone does not have", () => {
    expect(noticeLookOf("star")).toBe("");
    expect(noticeLookOf("dragon")).toBe("");
    expect(noticeLookOf("")).toBe("");
  });
});

describe("keepNoticeLook", () => {
  beforeEach(() => {
    told.looks = [];
  });

  it("tells the module the look", () => {
    keepNoticeLook("bear");
    keepNoticeLook("star");
    expect(told.looks).toEqual(["bear", ""]);
  });
});
