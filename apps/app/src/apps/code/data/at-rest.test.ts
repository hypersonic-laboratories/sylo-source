// Extends core/cache/at-rest.test.ts to Remote's own shelf and its files: nothing of a session lies on the disk in the clear.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));

vi.mock("expo-router", () => ({ router: { setParams: () => undefined } }));

import { type BlobDisk, fetchBlob, sealedBlobStore, setBlobStore } from "./blobs";
import { cachedOutbox, cachedThread, closeCodeCache, codeCache, flushThreads, openCodeCache, saveOutbox, saveThreadSoon, slotOfKey } from "./cache";
import { blockN, createFakeMac } from "./fixture";
import { blocksToRows } from "./rows";
import { fakeSealer, memoryShelf, text } from "./test-rig";
import { createTransport } from "./transport";

// biome-ignore-start lint/security/noSecrets: made-up markers that only look random to the check
const MARKER = "Lisbon weekend 9c2f6e1a40d7b835";
const SENT = "unsent words 51d0a7c3e9b2";
const PIC = "blob:marker-ff03aa91";
// biome-ignore-end lint/security/noSecrets: made-up markers that only look random to the check

const memoryDisk = (): BlobDisk & { files: Map<string, { bytes: Uint8Array; at: number }> } => {
  const files = new Map<string, { bytes: Uint8Array; at: number }>();
  return {
    files,
    read: (n) => files.get(n)?.bytes,
    write: (n, b) => {
      files.set(n, { bytes: b.slice(), at: Date.now() });
      return true;
    },
    remove: (n) => void files.delete(n),
    list: () => [...files.entries()].map(([name, f]) => ({ name, bytes: f.bytes.length, at: f.at })),
    touch: (n, at) => {
      const f = files.get(n);
      if (f) f.at = at;
    },
  };
};

beforeEach(() => {
  closeCodeCache(true);
  setBlobStore(undefined);
});

describe("Remote's shelf", () => {
  it("holds a session's rows, an unsent message and the cursor as envelopes: no plaintext in any value, in any slot name", () => {
    const shelf = memoryShelf();
    expect(openCodeCache(fakeSealer(), shelf)).toBe(true);
    const rows = blocksToRows([blockN(0, { text: MARKER }), blockN(1, { text: `${MARKER} answer` })]);
    saveThreadSoon("h1.s1", rows, { cursor: { epoch: 1, seq: 2 }, hasOlder: true });
    flushThreads();
    saveOutbox("h1.s1", [{ key: "k1", text: SENT, at: 1 }]);
    // the cache reads it back
    expect(cachedThread("h1.s1")?.rows.map((r) => r.kind)).toEqual(["user", "assistant"]);
    expect(cachedOutbox("h1.s1")).toHaveLength(1);
    // and what lies on the disk is not it
    const disk = [...shelf.raw().map(text), ...shelf.rawText()].join("\n");
    expect(disk.length).toBeGreaterThan(0);
    for (const secret of [MARKER, SENT, "Lisbon", "unsent words", "h1.s1", "answer"]) expect(disk.includes(secret)).toBe(false);
  });

  it("opens nothing under another account's seal, and a wipe leaves nothing", () => {
    const shelf = memoryShelf();
    openCodeCache(fakeSealer("acct-a.dev"), shelf);
    codeCache()?.writeThread("h1.s1", blocksToRows([blockN(0)]), { hasOlder: false });
    closeCodeCache(false);
    openCodeCache(fakeSealer("acct-b.dev"), shelf);
    expect(cachedThread("h1.s1")).toBeNull();
    closeCodeCache(true);
    expect(shelf.raw()).toHaveLength(0);
  });

  it("names a slot by kind, never by the session", () => {
    expect(slotOfKey("t.h1.s1")).toMatch(/^remote-c:t:/);
    expect(slotOfKey("t.a/very/long/id/with/slashes/and a space")).toMatch(/^remote-c:t:h/);
    expect(slotOfKey("outbox")).toBe("remote-c:outbox");
  });
});

describe("Remote's files", () => {
  it("a picture asked for once is kept sealed: the bytes on the disk are an envelope, and a second ask reads it back without the Mac", async () => {
    const disk = memoryDisk();
    setBlobStore(sealedBlobStore(disk, fakeSealer()));
    const mac = createFakeMac();
    const transport = createTransport(mac.link, mac.sendVia);
    const key = { hostId: "h1", session: "s1" };
    const first = await fetchBlob(transport, key, { id: PIC.replace("blob:", "") });
    expect(first.ok && text(first.bytes)).toContain("blob:");
    expect(disk.files.size).toBe(1);
    for (const f of disk.files.values()) expect(text(f.bytes).includes("marker-ff03aa91")).toBe(false);
    const opens = mac.opens.length;
    const again = await fetchBlob(transport, key, { id: PIC.replace("blob:", "") });
    expect(again.ok).toBe(true);
    expect(mac.opens.length).toBe(opens);
  });

  it("a ref is the same words in every session, so a copy kept for one is never given for another", async () => {
    const disk = memoryDisk();
    setBlobStore(sealedBlobStore(disk, fakeSealer()));
    const mac = createFakeMac();
    const transport = createTransport(mac.link, mac.sendVia);
    const ref = { id: PIC.replace("blob:", "") };
    await fetchBlob(transport, { hostId: "h1", session: "s1" }, ref);
    const opens = mac.opens.length;
    await fetchBlob(transport, { hostId: "h1", session: "s2" }, ref);
    expect(mac.opens.length).toBe(opens + 1);
    await fetchBlob(transport, { hostId: "h2", session: "s1" }, ref);
    expect(mac.opens.length).toBe(opens + 2);
    expect(disk.files.size).toBe(3);
    await fetchBlob(transport, { hostId: "h1", session: "s1" }, ref);
    expect(mac.opens.length).toBe(opens + 2);
  });

  it("keeps at most 120 files, the least recently used going first", () => {
    const disk = memoryDisk();
    const store = sealedBlobStore(disk, fakeSealer(), () => 0);
    for (let i = 0; i < 125; i++) {
      disk.files.size; // eslint-disable-line
      store.put(`sha${i}`, new Uint8Array([i]));
      const f = [...disk.files.keys()].at(-1);
      if (f) disk.touch(f, i);
    }
    expect(disk.files.size).toBeLessThanOrEqual(120);
    expect(store.get("sha124")).toBeDefined();
  });
});
