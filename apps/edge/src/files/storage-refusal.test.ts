// The one storage refusal (`storage-refusal.ts`): every cause maps to the same refusal wherever it is made, each surface keeps the code it has, an app reads `where` and
// `limit` beside a message that keeps its grammar, and a tool's words say "Drive" (N1, N2, N4 and N5 of the D7 spec).
import { attachCodes } from "@sylo/protocol/client/attachments";
import { detailCodes } from "@sylo/protocol/client/details";
import { fileCodes, MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { importCodes } from "@sylo/protocol/client/frames";
import { pictureRefusals } from "@sylo/protocol/client/pictures";
import { describe, expect, it } from "vitest";
import { SyloError } from "../hub-apps/sandbox.ts";
import { appError, commandError, FRAME_FAMILIES, frameCode, REFUSAL_CAUSES, refusalOf, type StorageRefusal } from "./storage-refusal.ts";

describe("refusalOf", () => {
  it("refusal.table: every backend code, desk verdict and place state maps to its refusal", () => {
    const drive: StorageRefusal = { code: "drive_full", where: "drive" };
    const app: StorageRefusal = { code: "drive_full", where: "app" };
    expect(Object.fromEntries(REFUSAL_CAUSES.map((cause) => [cause, refusalOf(cause)]))).toEqual({
      quota_exceeded: drive,
      disk_full: drive,
      too_large: { code: "too_large", limit: MAX_FILE_BYTES },
      not_found: { code: "not_found" },
      rate_limited: { code: "rate_limited" },
      full: drive,
      task_cap: app,
      app_room: app,
      waiting_full: { code: "unavailable", why: "no_keys" },
      too_big: { code: "too_large", limit: MAX_FILE_BYTES },
      unavailable: { code: "unavailable", why: "unreachable" },
      no_keys: { code: "unavailable", why: "no_keys" },
      away: { code: "unavailable", why: "away" },
      failing: { code: "unavailable", why: "failing" },
    });
  });

  it("refusal.table: a full Drive is never unavailable and an away place never full; what is not known is unavailable", () => {
    for (const full of ["quota_exceeded", "disk_full", "full", "task_cap", "app_room"]) {
      expect(refusalOf(full).code).toBe("drive_full");
    }
    expect(refusalOf("away")).toEqual({ code: "unavailable", why: "away" });
    expect(refusalOf("something_new")).toEqual({ code: "unavailable", why: "unreachable" });
    expect(refusalOf("")).toEqual({ code: "unavailable", why: "unreachable" });
  });

  it("carries a limit for the item and a wait in whole seconds, 1 to 86400, and nothing else", () => {
    expect(refusalOf("too_large", { limit: 1000 })).toEqual({ code: "too_large", limit: 1000 });
    expect(refusalOf("rate_limited", { retryAfter: 0.2 })).toEqual({ code: "rate_limited", retryAfter: 1 });
    expect(refusalOf("rate_limited", { retryAfter: 90_000 })).toEqual({ code: "rate_limited", retryAfter: 86_400 });
    expect(refusalOf("rate_limited", { retryAfter: Number.NaN })).toEqual({ code: "rate_limited" });
    // A limit given to a cause that has none is not kept (N2).
    expect(refusalOf("full", { limit: 5, retryAfter: 5 })).toEqual({ code: "drive_full", where: "drive" });
  });
});

describe("the surfaces", () => {
  const refusals: StorageRefusal[] = [
    { code: "drive_full", where: "drive" },
    { code: "drive_full", where: "app" },
    { code: "too_large", limit: 10_485_760 },
    { code: "not_found" },
    { code: "rate_limited", retryAfter: 30 },
    { code: "unavailable", why: "away" },
    { code: "unavailable", why: "unreachable" },
    { code: "unavailable", why: "no_keys" },
    { code: "unavailable", why: "failing" },
  ];

  it("frames.pinned: each family says a refusal with a code of its own list, and a full Drive with the one it has always used", () => {
    const lists = { files: fileCodes, attachments: attachCodes, pictures: pictureRefusals, imports: importCodes, details: detailCodes } as const;
    for (const family of FRAME_FAMILIES) {
      for (const refusal of refusals) {
        expect(lists[family], `${family} ${JSON.stringify(refusal)}`).toContain(frameCode(family, refusal));
      }
    }
    // The whole matrix, so a family's code cannot be renamed for any refusal without this turning red: [drive_full, too_large, not_found, rate_limited, no_keys, other unavailable].
    const matrix = Object.fromEntries(
      FRAME_FAMILIES.map((family) => [
        family,
        [
          frameCode(family, { code: "drive_full", where: "drive" }),
          frameCode(family, { code: "too_large", limit: 1 }),
          frameCode(family, { code: "not_found" }),
          frameCode(family, { code: "rate_limited" }),
          frameCode(family, { code: "unavailable", why: "no_keys" }),
          frameCode(family, { code: "unavailable", why: "away" }),
        ],
      ]),
    );
    expect(matrix).toEqual({
      files: ["full", "unavailable", "not_found", "busy", "no_keys", "unavailable"],
      attachments: ["quota", "too_big", "refused", "busy", "no_keys", "unavailable"],
      pictures: ["full", "invalid", "no_page", "busy", "no_keys", "busy"],
      imports: ["full", "too_large", "refused", "busy", "no_keys", "unavailable"],
      details: ["full", "invalid", "unknown", "busy", "no_keys", "unavailable"],
    });
    const full: StorageRefusal = { code: "drive_full", where: "drive" };
    expect(FRAME_FAMILIES.map((family) => frameCode(family, full))).toEqual(["full", "quota", "full", "full", "full"]);
    expect(frameCode("files", { code: "unavailable", why: "away" })).toBe("unavailable");
    expect(frameCode("files", { code: "unavailable", why: "no_keys" })).toBe("no_keys");
    expect(frameCode("attachments", { code: "too_large", limit: 1 })).toBe("too_big");
  });

  const Keys = {
    drive_full: ["code", "name", "retryAfter", "where"],
    too_large: ["code", "limit", "name", "retryAfter"],
    not_found: ["code", "name", "retryAfter"],
    rate_limited: ["code", "name", "retryAfter"],
    unavailable: ["code", "name", "retryAfter"],
  } as const;

  it("an app's error keeps the message grammar and sets where and limit only where they belong (N2, N5)", () => {
    const grammar = /^[a-z_]+( retry_after=[1-9][0-9]{0,4})?$/u;
    for (const refusal of refusals) {
      const error = appError(refusal);
      expect(error).toBeInstanceOf(SyloError);
      expect(error.message, error.message).toMatch(grammar);
      expect(error.code).toBe(refusal.code);
      expect(Object.keys(error).sort()).toEqual(Keys[refusal.code]);
    }
    expect(appError({ code: "drive_full", where: "app" })).toMatchObject({ message: "drive_full", where: "app" });
    expect(appError({ code: "too_large", limit: 99 })).toMatchObject({ message: "too_large", limit: 99 });
    expect(appError({ code: "rate_limited", retryAfter: 30 })).toMatchObject({ message: "rate_limited retry_after=30", retryAfter: 30 });
  });

  it("a tool's words say Drive, name the app that has used its room, and keep a count limit apart", () => {
    expect(commandError({ code: "drive_full", where: "drive" })).toEqual({ code: "drive_full", message: "The person's Drive is full." });
    expect(commandError({ code: "drive_full", where: "app" }, { app: "price-watch" })).toEqual({
      code: "drive_full",
      message: "price-watch has used all the room it may.",
    });
    expect(commandError({ code: "too_large", limit: 10_485_760 })).toEqual({ code: "limit_reached", message: "That is too big to keep (10 MB at most)." });
    expect(commandError({ code: "unavailable", why: "failing" })).toEqual({ code: "unavailable", message: "The person's Drive can't be reached right now." });
    // No copy says agent, assistant, bot or worker, and none holds a dash.
    for (const refusal of refusals) {
      const { message } = commandError(refusal, { app: "price-watch" });
      expect(message).not.toMatch(/agent|assistant|\bbot\b|worker|[–—]/iu);
    }
  });
});
