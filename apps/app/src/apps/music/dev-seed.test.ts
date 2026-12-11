import { describe, expect, it, vi } from "vitest";

vi.mock("@/api/config", () => ({ MOCK: false }));
vi.mock("react", () => ({ useEffect: (run: () => void) => run() }));

describe("the Music dev seed", () => {
  it("does nothing when the build is not the sample-data build", async () => {
    const { seededLimit, seededRemote, useMusicDevSeed } = await import("./dev-seed");
    const { useMusic } = await import("./data/store");
    expect(seededLimit("music-limit-takes_day")).toBeUndefined();
    expect(seededRemote("music-remote")).toBe(false);
    useMusicDevSeed("music-limit-sparks_week");
    useMusicDevSeed("music-no_keys");
    expect(useMusic.getState().status).toBe("idle");
    expect(useMusic.getState().jobs).toEqual({});
  });
});
