// A view that has shown no picture after STUCK_CONNECT_MS is not left on "Connecting": its timer is shorter than the slow words' and starts over on a new ask.
import { describe, expect, it } from "vitest";

import { SLOW_CONNECT_MS, STUCK_CONNECT_MS, slowIn } from "./use-slow";

describe("the stuck-connect limit", () => {
  it("comes well before the slow words and counts from the first wait", () => {
    expect(STUCK_CONNECT_MS).toBeLessThan(SLOW_CONNECT_MS);
    expect(slowIn(0, 3_000, STUCK_CONNECT_MS)).toBe(STUCK_CONNECT_MS - 3_000);
    expect(slowIn(0, STUCK_CONNECT_MS + 1, STUCK_CONNECT_MS)).toBe(0);
  });
});

describe("the full view's stage", () => {
  it("gives up on a first picture after the same limit and offers Watch again", () => {
    // the app's tests have no Node types: the few calls this one makes, typed here
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
    const source = fs.readFileSync(url.fileURLToPath(new URL("../takeover/TakeoverStage.tsx", import.meta.url)), "utf8");
    expect(source).toMatch(/useSlowConnect\(waitNow === "connecting", isLive\(state, played\), STUCK_CONNECT_MS, attempt\)/);
    expect(source).toMatch(/stuck\s+\? STUCK_CONNECT_TEXT\(\)\s+: unavailableText\(state\)/);
  });
});
