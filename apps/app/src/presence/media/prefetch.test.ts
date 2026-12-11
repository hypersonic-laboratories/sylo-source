import { describe, expect, test, vi } from "vitest";

vi.mock("expo-asset", () => ({ Asset: { fromModule: (n: number) => ({ uri: `asset-${n}` }) } }));
vi.mock("expo-image", () => ({ Image: { prefetch: () => Promise.resolve(true) } }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("./media", () => ({ stillOf: (species: string) => (species === "owl" ? null : species.length) }));
vi.mock("./names", () => ({ shotFor: () => ({ still: "idle", loop: null }) }));

const { stillAddresses } = await import("./prefetch");

describe("warming a page's stills", () => {
  test("one address per creature that has a still in that state; one without is left out", () => {
    expect(stillAddresses(["fox", "owl", "bear"], "idle", "light", (n) => `a${n}`)).toEqual(["a3", "a4"]);
  });
});
