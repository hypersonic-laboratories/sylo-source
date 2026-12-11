// The file chooser for an import, run file by file: what it hands back, what it reads, and that the copy the system made is gone after
// every one of them. The system's chooser, the file system and the platform are stood in for; the reading is the real one.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Asset = { uri: string; name?: string; mimeType?: string; size?: number; file?: { size: number; text: () => Promise<string> } };

const fake = vi.hoisted(() => ({
  os: "ios" as "ios" | "android" | "web",
  /** What the copy in the app's cache holds, and how the file system behaves over it. */
  disk: {
    bytes: new Uint8Array() as Uint8Array,
    size: undefined as number | undefined,
    exists: true,
    readFails: false,
    deleteFails: false,
    opened: [] as string[],
    read: 0,
    deleted: [] as string[],
  },
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return fake.os;
    },
  },
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => ({}) }));
vi.mock("expo-file-system", () => ({
  File: class {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
      fake.disk.opened.push(uri);
    }
    get exists(): boolean {
      return fake.disk.exists && !fake.disk.deleted.includes(this.uri);
    }
    get size(): number {
      return fake.disk.size ?? fake.disk.bytes.byteLength;
    }
    bytes(): Promise<Uint8Array> {
      fake.disk.read += 1;
      return fake.disk.readFails ? Promise.reject(new Error("no access")) : Promise.resolve(fake.disk.bytes);
    }
    delete(): void {
      if (fake.disk.deleteFails) throw new Error("held open");
      fake.disk.deleted.push(this.uri);
    }
  },
}));

const { CAN_PICK_FILE, FILE_MAX_BYTES, isText, pickText } = await import("./pick-file");

const COPY = "file:///cache/DocumentPicker/one.txt";
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A chooser that hands back `asset` (or nothing, for a chooser closed without a choice), and what it was asked. */
function chooser(asset: Asset | undefined) {
  const asked: unknown[] = [];
  const load = () => ({
    getDocumentAsync: (options: unknown) => {
      asked.push(options);
      return Promise.resolve(asset === undefined ? { canceled: true as const, assets: null } : { canceled: false as const, assets: [asset] });
    },
  });
  return { asked, load: load as unknown as NonNullable<Parameters<typeof pickText>[0]> };
}

beforeEach(() => {
  fake.os = "ios";
  Object.assign(fake.disk, { bytes: new Uint8Array(), size: undefined, exists: true, readFails: false, deleteFails: false, opened: [], read: 0, deleted: [] });
});

