import { describe, expect, it } from "vitest";

// app.config.ts sits outside the app's TypeScript project (Expo reads it as it is), so the test loads it by a path tsc doesn't follow.
const CONFIG = "../../../app.config.ts";
const { ownerOf } = (await import(CONFIG)) as {
  ownerOf: (variant: string | undefined, name: string | undefined) => { id: string; name: string; scheme: string } | undefined;
};

describe("a person's own build", () => {
  it("has its own id, name and scheme beside staging Sylo and the staging Sylo Dev build", () => {
    expect(ownerOf("owner", "jack")).toEqual({ id: "im.sylo.app.jack", name: "Sylo Jack", scheme: "sylo-jack" });
    expect(ownerOf("owner", "ada")?.id).toBe("im.sylo.app.ada");
    expect(ownerOf("owner", "jack")?.id).not.toBe("im.sylo.app.dev");
  });

  it("is none for another variant, no name or a name that is not a plain label", () => {
    expect(ownerOf("dev", "jack")).toBeUndefined();
    expect(ownerOf(undefined, "jack")).toBeUndefined();
    expect(ownerOf("owner", undefined)).toBeUndefined();
    for (const bad of ["", "J", "Jack", "ja-ck", "dev.x", "x".repeat(22)]) {
      expect(ownerOf("owner", bad), bad).toBeUndefined();
    }
  });
});
