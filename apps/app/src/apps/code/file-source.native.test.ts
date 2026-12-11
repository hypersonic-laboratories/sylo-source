// A copy of a fetched file on a phone is the person's file, unmasked: it lives in a folder of its own, goes with the file, and a copy a kill left behind
// goes the next time Remote opens.
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, Uint8Array | "dir">());

vi.mock("expo-file-system", () => {
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    get exists() {
      return disk.has(this.uri);
    }
    create() {
      disk.set(this.uri, "dir");
    }
    delete() {
      for (const key of [...disk.keys()]) if (key === this.uri || key.startsWith(`${this.uri}/`)) disk.delete(key);
    }
  }
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    create() {
      disk.set(this.uri, new Uint8Array());
    }
    write(bytes: Uint8Array) {
      disk.set(this.uri, bytes);
    }
    delete() {
      disk.delete(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: { uri: "cache" } } };
});

describe("a fetched file held on a phone", () => {
  beforeEach(() => {
    disk.clear();
    vi.resetModules();
  });

  it("is in a folder of its own and goes with the file", async () => {
    const { hold } = await import("./file-source.native");
    const held = await hold(new Uint8Array([1, 2, 3]), "a b/../notes.md", "text/markdown");
    expect([...disk.keys()].filter((key) => key !== "cache/remote-files")).toEqual([held.uri]);
    expect(held.uri.startsWith("cache/remote-files/")).toBe(true);
    expect(held.uri.split("/")).toHaveLength(3); // the host's name never makes a path
    held.release();
    expect([...disk.keys()]).toEqual(["cache/remote-files"]);
  });

  it("lets go of a copy an earlier launch left behind before it writes the first", async () => {
    disk.set("cache/remote-files", "dir");
    disk.set("cache/remote-files/7-old-shot.png", new Uint8Array([9]));
    const { hold } = await import("./file-source.native");
    const held = await hold(new Uint8Array([1]), "shot.png", "image/png");
    expect([...disk.keys()].sort()).toEqual(["cache/remote-files", held.uri].sort());
  });

  it("sweeps everything when asked", async () => {
    const { hold, sweepHeld } = await import("./file-source.native");
    await hold(new Uint8Array([1]), "a.pdf", "application/pdf");
    sweepHeld();
    expect(disk.size).toBe(0);
  });
});
