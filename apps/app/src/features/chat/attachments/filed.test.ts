import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { describe, expect, it, vi } from "vitest";

import { chipOpens } from "./filed";

const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const ref = (over: Partial<AttachmentRef> = {}): AttachmentRef => ({ id: "a1", kind: "file", name: "logo.svg", mime: "text/plain", size: 603, ...over });

describe("what a file's chip opens", () => {
  it("is the Library item when the message names one", () => {
    expect(chipOpens(ref({ file: FILE }), { items: [], live: false })).toEqual({ kind: "library", id: FILE });
    expect(chipOpens(ref({ file: FILE }), { items: [{ id: FILE }], live: true })).toEqual({ kind: "library", id: FILE });
  });

  it("is the words of the file when the message names none, as for a message from before", () => {
    expect(chipOpens(ref(), { items: [{ id: FILE }], live: true })).toEqual({ kind: "reader" });
  });

  it("is the words of the file when the Library has been read and no longer lists it", () => {
    expect(chipOpens(ref({ file: FILE }), { items: [{ id: "fBBBBBBBBBBBBBBBBBBBBB" }], live: true })).toEqual({ kind: "reader" });
  });
});

const offers = vi.hoisted(() => ({ calls: [] as { item: { id: string; file: { sha256?: string; name: string; mime: string } }; contents: string }[] }));
vi.mock("../../library/thumb/thumbs", () => ({ offerThumb: (item: never, contents: string) => offers.calls.push({ item, contents }) }));
const bytesOf = vi.hoisted(() => ({ read: async (_source: unknown): Promise<Uint8Array> => new Uint8Array() }));
vi.mock("./preview/read-source", () => ({ readBytes: (source: unknown) => bytesOf.read(source) }));

describe("the file this device sent, offered to the thumbnailer", () => {
  it("is made of the bytes in hand, as the item the Library will list, once per file", async () => {
    const { offerFiled, resetFiled } = await import("./filed");
    resetFiled();
    offers.calls.length = 0;
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>');
    bytesOf.read = async () => svg;
    await offerFiled(ref({ file: FILE, size: svg.length }), { handle: 1 });
    await offerFiled(ref({ file: FILE, size: svg.length }), { handle: 1 });
    expect(offers.calls).toHaveLength(1);
    const [call] = offers.calls;
    expect(call?.contents).toBe(new TextDecoder().decode(svg));
    expect(call?.item).toMatchObject({ id: FILE, file: { name: "logo.svg", mime: "text/plain", id: FILE } });
    // the hash the server kept the file under: base64url of the SHA-256 of the same bytes
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", svg));
    expect(call?.item.file.sha256).toBe(
      btoa(String.fromCharCode(...digest))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, ""),
    );
  });

  it("is not made for a message from before (no file), a picture, a file this device did not send or one too big to read back", async () => {
    const { offerFiled, resetFiled } = await import("./filed");
    resetFiled();
    offers.calls.length = 0;
    bytesOf.read = async () => new TextEncoder().encode("a,b\n1,2\n");
    await offerFiled(ref(), { handle: 1 });
    await offerFiled(ref({ file: FILE, kind: "image", mime: "image/webp" }), { handle: 1 });
    await offerFiled(ref({ file: FILE }), undefined);
    await offerFiled(ref({ file: FILE, size: 2_000_001 }), { handle: 1 });
    expect(offers.calls).toEqual([]);
  });
});
