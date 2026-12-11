// Capabilities `app_folders` and `task_kept`: a file says whose app folder holds it and which app it came from, a device keeps, clears and copies an app's files, and an
// ended task's detail says how many files it kept. Each goes only to a connection that said it; an older one reads the frames it always did.
import { describe, expect, it } from "vitest";
import { CAPS, CAPS_MINOR } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { appClearFrameSchema, appFilesKeepFrameSchema, fileCodes, fileCopyFrameSchema, fileRefSchema } from "./files.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame, serverFrameSchema, taskKeptSchema } from "./frames.ts";

const AT = Date.UTC(2026, 10, 10, 12, 0, 0);
const ref = {
  id: "fAAAAAAAAAAAAAAAAAAAAA",
  name: "prices.csv",
  media: "text/csv",
  size: 120,
  sha256: "A".repeat(43),
  source: { kind: "output" },
  at: new Date(AT).toISOString(),
  waiting: false,
  words: false,
} as const;
const ref2 = { ...ref, id: "fBBBBBBBBBBBBBBBBBBBBB" } as const;
const ref3 = { ...ref, id: "fCCCCCCCCCCCCCCCCCCCCC" } as const;
const inFolder = { ...ref, app: "price-watch", appFolder: true } as const;
const fromApp = { ...ref2, fromApp: "price-watch" } as const;
const file = (member: object): ServerFrame => ({ type: "file", file: member }) as ServerFrame;
const page = (...files: object[]): ServerFrame => ({ type: "files_page", requestId: "l-1", files }) as unknown as ServerFrame;

describe("app_folders: the members of a file", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.app_folders).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "app_folders")).toBe(true);
    expect(CAPS_MINOR).toBe(273);
  });

  it("takes an app id, the folder mark and the app a copy came from, and nothing else", () => {
    expect(fileRefSchema.safeParse(inFolder).success).toBe(true);
    expect(fileRefSchema.safeParse(fromApp).success).toBe(true);
    for (const bad of [
      { ...ref, app: "Not An App" },
      { ...ref, appFolder: false },
      { ...ref, fromApp: "x".repeat(65) },
      { ...ref, owner: "price-watch" },
    ]) {
      expect(fileRefSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("app_folders lowered away: a FileRef has no app, appFolder or fromApp", () => {
    for (const frame of [file(inFolder), file(fromApp), page(inFolder, fromApp, ref3)]) {
      const lowered = forCaps(frame, new Set());
      expect(JSON.stringify(lowered)).not.toMatch(/"(app|appFolder|fromApp)"/u);
      expect(serverFrameSchema.safeParse(lowered).error?.issues).toBeUndefined();
    }
    expect(forCaps(file(inFolder), new Set())).toEqual(file(ref));
    expect(forCaps(page(inFolder, fromApp, ref3), new Set())).toEqual(page(ref, ref2, ref3));
    const speaks = new Set(["app_folders"]);
    expect(forCaps(file(inFolder), speaks)).toEqual(file(inFolder));
    expect(forCaps(page(fromApp), speaks)).toEqual(page(fromApp));
  });

  it("gives the code `full` to the file codes, which only the cap-gated copy can answer", () => {
    expect(fileCodes).toContain("full");
    expect(serverFrameSchema.safeParse({ type: "files_result", opId: "c-1", outcome: "refused", code: "full" }).success).toBe(true);
  });
});

describe("app_folders: the three frames", () => {
  const frames = {
    app_files_keep: { type: "app_files_keep", opId: "k-1", app: "price-watch" },
    app_clear: { type: "app_clear", opId: "c-1", app: "price-watch" },
    file_copy: { type: "file_copy", opId: "y-1", id: "fAAAAAAAAAAAAAAAAAAAAA" },
  } as const;
  const open = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;

  it("takes an app id or a file id and an op id, and nothing else", () => {
    expect(appFilesKeepFrameSchema.safeParse(frames.app_files_keep).success).toBe(true);
    expect(appClearFrameSchema.safeParse(frames.app_clear).success).toBe(true);
    expect(fileCopyFrameSchema.safeParse(frames.file_copy).success).toBe(true);
    expect(appFilesKeepFrameSchema.safeParse({ ...frames.app_files_keep, app: "Not An App" }).success).toBe(false);
    expect(appClearFrameSchema.safeParse({ ...frames.app_clear, extra: 1 }).success).toBe(false);
    expect(fileCopyFrameSchema.safeParse({ type: "file_copy", opId: "y-1" }).success).toBe(false);
  });

  it("app_files_keep, app_clear and file_copy are unknown_frame without app_folders", () => {
    for (const frame of Object.values(frames)) {
      const wire = JSON.stringify({ v: 1, ...frame });
      expect(receiveClientFrame("open", wire, open([])), frame.type).toMatchObject({ ok: false, code: "unknown_frame", close: false });
      expect(receiveClientFrame("open", wire, open(["task_kept"])), frame.type).toMatchObject({ ok: false, code: "unknown_frame" });
      expect(receiveClientFrame("open", wire, open(["app_folders"])), frame.type).toMatchObject({ ok: true });
    }
  });

  it("is refused from a host, which is no device of the person's", () => {
    for (const frame of Object.values(frames)) {
      expect(
        receiveClientFrame("open", JSON.stringify({ v: 1, ...frame }), { role: "host", minor: PROTOCOL_MINOR, caps: new Set(["app_folders"]) }),
        frame.type,
      ).toMatchObject({
        ok: false,
      });
    }
  });
});

describe("task_kept: an ended task's detail", () => {
  const detail = (extra: object = {}): ServerFrame =>
    ({
      type: "run_detail",
      opId: "op-1",
      runId: "run-1",
      title: "Invite",
      steps: [],
      outcome: "done",
      startedAt: AT,
      endedAt: AT + 720_000,
      ...extra,
    }) as ServerFrame;
  const kept = { files: 3, bytes: 12_000_000 };

  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.task_kept).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "task_kept")).toBe(true);
  });

  it("takes a count of one or more and whole bytes, and nothing else", () => {
    expect(taskKeptSchema.safeParse(kept).success).toBe(true);
    expect(serverFrameSchema.safeParse(detail({ kept })).success).toBe(true);
    for (const bad of [{ files: 0, bytes: 0 }, { files: 1.5, bytes: 1 }, { files: 1, bytes: -1 }, { files: 1, bytes: 1, names: ["a"] }, { files: 1 }]) {
      expect(taskKeptSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("task_kept lowered away: run_detail has no kept", () => {
    const sent = detail({ kept });
    expect(forCaps(sent, new Set())).toEqual(detail());
    expect(forCaps(sent, new Set(["task_record"]))).toEqual(detail());
    expect(forCaps(sent, new Set(["task_kept"]))).toEqual(sent);
    expect(forCaps(detail(), new Set())).toEqual(detail());
  });
});
