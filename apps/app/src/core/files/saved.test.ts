import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";

import type { FilesEvent } from "../chat/store.ts";
import { newSavedFiles, SAVED_FRESH_MS } from "./saved.ts";

const NOW = Date.parse("2026-10-22T12:00:00.000Z");
const file = (over: Partial<FileRef> = {}): FileRef => ({
  id: "f1AAAAAAAAAAAAAAAAAAAA",
  name: "invoice.pdf",
  media: "application/pdf",
  size: 10,
  sha256: "A".repeat(43),
  source: { kind: "download", origin: "https://example.com" },
  at: new Date(NOW - 1000).toISOString(),
  waiting: false,
  words: false,
  ...over,
});
const kept = (f: FileRef): FilesEvent => ({ kind: "file", file: f }) as FilesEvent;
const page = (files: FileRef[]): FilesEvent => ({ kind: "files_page", requestId: "r", outcome: "answered", files }) as FilesEvent;

describe("newSavedFiles", () => {
  it("notes a download kept just now", () => {
    expect(newSavedFiles().see(kept(file()), NOW)).toEqual({ id: "f1AAAAAAAAAAAAAAAAAAAA", name: "invoice.pdf", waiting: false, file: file() });
  });

  it("does not call a file that waits for its key saved: it is noted as not saved yet, and as saved once it is", () => {
    const saved = newSavedFiles();
    expect(saved.see(kept(file({ waiting: true })), NOW)).toMatchObject({ waiting: true });
    // told again while it still waits: nothing new
    expect(saved.see(kept(file({ waiting: true })), NOW + 500)).toBeUndefined();
    expect(saved.see(kept(file({ waiting: false })), NOW + 1000)).toMatchObject({ waiting: false });
    // and once only
    expect(saved.see(kept(file({ waiting: false })), NOW + 2000)).toBeUndefined();
  });

  it("says nothing of a file the Library already listed", () => {
    const saved = newSavedFiles();
    saved.see(page([file()]), NOW);
    expect(saved.see(kept(file()), NOW)).toBeUndefined();
  });

  it("says nothing of a file kept by anything but a download", () => {
    for (const source of [{ kind: "output" }, { kind: "attachment" }, { kind: "document" }, { kind: "device" }] as const) {
      expect(newSavedFiles().see(kept(file({ source })), NOW)).toBeUndefined();
    }
  });

  it("says nothing of an old download this device first hears of now", () => {
    const old = file({ at: new Date(NOW - SAVED_FRESH_MS - 1).toISOString() });
    expect(newSavedFiles().see(kept(old), NOW)).toBeUndefined();
  });

  it("ignores every other event", () => {
    expect(newSavedFiles().see({ kind: "file_gone", id: "f1AAAAAAAAAAAAAAAAAAAA" } as FilesEvent, NOW)).toBeUndefined();
  });
});
