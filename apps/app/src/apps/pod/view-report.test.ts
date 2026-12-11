import { describe, expect, it } from "vitest";
import { createBridge } from "@/features/apps-host/bridge";
import { WIRE } from "@/features/apps-host/wire";
import { readViewReport, showsStrip, tellsPod } from "./view-report";

describe("what an app's screen reports", () => {
  it("keeps a fixed kind and a short plain message, and turns anything else into an exception", () => {
    expect(readViewReport({ kind: "rejection", message: "  a\n  b  " })).toEqual({ kind: "rejection", message: "a b" });
    expect(readViewReport({ kind: "<script>", message: 5 })).toEqual({ kind: "exception", message: "" });
    expect(readViewReport("x")).toEqual({ kind: "exception", message: "" });
    expect(readViewReport({ message: "x".repeat(500) }).message).toHaveLength(200);
  });

  it("tells the pod of a stall only when the app declares something to wait on, and draws no strip for it", () => {
    const stalled = readViewReport({ kind: "stalled" });
    expect(tellsPod(stalled, false)).toBe(false);
    expect(tellsPod(stalled, true)).toBe(true);
    expect(showsStrip(stalled)).toBe(false);
    expect(showsStrip(readViewReport({ kind: "exception" }))).toBe(true);
  });

  it("reaches the host from an app with no capability at all", async () => {
    const seen: unknown[] = [];
    const bridge = createBridge({
      manifest: { capabilities: [], tables: {} } as never,
      handlers: { "view.report": (args) => void seen.push(args) },
    });
    const reply = await bridge.receive(`${WIRE.call}${JSON.stringify({ id: "r1", method: "view.report", args: { kind: "exception", message: "boom" } })}`);
    expect(reply).toMatchObject({ id: "r1", ok: true });
    expect(seen).toEqual([{ kind: "exception", message: "boom" }]);
  });
});
