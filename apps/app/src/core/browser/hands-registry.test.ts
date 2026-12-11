import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { HandsRegistry } from "./hands-registry.ts";

const key = (fill: number) => new Uint8Array(65).fill(fill);
const id = (fill: number) => new Uint8Array(32).fill(fill);

const host = (fill: number): string => encodeBase64url(id(fill));

describe("the hands grants this device made", () => {
  it("names the computer a host id names, among the live grants only, and survives a restart", async () => {
    const store = memoryStore();
    let now = 1000;
    const registry = new HandsRegistry(store, "hands", () => now);
    await registry.load();
    expect(registry.computerFor(host(1))).toBeUndefined();
    await registry.record({ id: id(1), label: "Work Mac", browser: key(7), exp: 5000 });
    expect(registry.computerFor(host(1))).toEqual({ label: "Work Mac", browser: key(7) });
    // A host id of no grant of this device's names no computer, whatever else it holds.
    expect(registry.computerFor(host(2))).toBeUndefined();
    // After a restart the record is read back from the store.
    const again = new HandsRegistry(store, "hands", () => now);
    await again.load();
    expect(again.computerFor(host(1))?.label).toBe("Work Mac");
    // Two computers are told apart by their host ids.
    await registry.record({ id: id(2), label: "Home Mac", browser: key(8), exp: 5000 });
    expect(registry.computerFor(host(1))?.label).toBe("Work Mac");
    expect(registry.computerFor(host(2))?.label).toBe("Home Mac");
    // An ended grant and an expired one leave.
    await registry.remove(id(2));
    expect(registry.computerFor(host(2))).toBeUndefined();
    now = 6000;
    expect(registry.computerFor(host(1))).toBeUndefined();
  });

  it("reads a record it cannot make sense of as none", async () => {
    const store = memoryStore();
    await store.set("hands", JSON.stringify([{ id: "x", label: "Mac", browser: "AAAA", exp: 9e15 }, "nonsense"]));
    const registry = new HandsRegistry(store, "hands", () => 0);
    await registry.load();
    expect(registry.computerFor(host(1))).toBeUndefined();
    await store.set("hands", "{not json");
    const broken = new HandsRegistry(store, "hands", () => 0);
    await broken.load();
    expect(broken.computerFor(host(1))).toBeUndefined();
  });
});
