// The cache copy a phone's picker made is deleted once sealed into Locked, and on failure or a throw (spec 2.3.3 step 7).
import { describe, expect, it, vi } from "vitest";
import { discardCopy, sweepFolders } from "../discard-copy";
import type { PickedFile } from "../uploads";
import { noWorld } from "./locked-world";
import { uploadIntoLocked } from "./upload-into-locked";

const file = (name: string, discard: () => void): PickedFile => ({ name, size: 3, read: async () => new Uint8Array(3), discard });

describe("uploadIntoLocked", () => {
  it("deletes every cache copy after a good upload, once each", async () => {
    const gone: string[] = [];
    const world = { ...noWorld, addFiles: vi.fn(async () => ({ ok: true }) as const) };
    const answer = await uploadIntoLocked(world, [file("a", () => gone.push("a")), file("b", () => gone.push("b"))], null);
    expect(answer).toEqual({ ok: true });
    expect(gone).toEqual(["a", "b"]);
  });

  it("deletes them when the upload is refused and when it throws", async () => {
    const gone: string[] = [];
    const refused = { ...noWorld, addFiles: async () => ({ ok: false, words: "no" }) as const };
    expect(await uploadIntoLocked(refused, [file("a", () => gone.push("a"))], null)).toEqual({ ok: false, words: "no" });
    const throws = {
      ...noWorld,
      addFiles: async () => {
        throw new Error("sealing failed");
      },
    };
    await expect(uploadIntoLocked(throws, [file("b", () => gone.push("b"))], null)).rejects.toThrow("sealing failed");
    expect(gone).toEqual(["a", "b"]);
  });

  it("a copy that will not delete does not change the answer, and discardCopy swallows a missing file", async () => {
    const world = { ...noWorld, addFiles: async () => ({ ok: true }) as const };
    const stuck = file("a", () => {
      throw new Error("busy");
    });
    expect(await uploadIntoLocked(world, [stuck], null)).toEqual({ ok: true });
    expect(() =>
      discardCopy({
        delete: () => {
          throw new Error("gone");
        },
      }),
    ).not.toThrow();
  });

  it("sweepFolders deletes what a crashed launch left in each picker folder, skips a missing one and survives an unreadable one", () => {
    const gone: string[] = [];
    const entry = (name: string) => ({ delete: () => void gone.push(name) });
    sweepFolders(() => [
      { exists: true, list: () => [entry("a"), entry("b")] },
      { exists: false, list: () => [entry("never")] },
      { exists: true, list: () => [entry("c")] },
    ]);
    expect(gone).toEqual(["a", "b", "c"]);
    expect(() =>
      sweepFolders(() => {
        throw new Error("no cache");
      }),
    ).not.toThrow();
    expect(() =>
      sweepFolders(() => [
        {
          exists: true,
          list: () => [
            {
              delete: () => {
                throw new Error("busy");
              },
            },
          ],
        },
      ]),
    ).not.toThrow();
  });
});
