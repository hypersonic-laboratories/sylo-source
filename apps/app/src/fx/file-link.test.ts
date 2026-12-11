// A reply's link to a file: which addresses name one, what is taken off them, and that nothing opens while no screen has said how.
import { describe, expect, it, vi } from "vitest";

import { filePathOf, linkTargetOf, openFileLink } from "./file-link";

describe("the path a link names", () => {
  it("reads a relative, home and absolute path as written", () => {
    expect(filePathOf("notes/sync-fix.md")).toBe("notes/sync-fix.md");
    expect(filePathOf("./notes/a.md")).toBe("./notes/a.md");
    expect(filePathOf("../shared/a.md")).toBe("../shared/a.md");
    expect(filePathOf("~/Developer/app/a.md")).toBe("~/Developer/app/a.md");
    expect(filePathOf("/Users/maya/app/a.png")).toBe("/Users/maya/app/a.png");
  });

  it("takes a line, a column, a query and an anchor off", () => {
    expect(filePathOf("src/queue.ts:42")).toBe("src/queue.ts");
    expect(filePathOf("src/queue.ts:42:7")).toBe("src/queue.ts");
    expect(filePathOf("src/queue.ts#L10-L20")).toBe("src/queue.ts");
    expect(filePathOf("notes/a.md?raw=1#top")).toBe("notes/a.md");
  });

  it("decodes percent signs, and refuses a malformed one", () => {
    expect(filePathOf("notes/my%20notes.md")).toBe("notes/my notes.md");
    expect(filePathOf("notes/%E0%A4%A.md")).toBeUndefined();
    expect(filePathOf("notes/a%00b.md")).toBeUndefined();
    expect(filePathOf("notes/a%0Ab.md")).toBeUndefined();
  });

  it("reads a file address of this machine and no other", () => {
    expect(filePathOf("file:///Users/maya/app/a.pdf")).toBe("/Users/maya/app/a.pdf");
    expect(filePathOf("file://localhost/Users/maya/a.pdf")).toBe("/Users/maya/a.pdf");
    expect(filePathOf("file://other-machine/share/a.pdf")).toBeUndefined();
    expect(filePathOf("FILE:///Users/maya/a%20b.pdf#L3")).toBe("/Users/maya/a b.pdf");
  });

  it("is not a file for the web, mail, a phone, this app's own scheme or anything with another scheme", () => {
    for (const href of [
      "https://example.com/a.md",
      "http://example.com/a.md",
      "mailto:a@b.co",
      "tel:+15551234567",
      "sylo://message/41",
      "javascript:alert(1)",
      "data:text/html,hi",
      "C:\\Users\\a\\b.md",
      "//example.com/a.md",
    ]) {
      expect(filePathOf(href), href).toBeUndefined();
    }
  });

  it("names no file when there is no name", () => {
    for (const href of ["", "   ", "#top", "?x=1", "notes/", ":42"]) {
      expect(filePathOf(href), href).toBeUndefined();
    }
  });
});

describe("a link to a folder", () => {
  it("is a path with its trailing slash taken off, said to be a folder, and no file's path", () => {
    expect(linkTargetOf("src/")).toEqual({ path: "src", folder: true });
    expect(linkTargetOf("~/proj/docs//")).toEqual({ path: "~/proj/docs", folder: true });
    expect(linkTargetOf("/Users/maya/proj/src/:12")).toEqual({ path: "/Users/maya/proj/src", folder: true });
    expect(linkTargetOf("file:///Users/maya/proj/src/")).toEqual({ path: "/Users/maya/proj/src", folder: true });
    expect(linkTargetOf("src/queue.ts:42")).toEqual({ path: "src/queue.ts", folder: false });
    expect(linkTargetOf("docs")).toEqual({ path: "docs", folder: false });
    expect(filePathOf("src/")).toBeUndefined();
  });

  it("names nothing for the root alone, a bare slash or a malformed address", () => {
    for (const href of ["/", "//", "https://example.com/dir/", "mailto:a@b.co", "src%2/", ""]) {
      expect(linkTargetOf(href), href).toBeUndefined();
    }
  });

  it("tells the opener it is a folder, and says nothing of it for a path that may be either", () => {
    const open = vi.fn();
    expect(openFileLink(open, "src/")).toBe(true);
    expect(open).toHaveBeenCalledWith("src", undefined, { folder: true });
    expect(openFileLink(open, "docs")).toBe(true);
    expect(open).toHaveBeenLastCalledWith("docs", undefined);
  });
});

describe("opening it", () => {
  it("opens nothing where no thread has said how", () => {
    expect(openFileLink(undefined, "notes/a.md")).toBe(false);
  });

  it("hands the path to the opener it is given, and only for a file", () => {
    const open = vi.fn();
    expect(openFileLink(open, "notes/a.md:3")).toBe(true);
    expect(open).toHaveBeenCalledWith("notes/a.md", undefined);
    expect(openFileLink(open, "https://example.com")).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("tells the opener the folder of the file a link is in, which a relative path is read from", () => {
    const open = vi.fn();
    expect(openFileLink(open, "b.md", "~/proj/docs")).toBe(true);
    expect(open).toHaveBeenCalledWith("b.md", "~/proj/docs");
  });
});
