// Where a phone writes the archive and how it hands it over, with the file system, the share sheet and the platform stood in for: the
// file written through one handle in chunks and read back from where it lies, the folder emptied, the sheet's answer on iOS and Android,
// and, through a whole export, the folder gone on every way out.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  os: "ios" as "ios" | "android",
  /** The files in the cache, by path. */
  disk: new Map<string, Uint8Array>(),
  writes: 0,
  /** Handles open now. */
  open: 0,
  share: { action: "sharedAction" as string, asked: [] as unknown[] },
  sharing: [] as unknown[],
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return fake.os;
    },
  },
  Share: {
    dismissedAction: "dismissedAction",
    share: async (content: unknown) => {
      fake.share.asked.push(content);
      return { action: fake.share.action };
    },
  },
}));
vi.mock("expo-sharing", () => ({ shareAsync: async (...args: unknown[]) => void fake.sharing.push(args) }));
vi.mock("expo-file-system", () => {
  const join = (parent: { uri: string } | string, name: string) => `${typeof parent === "string" ? parent : parent.uri}/${name}`;
  class Handle {
    offset = 0;
    readonly #path: string;
    #closed = false;
    constructor(path: string) {
      this.#path = path;
      fake.open += 1;
    }
    writeBytes(bytes: Uint8Array) {
      if (this.#closed) throw new Error("closed");
      fake.writes += 1;
      const now = fake.disk.get(this.#path) ?? new Uint8Array();
      const next = new Uint8Array(Math.max(now.length, this.offset + bytes.length));
      next.set(now);
      next.set(bytes, this.offset);
      fake.disk.set(this.#path, next);
      this.offset += bytes.length;
    }
    readBytes(length: number) {
      const bytes = (fake.disk.get(this.#path) ?? new Uint8Array()).slice(this.offset, this.offset + length);
      this.offset += bytes.length;
      return bytes;
    }
    close() {
      if (!this.#closed) fake.open -= 1;
      this.#closed = true;
    }
  }
  return {
    Paths: { cache: "file:///cache" },
    FileMode: { ReadWrite: "rw" },
    Directory: class {
      readonly uri: string;
      constructor(parent: string, name: string) {
        this.uri = join(parent, name);
      }
      get exists() {
        return [...fake.disk.keys()].some((path) => path.startsWith(`${this.uri}/`));
      }
      create() {}
      delete() {
        for (const path of [...fake.disk.keys()]) if (path.startsWith(`${this.uri}/`)) fake.disk.delete(path);
      }
    },
    File: class {
      readonly uri: string;
      constructor(parent: { uri: string }, name: string) {
        this.uri = join(parent, name);
      }
      create() {
        fake.disk.set(this.uri, new Uint8Array());
      }
      open() {
        return new Handle(this.uri);
      }
    },
  };
});

const { clearExports, exportFiles } = await import("./export-files");
const { ExportCore } = await import("../../../core/export/export-core");
const { account, backend, NOW, target, unzip } = await import("../../../core/export/test-export");

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const PATH = "file:///cache/account-export/Sylo export.zip";

beforeEach(() => {
  fake.disk.clear();
  fake.writes = 0;
  fake.open = 0;
  fake.os = "ios";
  fake.share = { action: "sharedAction", asked: [] };
  fake.sharing = [];
});

describe("the archive's file on a phone", () => {
  it("is written in chunks through one handle, and reads back from where each part lies", async () => {
    const file = await exportFiles.create("Sylo export.zip");
    await file.sink.append(utf8("hello "));
    await file.sink.append(utf8("world"));
    expect(fake.writes).toBe(0);
    expect(new TextDecoder().decode(await file.sink.read(6, 5))).toBe("world");
    await file.sink.append(new Uint8Array(300 * 1024));
    expect(fake.writes).toBe(2);
    await file.sink.append(utf8("!"));
    await file.close();
    const bytes = fake.disk.get(PATH) ?? new Uint8Array();
    expect(bytes.length).toBe(11 + 300 * 1024 + 1);
    expect(new TextDecoder().decode(bytes.slice(0, 11))).toBe("hello world");
    expect(bytes.at(-1)).toBe(33);
  });

  it("goes when the folder is emptied", async () => {
    const file = await exportFiles.create("Sylo export.zip");
    await file.sink.append(utf8("x"));
    await file.close();
    expect(fake.disk.has(PATH)).toBe(true);
    clearExports();
    expect(fake.disk.size).toBe(0);
  });

  it("closes a handle a cancel or a failure left open when the folder is emptied, and its unwritten chunk never reaches the disk", async () => {
    const file = await exportFiles.create("Sylo export.zip");
    await file.sink.append(utf8("plaintext still in the chunk"));
    expect(fake.open).toBe(1);
    clearExports();
    expect(fake.open).toBe(0);
    expect(fake.disk.size).toBe(0);
    // what the export does next with it fails, rather than writing the file anew
    await expect(file.sink.append(new Uint8Array(300 * 1024))).rejects.toThrow();
    await expect(file.close()).resolves.toBeUndefined();
    expect(fake.disk.size).toBe(0);
  });

  it("never lets Android's wait for an earlier export empty the folder under the next one", async () => {
    vi.useFakeTimers();
    try {
      exportFiles.clearLater();
      exportFiles.clear();
      const next = await exportFiles.create("Sylo export.zip");
      await next.sink.append(utf8("the next export"));
      vi.advanceTimersByTime(121_000);
      expect(fake.disk.has(PATH)).toBe(true);
      expect(fake.open).toBe(1);
      await next.close();
      expect(fake.disk.has(PATH)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is handed to the share sheet: shared or dismissed on iOS, offered on Android, where the folder goes a while later", async () => {
    const file = await exportFiles.create("Sylo export.zip");
    await file.close();
    expect(await exportFiles.handOver(file, "Sylo export.zip", "application/zip")).toBe("shared");
    expect(fake.share.asked).toEqual([{ url: PATH, title: "Sylo export.zip" }]);
    fake.share.action = "dismissedAction";
    expect(await exportFiles.handOver(file, "Sylo export.zip", "application/zip")).toBe("dismissed");
    fake.os = "android";
    expect(await exportFiles.handOver(file, "Sylo export.zip", "application/zip")).toBe("offered");
    expect(fake.sharing).toEqual([[PATH, { mimeType: "application/zip", dialogTitle: "Sylo export.zip" }]]);
    vi.useFakeTimers();
    try {
      exportFiles.clearLater();
      vi.advanceTimersByTime(119_000);
      expect(fake.disk.has(PATH)).toBe(true);
      vi.advanceTimersByTime(2_000);
      expect(fake.disk.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a whole export on a phone", () => {
  async function exported(how: { readonly os: "ios" | "android"; readonly action?: string; readonly failAt?: number; readonly cancel?: boolean }) {
    fake.os = how.os;
    fake.share.action = how.action ?? "sharedAction";
    const { seal, device } = await account();
    const records = Array.from({ length: 150 }, (_, index) =>
      seal("conversation", "message", `s-${index + 1}`, {
        v: 1,
        store: "s",
        seq: index + 1,
        at: NOW,
        from: "person",
        text: `line ${index + 1}`,
        clientMessageId: "c",
      }),
    );
    const served = backend(records);
    if (how.failAt !== undefined) served.failAt = how.failAt;
    let handed: Uint8Array | undefined;
    const looked = {
      ...exportFiles,
      handOver: async (...args: Parameters<typeof exportFiles.handOver>) => {
        handed = fake.disk.get("file:///cache/account-export/Sylo export 2026-10-14.zip");
        return exportFiles.handOver(...args);
      },
    };
    const watched = new ExportCore(looked, () => NOW);
    if (how.cancel === true) watched.subscribe(() => watched.getState().status === "packing" && watched.cancel());
    await watched.start({ source: { device: async () => device, target: target(served) }, madeOn: { platform: how.os, words: "a phone" } });
    return { state: watched.getState(), handed };
  }

  it("hands over a whole archive, and leaves nothing in the cache once the sheet closes", async () => {
    const { state, handed } = await exported({ os: "ios" });
    expect(state).toMatchObject({ status: "done", how: "shared" });
    expect(unzip(handed ?? new Uint8Array()).get("conversation/main.md")).toContain("line 150");
    expect(fake.disk.size).toBe(0);
  });

  it("leaves nothing once the sheet is dismissed, the export is cancelled, or fails", async () => {
    expect((await exported({ os: "ios", action: "dismissedAction" })).state).toMatchObject({ status: "done", how: "dismissed" });
    expect(fake.disk.size).toBe(0);
    expect((await exported({ os: "ios", cancel: true })).state).toEqual({ status: "cancelled" });
    expect(fake.disk.size).toBe(0);
    expect((await exported({ os: "ios", failAt: 3 })).state).toMatchObject({ status: "failed" });
    expect(fake.disk.size).toBe(0);
  });

  it("on Android, keeps the file only while the app picked may still read it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const { state } = await exported({ os: "android" });
      expect(state).toMatchObject({ status: "done", how: "offered" });
      expect(fake.disk.size).toBe(1);
      vi.advanceTimersByTime(120_000);
      expect(fake.disk.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
