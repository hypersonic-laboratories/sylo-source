// What Code keeps in the settings store lies under `sylo.code.*`; a build before the rename left `sylo.remote.*`, which is read once and moved.
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("@/state/storage", () => ({
  kv: { getString: (k: string) => store.get(k), set: (k: string, v: string) => void store.set(k, v), remove: (k: string) => void store.delete(k) },
}));

import { readMoved } from "./kv-moved";

beforeEach(() => store.clear());

describe("a settings key that moved from remote to code", () => {
  it("reads the old key, writes it under the new one and removes the old one", () => {
    store.set("sylo.remote.starting", '{"folder":"~/a"}');
    expect(readMoved("sylo.code.starting", "sylo.remote.starting")).toBe('{"folder":"~/a"}');
    expect(store.get("sylo.code.starting")).toBe('{"folder":"~/a"}');
    expect(store.has("sylo.remote.starting")).toBe(false);
    expect(readMoved("sylo.code.starting", "sylo.remote.starting")).toBe('{"folder":"~/a"}');
  });

  it("keeps the new key over a left-over old one, and drops the old one", () => {
    store.set("sylo.remote.sessionRail", "0");
    store.set("sylo.code.sessionRail", "1");
    expect(readMoved("sylo.code.sessionRail", "sylo.remote.sessionRail")).toBe("1");
    expect(store.has("sylo.remote.sessionRail")).toBe(false);
  });

  it("is undefined when neither was ever set", () => {
    expect(readMoved("sylo.code.settings", "sylo.remote.settings")).toBeUndefined();
  });
});
