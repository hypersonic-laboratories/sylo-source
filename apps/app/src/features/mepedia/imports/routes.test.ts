// One import, one view: every way an import is started lands in the Importing view, and a source an import made opens it again.
import { describe, expect, it } from "vitest";

import type { LocalImport } from "../../chat/paste/import-desk";
import { originOf, sourcePath } from "../../chat/paste/import-words";
import { IMPORT_PICK } from "../assistants";
import { afterStart, importingHref, sourceHome } from "./routes";

const entry = (over: Partial<LocalImport> = {}): LocalImport => ({
  importId: "i1",
  id: "p:i1",
  surface: "screen",
  thread: null,
  at: 1,
  from: "chatgpt",
  lines: 559,
  parts: 13,
  received: 0,
  status: "sending",
  again: false,
  ...over,
});

describe("where an import goes once it is started", () => {
  const ways = [
    ...IMPORT_PICK.map((from) => ({ way: `a quick paste from ${from}`, entry: entry({ from: originOf(from) }) })),
    ...IMPORT_PICK.map((from) => ({ way: `a full history from ${from}`, entry: entry({ from: originOf(from), full: true }) })),
    { way: "a file", entry: entry({ from: originOf("file") }) },
    { way: "a file, full", entry: entry({ from: originOf("file"), full: true }) },
  ];
  it.each(ways)("$way goes straight into the Importing view, with no page between", ({ entry: each }) => {
    expect(afterStart(each)).toBe("/mepedia/importing");
    expect(afterStart({ ...each, status: "made" })).toBe("/mepedia/importing");
  });

  it("stays on Import when the paste was turned away, where it can be tried again", () => {
    expect(afterStart(entry({ status: "refused", code: "busy", again: true }))).toBeUndefined();
    expect(afterStart(undefined)).toBeUndefined();
  });
});

describe("where a source goes", () => {
  it("opens an import in its Importing view, whatever app it came from", () => {
    for (const from of ["chatgpt", "claude", "gemini", "muse", "meta", "file", "unknown"]) {
      expect(sourceHome({ kind: "import", source: `s-${from}` })).toBe(`/mepedia/importing?source=s-${from}`);
    }
  });

  it("opens anything else on its own screen", () => {
    for (const kind of ["message", "conversation", "entry", "document", "file", "email", "attachment"]) {
      expect(sourceHome({ kind, source: "abc" })).toBe("/mepedia/sources/abc");
    }
  });

  it("is the same address the bar, a chat bubble and the source's own address use", () => {
    expect(importingHref("abc")).toBe(sourcePath("abc"));
    expect(importingHref()).toBe("/mepedia/importing");
  });

  it("puts only the source's opaque id in the route", () => {
    expect(importingHref("a b/c")).toBe("/mepedia/importing?source=a%20b%2Fc");
  });
});
