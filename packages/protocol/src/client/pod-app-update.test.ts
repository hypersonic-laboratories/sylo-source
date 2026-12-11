// An update of an app from the Hub that waits for the person's OK (client protocol rule 1087, capability `pod_app_update`): the item carries it only to a connection that said the
// capability, its adds are bounded and plain, and an item with none reads as before.
import { describe, expect, it } from "vitest";
import { CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import type { BundlesFrame } from "./frames.ts";
import { MAX_UPDATE_ADDS, podItemSchema } from "./pod-bundles.ts";

const item = {
  id: "usage",
  kind: "app",
  title: "Usage",
  subtitle: "Limits",
  source: "hub",
  label: "From the Hub",
  version: 1,
  hash: "a".repeat(64),
  outside: true,
} as const;
const frame = (update?: unknown): BundlesFrame => ({ type: "bundles", on: true, items: [{ ...item, ...(update === undefined ? {} : { update }) } as never] });
const waiting = { version: 2, adds: [{ kind: "reach", what: "https://example.org" }] };
const itemOf = (text: string) => {
  const decoded = decodeServerFrame(text);
  if (!decoded.ok || decoded.frame.type !== "bundles") {
    throw new Error("not a bundles frame");
  }
  return decoded.frame.items[0];
};

describe("a waiting update on a pod item (capability pod_app_update)", () => {
  it("is a named capability with no minor", () => {
    const named: { readonly what?: string; readonly minor?: number } = CAPS.pod_app_update;
    expect(named.minor).toBeUndefined();
    expect(named.what).toMatch(/update/u);
  });

  it("is sent to a connection that said the capability and to none other", () => {
    const told = encodeServerFrame(frame(waiting), { minor: CAPS_MINOR, caps: new Set(["pod_bundles", "pod_app_update"]) });
    expect(itemOf(told)).toMatchObject({ update: waiting });
    const without = encodeServerFrame(frame(waiting), { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) });
    expect(itemOf(without)).not.toHaveProperty("update");
    expect(itemOf(without)).toMatchObject({ id: "usage", version: 1 });
  });

  it("is read only with one to MAX_UPDATE_ADDS plain adds, each of a known kind", () => {
    const reads = (update: unknown): boolean => podItemSchema.safeParse({ ...item, update }).success;
    expect(reads(waiting)).toBe(true);
    expect(reads({ version: 2, adds: [] })).toBe(false);
    expect(reads({ version: 0, adds: waiting.adds })).toBe(false);
    expect(reads({ version: 2, adds: [{ kind: "other", what: "x" }] })).toBe(false);
    expect(reads({ version: 2, adds: [{ kind: "use", what: "bad \ud800 text" }] })).toBe(false);
    expect(reads({ version: 2, adds: Array.from({ length: MAX_UPDATE_ADDS + 1 }, (_, at) => ({ kind: "use", what: `c${at}` })) })).toBe(false);
    expect(reads({ version: 2, adds: waiting.adds, more: true })).toBe(false);
  });
});
