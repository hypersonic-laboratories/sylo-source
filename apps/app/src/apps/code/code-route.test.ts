// Remote became Code (the route /code, the app id still `remote`). Every address handed out before keeps opening the same thing, for good: the route files under
// src/app/remote redirect to Code's, and the query and hash go with them.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { codeHref, codeLink } from "./code-route";

// TypeScript's own reader: the app's tests have no Node types.
function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

const read = (relative: string) => ts.sys.readFile(pathOf(relative)) ?? "";

describe("where an old Remote address lands", () => {
  it("opens Code for /remote and the session for /remote/<id>", () => {
    expect(codeHref()).toBe("/code");
    expect(codeHref([])).toBe("/code");
    expect(codeHref(["r000000000000000d"])).toBe("/code/r000000000000000d");
    expect(codeHref(["new"])).toBe("/code/new");
    expect(codeHref(["settings"])).toBe("/code/settings");
  });

  it("keeps the query and the hash", () => {
    expect(codeHref(undefined, { fixture: "twin" })).toBe("/code?fixture=twin");
    expect(codeHref(["run 1"], { x: "1" }, "#h")).toBe("/code/run%201?x=1#h");
    expect(codeHref(["a"], { s: ["1", "2"] })).toBe("/code/a?s=1&s=2");
    expect(codeHref(["a"], {}, "#")).toBe("/code/a");
    expect(codeHref(["a"], {}, "top")).toBe("/code/a#top");
  });
});

describe("an old Remote link the system opens the app with", () => {
  it("opens Code at its new address, with its query", () => {
    expect(codeLink("/remote")).toBe("/code");
    expect(codeLink("remote")).toBe("/code");
    expect(codeLink("/remote/s4")).toBe("/code/s4");
    expect(codeLink("sylo://remote/focus?fixture=twin")).toBe("/code/focus?fixture=twin");
    expect(codeLink("sylo-dev:///remote/abc#h")).toBe("/code/abc#h");
  });

  it("leaves every other link alone", () => {
    for (const link of ["/code", "/remotely", "/things/remote", "sylo://notice?k=card", "/", "https://example.com/remote"]) {
      expect(codeLink(link), link).toBeUndefined();
    }
  });

  it("is what the native link handler tries first", () => {
    expect(read("../../app/+native-intent.ts")).toMatch(/codeLink\(link\.path\)/);
  });
});

describe("the route files", () => {
  const exists = (relative: string) => ts.sys.fileExists(pathOf(relative));

  it("redirect /remote and /remote/<anything> to Code, outside the tabs", () => {
    expect(read("../../app/remote/index.tsx")).toContain("codeHref(");
    expect(read("../../app/remote/[...rest].tsx")).toContain("codeHref(rest, query");
    expect(exists("../../app/(app)/remote/index.tsx")).toBe(false);
  });

  it("make /code the real address", () => {
    for (const page of ["index", "[id]", "new", "settings", "_layout"]) expect(exists(`../../app/(app)/code/${page}.tsx`), page).toBe(true);
  });
});
