// The opener of the files a coding session's words name belongs to that session's thread: a link anywhere else, the main chat's included, opens nothing
// from a session's computer, whichever thread is mounted beside it. Nothing here can render a screen, so these read what each piece of code holds.
import { createElement, use } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { type FileLinkOpener, FileLinks, openFileLink } from "@/fx/file-link";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

describe("the opener of a session's files", () => {
  it("is the context a thread hands down, so none outside it has one", () => {
    const open = vi.fn<FileLinkOpener>();
    let seen: FileLinkOpener | undefined;
    const Probe = () => {
      seen = use(FileLinks);
      return null;
    };
    renderToStaticMarkup(createElement(FileLinks, { value: open }, createElement(Probe)));
    expect(seen).toBe(open);
    // a link outside any thread that has one finds none, and opens nothing
    renderToStaticMarkup(createElement(Probe));
    expect(seen).toBeUndefined();
    expect(openFileLink(seen, "notes.md")).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("is kept nowhere a link outside the thread could reach it: no module holds one, and the chat's own link opener does not look for one", () => {
    const link = read("../../fx/file-link.ts");
    expect(link).not.toMatch(/^let\s/m);
    expect(link).not.toMatch(/setFileLinkOpener/);
    // the main chat's links: `openLink` is the default of `LinkOpen`, and it opens no file
    const stream = read("../../fx/StreamingText.tsx");
    expect(stream).not.toMatch(/from "\.\/file-link"/);
    expect(stream).not.toMatch(/openFileLink/);
  });

  it("is the thread's own: handed to the frame that asks before a link opens, and to the file the thread shows", () => {
    expect(read("./thread/ThreadView.tsx")).toMatch(/openFile,\s*resend/);
    expect(read("./thread/ThreadView.tsx")).toMatch(/<FileHost session=\{session\} openFile=\{openFile\} \/>/);
    expect(read("../../features/chat/ThreadFrame.tsx")).toMatch(/<AskBeforeOpening openFile=\{value\.openFile\}>/);
    expect(read("../../features/chat/ui/AskBeforeOpening.tsx")).toMatch(/openFileLink\(openFile, href\)/);
    expect(read("./FileHost.tsx")).toMatch(/<FileLinks value=\{openFile\}>/);
    // not mounted-and-forgotten: the host sets nothing global as it comes and goes
    expect(read("./FileHost.tsx")).not.toMatch(/setFileLinkOpener|useEffect\([^)]*open/);
  });

  it("shows a file coming, or failed, in the viewer the file will open in (the right side panel on a wide window), never a sheet of its own first", () => {
    const host = read("./FileHost.tsx");
    expect(host).toContain("<FilePreview file={file} onClose={leave}");
    expect(host).not.toContain("DetailSheet");
  });
});
