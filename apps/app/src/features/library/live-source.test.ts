// The live Library source and an app's folder: the files of the list tagged for the app, newest first, and Clear that sends `app_clear` and tells what it freed.
import type { FileRef } from "@sylo/protocol/client/files";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  files: [] as unknown[],
  usage: undefined as unknown,
  folders: true,
  sent: [] as string[],
  verdict: "done" as "done" | "refused",
}));

vi.mock("@/core/files/files", () => ({
  fileLibrary: async () => state.files,
  fileUsage: async () => state.usage,
  fileBytes: async () => ({ kind: "refused", code: "unavailable" }),
  fileDelete: async () => "done",
  appClear: async (_chat: unknown, app: string) => {
    state.sent.push(`app_clear ${app}`);
    return state.verdict === "done" ? "done" : "failed";
  },
}));
vi.mock("@/core/chat/documents", () => ({ documentBody: async () => undefined, documentLibraryPages: async () => true, documentOp: async () => false }));
vi.mock("@/core/chat/until-open", () => ({ onOpen: () => () => undefined }));
vi.mock("@/features/chat/live-chat", () => ({ liveChat: () => ({ chat: { takesAppFolders: state.folders, takesFiles: true } }) }));

import { liveSource } from "./live-source";

const ref = (id: string, over: Partial<FileRef>): FileRef =>
  ({
    id,
    name: `${id}.csv`,
    media: "text/csv",
    size: 100,
    sha256: "A".repeat(43),
    source: { kind: "output" },
    at: "2026-11-01T10:00:00.000Z",
    waiting: false,
    words: false,
    ...over,
  }) as FileRef;

beforeEach(() => {
  state.folders = true;
  state.sent = [];
  state.verdict = "done";
  state.usage = { used: 1, limit: 2, apps: [{ app: "price-watch", files: 300, data: 50, count: 4 }] };
  state.files = [
    ref("fOLD", { app: "price-watch", appFolder: true, at: "2026-11-01T10:00:00.000Z", size: 100 }),
    ref("fNEW", { app: "price-watch", appFolder: true, at: "2026-11-05T10:00:00.000Z", size: 200 }),
    ref("fOTHER", { app: "other-app", appFolder: true, size: 999 }),
    ref("fMINE", { size: 7 }),
    ref("fCOPY", { fromApp: "price-watch", size: 5 }),
  ];
});

describe("an app's folder", () => {
  it("appFolder lists refs with app, newest first", async () => {
    const folder = await liveSource.appFolder("price-watch", Date.now());
    expect(folder?.files.map((f) => f.id)).toEqual(["fNEW", "fOLD"]);
    expect(folder?.count).toBe(2);
    expect(folder?.files[0]).toMatchObject({ name: "fNEW.csv", kind: "sheet", bytes: 200 });
  });

  it("is undefined where this Sylo does not speak app folders", async () => {
    state.folders = false;
    expect(await liveSource.appFolder("price-watch", Date.now())).toBeUndefined();
    expect(await liveSource.clearApp?.("price-watch")).toBeUndefined();
    expect(state.sent).toEqual([]);
  });

  it("clearApp sends app_clear and returns the freed sum", async () => {
    // the folder's bytes (200 + 100) and the app's saved items (50), never the usage line's files
    expect(await liveSource.clearApp?.("price-watch")).toEqual({ freed: 350 });
    expect(state.sent).toEqual(["app_clear price-watch"]);
  });

  it("clearApp that is refused frees nothing", async () => {
    state.verdict = "refused";
    expect(await liveSource.clearApp?.("price-watch")).toBeUndefined();
  });
});
