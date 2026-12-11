// Where the web writes the archive and how it hands it over: a Blob gathered a chunk at a time and read back from where each part lies,
// a download through a link let go of a moment after, and nothing kept in the page once it is emptied. The page's document is stood in
// for.
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearExports, exportFiles, type WebFile } from "./export-files.web";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the archive's file on the web", () => {
  it("gathers what is appended, reads it back from where it lies, and is whole once closed", async () => {
    const file = (await exportFiles.create("Sylo export.zip")) as WebFile;
    await file.sink.append(utf8("hello "));
    await file.sink.append(new Uint8Array(1024 * 1024));
    await file.sink.append(utf8("world"));
    expect(new TextDecoder().decode(await file.sink.read(0, 6))).toBe("hello ");
    expect(new TextDecoder().decode(await file.sink.read(6 + 1024 * 1024, 5))).toBe("world");
    await file.close();
    expect(file.blob?.size).toBe(11 + 1024 * 1024);
    expect(file.blob?.type).toBe("application/zip");
    clearExports();
    expect(file.blob).toBeUndefined();
  });

  it("downloads it through a link that is let go of a moment after", async () => {
    vi.useFakeTimers();
    const clicked: string[] = [];
    const revoked: string[] = [];
    const link = { href: "", download: "", click: () => clicked.push(link.download), remove: () => undefined };
    vi.stubGlobal("document", { createElement: () => link, body: { appendChild: () => undefined } });
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: (url: string) => revoked.push(url) });
    const file = await exportFiles.create("Sylo export.zip");
    await file.sink.append(utf8("PK"));
    await file.close();
    expect(await exportFiles.handOver(file, "Sylo export.zip", "application/zip")).toBe("downloaded");
    expect(clicked).toEqual(["Sylo export.zip"]);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(revoked).toEqual(["blob:x"]);
  });

  it("asks the desktop window where the download went, and shows it, without naming a path; a browser tab has no way to", async () => {
    expect(await exportFiles.saved?.(1)).toBeUndefined();
    expect(await exportFiles.reveal?.()).toBe(false);
    const sent: Array<[string, unknown]> = [];
    const invoke = (command: string, args: unknown) => {
      sent.push([command, args]);
      return command === "saved_file" ? { ok: true, name: "Sylo export x.zip", folder: "Downloads", manager: "Finder" } : { ok: true };
    };
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    expect(await exportFiles.saved?.(5)).toEqual({ name: "Sylo export x.zip", folder: "Downloads", manager: "Finder" });
    expect(await exportFiles.reveal?.()).toBe(true);
    expect(sent).toEqual([
      ["saved_file", { since: 5 }],
      ["saved_reveal", {}],
    ]);
  });
});