describe("choosing a file to bring lines in from", () => {
  it("asks the system's chooser for one file, as a copy this app may read", async () => {
    const one = chooser(undefined);
    expect(await pickText(one.load)).toEqual({ kind: "cancelled" });
    expect(one.asked).toEqual([
      { type: ["text/plain", "text/markdown", "text/x-markdown", "application/json"], multiple: false, copyToCacheDirectory: true, base64: false },
    ]);
    // closed without a choice: there is no copy, and nothing was opened, read or deleted
    expect(fake.disk).toMatchObject({ opened: [], read: 0, deleted: [] });
    expect(CAN_PICK_FILE).toBe(true);
  });

  it("hands back the file's text, read once, and deletes the copy", async () => {
    fake.disk.bytes = utf8("- Likes tea\n- Runs on Sundays\n");
    const picked = await pickText(chooser({ uri: COPY, name: "memories.txt", mimeType: "text/plain", size: 29 }).load);
    expect(picked).toEqual({ kind: "text", text: "- Likes tea\n- Runs on Sundays\n", data: false });
    expect(fake.disk).toMatchObject({ opened: [COPY], read: 1, deleted: [COPY] });
  });

  it("says when the file was handed over as data, by its type or the end of its name", async () => {
    fake.disk.bytes = utf8("{}");
    expect(await pickText(chooser({ uri: COPY, name: "Mepedia notes 2026-10-13.JSON", size: 2 }).load)).toMatchObject({ kind: "text", data: true });
    expect(await pickText(chooser({ uri: COPY, name: "export", mimeType: "application/json", size: 2 }).load)).toMatchObject({ kind: "text", data: true });
    expect(await pickText(chooser({ uri: COPY, name: "notes.json.txt", mimeType: "text/plain", size: 2 }).load)).toMatchObject({ kind: "text", data: false });
    expect(await pickText(chooser({ uri: COPY, size: 2 }).load)).toMatchObject({ kind: "text", data: false });
  });

  it("refuses a file over the limit without reading any of it, and deletes the copy", async () => {
    fake.disk.bytes = utf8("x");
    expect(await pickText(chooser({ uri: COPY, name: "big.txt", size: FILE_MAX_BYTES + 1 }).load)).toEqual({ kind: "failed", why: "file_too_big" });
    expect(fake.disk).toMatchObject({ read: 0, deleted: [COPY] });
    // exactly the limit is taken
    fake.disk.deleted = [];
    fake.disk.bytes = utf8("x".repeat(FILE_MAX_BYTES));
    expect(await pickText(chooser({ uri: COPY, name: "full.txt", size: FILE_MAX_BYTES }).load)).toMatchObject({ kind: "text" });
  });

  it("refuses one over the limit when the chooser gives no size, or a wrong one: the copy's own size is asked before any of it is read", async () => {
    fake.disk.size = 300 * 1024 * 1024;
    expect(await pickText(chooser({ uri: COPY, name: "holiday.mov" }).load)).toEqual({ kind: "failed", why: "file_too_big" });
    expect(fake.disk).toMatchObject({ read: 0, deleted: [COPY] });
    fake.disk.deleted = [];
    expect(await pickText(chooser({ uri: COPY, name: "holiday.mov", size: 12 }).load)).toEqual({ kind: "failed", why: "file_too_big" });
    expect(fake.disk).toMatchObject({ read: 0, deleted: [COPY] });
  });

  it("refuses what isn't text, whatever the file is called, and deletes the copy", async () => {
    fake.disk.bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);
    expect(await pickText(chooser({ uri: COPY, name: "notes.txt", mimeType: "text/plain", size: 10 }).load)).toEqual({ kind: "failed", why: "file_not_text" });
    expect(fake.disk.deleted).toEqual([COPY]);
    fake.disk.deleted = [];
    fake.disk.bytes = utf8(`Likes tea${String.fromCodePoint(0)}`);
    expect(await pickText(chooser({ uri: COPY, name: "notes.txt", size: 10 }).load)).toEqual({ kind: "failed", why: "file_not_text" });
    expect(fake.disk.deleted).toEqual([COPY]);
    expect(isText("Likes tea")).toBe(true);
  });

  it("says when the file couldn't be read, and still deletes the copy", async () => {
    fake.disk.readFails = true;
    expect(await pickText(chooser({ uri: COPY, name: "notes.txt", size: 10 }).load)).toEqual({ kind: "failed", why: "file_unreadable" });
    expect(fake.disk.deleted).toEqual([COPY]);
  });

  it("gives its answer also when the copy can't be deleted, and never throws", async () => {
    fake.disk.bytes = utf8("- Likes tea");
    fake.disk.deleteFails = true;
    expect(await pickText(chooser({ uri: COPY, name: "notes.txt", size: 11 }).load)).toMatchObject({ kind: "text", text: "- Likes tea" });
    // a copy the system already cleared is not deleted twice
    fake.disk.deleteFails = false;
    fake.disk.exists = false;
    expect(await pickText(chooser({ uri: COPY, name: "notes.txt", size: 11 }).load)).toMatchObject({ kind: "text" });
    expect(fake.disk.deleted).toEqual([]);
  });

  it("ends in words where the binary has no chooser, or the chooser fails", async () => {
    const missing = (() => {
      throw new Error("Cannot find native module 'ExpoDocumentPicker'");
    }) as unknown as NonNullable<Parameters<typeof pickText>[0]>;
    expect(await pickText(missing)).toEqual({ kind: "failed", why: "file_unreadable" });
    const failing = (() => ({ getDocumentAsync: () => Promise.reject(new Error("another chooser is open")) })) as unknown as typeof missing;
    expect(await pickText(failing)).toEqual({ kind: "failed", why: "file_unreadable" });
    expect(fake.disk).toMatchObject({ opened: [], read: 0, deleted: [] });
  });

  it("in a browser reads the file handed over, writes nothing, and lets go of the address made for it", async () => {
    fake.os = "web";
    const let_go = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let read = 0;
    const file = (text: string, size = text.length) => ({ size, text: () => (read++, Promise.resolve(text)) });
    const one = chooser({ uri: "blob:https://app.example/1", name: "memories.md", mimeType: "", size: 11, file: file("- Likes tea") });
    expect(await pickText(one.load)).toEqual({ kind: "text", text: "- Likes tea", data: false });
    expect(one.asked[0]).toMatchObject({
      multiple: false,
      type: [".txt", ".md", ".markdown", ".json", "text/plain", "text/markdown", "text/x-markdown", "application/json"],
    });
    expect(let_go).toHaveBeenCalledWith("blob:https://app.example/1");
    // too large by the browser's own word for it, whatever the chooser said: not read, and its address let go
    read = 0;
    const big = chooser({ uri: "blob:https://app.example/2", name: "big.txt", file: file("x", FILE_MAX_BYTES + 1) });
    expect(await pickText(big.load)).toEqual({ kind: "failed", why: "file_too_big" });
    expect(read).toBe(0);
    expect(let_go).toHaveBeenCalledWith("blob:https://app.example/2");
    // the file system is never touched there
    expect(fake.disk).toMatchObject({ opened: [], read: 0, deleted: [] });
    let_go.mockRestore();
  });
});
