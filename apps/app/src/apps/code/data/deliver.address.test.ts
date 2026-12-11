/** `deliver` never writes a frame for an address the caller did not give: an empty computer, or a cache id where the session goes. */
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { deliver } from "./deliver";
import type { Transport } from "./transport";

const spy = () => {
  const send = vi.fn(async () => ({ state: "written" as const }));
  const start = vi.fn(async () => ({ state: "written" as const }));
  return { send, start, transport: { send, start } as unknown as Transport };
};
const entry = { key: "k", text: "x" };

describe("deliver refuses an address nobody gave", () => {
  it("an empty computer never reaches the transport", async () => {
    const { send, start, transport } = spy();
    const a = await deliver({ target: { hostId: "", session: "s1" }, born: true, transport }, entry, "plain");
    expect(a.state).not.toBe("written");
    expect(send).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it("a cache id in place of the session never reaches the transport", async () => {
    const { send, transport } = spy();
    const a = await deliver({ target: { hostId: "h1", session: "h1.s1" }, born: true, transport }, entry, "plain");
    expect(a.state).not.toBe("written");
    expect(send).not.toHaveBeenCalled();
  });
  it("a real address goes", async () => {
    const { send, transport } = spy();
    await deliver({ target: { hostId: "h1", session: "s1" }, born: true, transport }, entry, "plain");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
