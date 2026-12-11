import { describe, expect, it, vi } from "vitest";
import { askExtensionWhere, EXTENSION_IDS, extensionIdsFor, type PageRuntime, whereIn } from "./ask-extension.ts";

const MACHINE = "AbC_-123";
const STAGING_ITEM = "ibjjkpklpgadghnpbgffdbbhclipigfl";
/** The public item, production's, which carried staging's builds up to 0.1.12: only a production build asks it. */
const PUBLIC_ITEM = "jlbpfmfleabadilfbkchjbcnpmpmikco";
const UNPACKED = ["khgebgfolhinopddmeebjhelblflnkil", "mlobjimopleodeckhchchpnmgekgkpgi"];
function runtimeOf(answers: Record<string, unknown>, lastError?: unknown): PageRuntime {
  return {
    sendMessage: (id, _message, callback) => callback(answers[id]),
    get lastError() {
      return lastError;
    },
  };
}

describe("whereIn", () => {
  it("takes an id and a name", () => {
    expect(whereIn({ v: 1, machine: MACHINE, computer: " Cody's Mac " })).toEqual({ machine: MACHINE, computer: "Cody's Mac" });
  });
  it("takes the id alone when the name is not a name", () => {
    for (const computer of ["", "a\nb", "x".repeat(65), "a\u202Eb", 3]) {
      expect(whereIn({ v: 1, machine: MACHINE, computer })).toEqual({ machine: MACHINE });
    }
  });
  it("takes nothing without a good id", () => {
    for (const machine of [undefined, "", "a b", "x".repeat(65), 7]) {
      expect(whereIn({ v: 1, machine, computer: "Mac" })).toBeUndefined();
    }
    expect(whereIn({ v: 2, machine: MACHINE })).toBeUndefined();
    expect(whereIn(null)).toBeUndefined();
  });
});

describe("the ids a build asks", () => {
  it("are staging's own Web Store item and the two unpacked builds' for a local and a staging build, and never the public item", () => {
    expect(extensionIdsFor("staging")).toEqual([STAGING_ITEM, ...UNPACKED]);
    expect(extensionIdsFor("local")).toEqual([STAGING_ITEM, ...UNPACKED]);
    expect(extensionIdsFor("")).toEqual([STAGING_ITEM, ...UNPACKED]);
    expect(extensionIdsFor(undefined)).toEqual([STAGING_ITEM, ...UNPACKED]);
    // This test's own build names no environment: a local one.
    expect(EXTENSION_IDS).toEqual([STAGING_ITEM, ...UNPACKED]);
    expect(extensionIdsFor("staging")).not.toContain(PUBLIC_ITEM);
  });

  it("are the public item and the unpacked builds' for a production build, never staging's, and the unpacked alone for an unknown name", () => {
    expect(extensionIdsFor("production")).toEqual([PUBLIC_ITEM, ...UNPACKED]);
    expect(extensionIdsFor("production")).not.toContain(STAGING_ITEM);
    expect(extensionIdsFor("preview")).toEqual(UNPACKED);
  });
});

describe("askExtensionWhere", () => {
  it("asks each known extension id and takes the one that answers", async () => {
    const asked: string[] = [];
    const runtime: PageRuntime = {
      sendMessage: (id, message, callback) => {
        asked.push(id);
        expect(message).toEqual({ v: 1, type: "where" });
        callback(id === EXTENSION_IDS[1] ? { v: 1, machine: MACHINE, computer: "Studio" } : undefined);
      },
    };
    expect(await askExtensionWhere({ runtime })).toEqual({ machine: MACHINE, computer: "Studio" });
    expect(asked).toEqual([...EXTENSION_IDS]);
  });
  it("is undefined without Chrome's runtime", async () => {
    expect(await askExtensionWhere({ runtime: undefined })).toBeUndefined();
    expect(await askExtensionWhere()).toBeUndefined();
  });
  it("is undefined when Chrome says no extension listens", async () => {
    expect(
      await askExtensionWhere({
        runtime: runtimeOf({ [EXTENSION_IDS[0] as string]: { v: 1, machine: MACHINE } }, { message: "Could not establish connection" }),
      }),
    ).toBeUndefined();
  });
  it("is undefined when the answer has no id", async () => {
    expect(await askExtensionWhere({ runtime: runtimeOf({ [EXTENSION_IDS[0] as string]: { v: 1 } }) })).toBeUndefined();
  });
  it("gives up on an extension that does not answer", async () => {
    vi.useFakeTimers();
    const runtime: PageRuntime = { sendMessage: () => undefined };
    const pending = askExtensionWhere({ runtime, wait: 50 });
    await vi.advanceTimersByTimeAsync(60);
    expect(await pending).toBeUndefined();
    vi.useRealTimers();
  });
  it("is undefined when sending throws", async () => {
    const runtime: PageRuntime = {
      sendMessage: () => {
        throw new Error("no");
      },
    };
    expect(await askExtensionWhere({ runtime })).toBeUndefined();
  });
});
