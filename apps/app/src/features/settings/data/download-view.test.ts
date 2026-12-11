// What "Download your data" says in each state of its export: the press that starts it (Download on the web, Export on a phone), the
// count while it packs with Cancel, then what became of the file, and a failure that says how far it got and that nothing was kept.
import { describe, expect, it } from "vitest";

import type { ExportProgress } from "@/core/export/assemble";

import { downloadView } from "./download-view";

const COUNTS = {
  messages: 3,
  sideChats: 0,
  earlierStarts: 0,
  notes: 1,
  earlierNotes: 0,
  pages: 0,
  earlierPages: 0,
  sources: 0,
  importBodies: 0,
  connections: 0,
  devices: 1,
  logEntries: 0,
  erasedLeftOut: 0,
  unreadErasures: 0,
  unopened: 0,
  documents: 0,
  unreadDocuments: 0,
  pictures: 0,
};
const reading = (records: number, about?: number): ExportProgress => ({
  phase: "reading",
  records,
  ...(about === undefined ? {} : { about }),
  written: 0,
  kept: 0,
});

describe("the download row", () => {
  it("starts with a press that says what it does where it runs", () => {
    expect(downloadView({ status: "idle" }, { web: true })).toMatchObject({
      title: "Download your data",
      line: "Your whole account, as one file made on this device",
      action: { label: "Download", kind: "start", busy: false, disabled: false },
    });
    expect(downloadView({ status: "idle" }, { web: false }).action).toMatchObject({ label: "Export", kind: "start" });
  });

  it("counts what it has read while it packs, of about how many where that is known, with Cancel", () => {
    const packing = (progress: ExportProgress, cancelling = false) => downloadView({ status: "packing", progress, cancelling }, { web: false });
    expect(packing(reading(0)).line).toBe("Packing your data…");
    expect(packing(reading(0, 240)).line).toBe("Packing your data…");
    expect(packing(reading(1240, 3000)).line).toBe("Packing your data… 1,240 of about 3,000 records");
    // an estimate passed is no estimate
    expect(packing(reading(3100, 3000)).line).toBe("Packing your data… 3,100 records so far");
    expect(packing(reading(40)).line).toBe("Packing your data… 40 records so far");
    expect(packing({ phase: "writing", records: 3000, written: 600, kept: 2400 }).line).toBe("Writing your conversation… 600 of 2,400 messages");
    expect(packing(reading(10)).action).toMatchObject({ label: "Cancel", kind: "cancel", disabled: false });
    expect(packing(reading(10), true)).toMatchObject({ line: "Stopping…", action: { kind: "cancel", disabled: true } });
  });

  it("waits while the file is handed over", () => {
    expect(downloadView({ status: "handing" }, { web: true })).toMatchObject({ line: "Downloading…", action: { busy: true, disabled: true } });
    expect(downloadView({ status: "handing" }, { web: false }).line).toBe("Opening the share sheet…");
  });

  it("says what became of the file, and that it isn't encrypted where it was kept", () => {
    const done = (how: "shared" | "offered" | "downloaded" | "dismissed", web = false) => downloadView({ status: "done", how, counts: COUNTS }, { web }).line;
    expect(done("downloaded", true)).toMatch(/^Downloaded\. The file isn’t encrypted/);
    expect(done("shared")).toMatch(/^Exported\./);
    expect(done("shared", true)).toMatch(/^Shared\./);
    expect(done("offered")).toMatch(/^Handed to the app you picked\./);
    expect(done("dismissed")).toBe("Nothing was saved, and the file is gone from this device.");
    expect(downloadView({ status: "done", how: "shared", counts: COUNTS }, { web: false }).action.kind).toBe("start");
  });

  it("says where the desktop app saved the file, and offers to show it in the file manager", () => {
    const saved = { name: "Sylo export 2026-11-10.zip", folder: "Downloads", manager: "Finder" };
    const view = downloadView({ status: "done", how: "downloaded", counts: COUNTS, saved }, { web: true });
    expect(view.line).toBe("Saved to Downloads as Sylo export 2026-11-10.zip. The file isn’t encrypted: keep it somewhere safe.");
    expect(view.reveal?.label).toBe("Show in Finder");
    expect(downloadView({ status: "done", how: "downloaded", counts: COUNTS, saved: { ...saved, manager: "folder" } }, { web: true }).reveal?.label).toBe(
      "Show in folder",
    );
    // a plain browser can't say, and offers nothing
    const plain = downloadView({ status: "done", how: "downloaded", counts: COUNTS }, { web: true });
    expect(plain.line).toMatch(/^Downloaded\. The file isn’t encrypted/);
    expect(plain.reveal).toBeUndefined();
  });

  it("after a cancel or a failure, says nothing was kept, and how far it got", () => {
    expect(downloadView({ status: "cancelled" }, { web: false }).line).toBe("Stopped. Nothing was kept.");
    expect(downloadView({ status: "failed", code: "BackendUnreachable", reached: reading(1200, 3000) }, { web: false }).line).toBe(
      "It stopped after 1,200 of about 3,000 records. Nothing was kept. Check your connection and try again.",
    );
    expect(downloadView({ status: "failed", code: "BackendUnreachable", reached: reading(0) }, { web: false }).line).toMatch(/^Your data couldn’t be packed/);
    expect(downloadView({ status: "failed", code: "no_device" }, { web: false }).line).toBe("This device can’t read your account just now. Nothing was made.");
    expect(downloadView({ status: "failed", code: "HistoryLagging", reached: reading(0) }, { web: false }).line).toBe(
      "Your Sylo is still saving your history. Nothing was made. Try again in a few minutes.",
    );
    expect(downloadView({ status: "failed", code: "AccountDeleted" }, { web: false }).line).toBe(
      "This account was deleted. There’s nothing left to download, and nothing was kept.",
    );
    expect(downloadView({ status: "failed", code: "TokenRefused", reached: reading(0) }, { web: false }).line).toBe(
      "Your account’s sign-in was refused, so nothing was made. Sign in again, then try again.",
    );
    expect(downloadView({ status: "failed", code: "HistoryUnknown", reached: reading(0) }, { web: false }).line).toBe(
      "Your Sylo isn’t connected yet. Nothing was made. Try again once it is.",
    );
    expect(downloadView({ status: "failed", code: "ErasedWhilePacking", reached: reading(40, 300) }, { web: false }).line).toBe(
      "A side chat was erased while your data was being packed. Nothing was kept. Try again.",
    );
  });
});
