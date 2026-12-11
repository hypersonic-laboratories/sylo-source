// The Library became Drive (the route /drive, the app id still `library`). Every address handed out before keeps opening the same thing, for good: the route
// files under src/app/library redirect to Drive's, and the query goes with them.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { driveHref, driveLink, fileHref } from "./drive-route";

// TypeScript's own reader: the app's tests have no Node types, so no fileURLToPath. On Windows a file URL's path is /B:/..., read without that slash.
function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

const read = (relative: string) => ts.sys.readFile(pathOf(relative)) ?? "";

describe("where an old Library address lands", () => {
  it("opens Drive for /library, and the item for /library/<id>", () => {
    expect(driveHref()).toBe("/drive");
    expect(driveHref(undefined, {})).toBe("/drive");
    expect(driveHref("porter-k7q2")).toBe("/drive/porter-k7q2");
    expect(driveHref("doc-pic1Sunset0Hills4Lisbo")).toBe("/drive/doc-pic1Sunset0Hills4Lisbo");
  });

  it("keeps the query: a filter, a search, an open item, a dev state", () => {
    expect(driveHref(undefined, { filter: "photos", q: "pepper pot" })).toBe("/drive?filter=photos&q=pepper%20pot");
    expect(driveHref("photo-pepper", { zoom: "2" })).toBe("/drive/photo-pepper?zoom=2");
    expect(driveHref(undefined, { select: ["a", "b"] })).toBe("/drive?select=a&select=b");
    expect(driveHref("x", { gone: undefined })).toBe("/drive/x");
  });

  it("encodes an id so a stray character cannot change the address", () => {
    expect(driveHref("a b?c")).toBe("/drive/a%20b%3Fc");
    expect(driveHref(["a", "b"])).toBe("/drive/a/b");
  });
});

describe("an old Library link the system opens the app with", () => {
  it("opens Drive at its new address, with its query", () => {
    expect(driveLink("/library")).toBe("/drive");
    expect(driveLink("library")).toBe("/drive");
    expect(driveLink("/library/porter-k7q2")).toBe("/drive/porter-k7q2");
    expect(driveLink("sylo://library/porter-k7q2?zoom=2")).toBe("/drive/porter-k7q2?zoom=2");
    expect(driveLink("sylo-dev:///library?filter=photos")).toBe("/drive?filter=photos");
    expect(driveLink("/library#top")).toBe("/drive#top");
  });

  it("leaves every other link alone", () => {
    for (const link of ["/drive", "/librarything", "/things/library", "sylo://notice?k=card", "/pairing", "/", "https://example.com/library"]) {
      expect(driveLink(link), link).toBeUndefined();
    }
  });

  it("is what the native link handler tries first", () => {
    expect(read("../../app/+native-intent.ts")).toMatch(/driveLink\(link\.path\)/);
  });
});

describe("the route files", () => {
  const exists = (relative: string) => ts.sys.fileExists(pathOf(relative));

  it("redirect /library and /library/<id> to Drive with the query, outside the tabs (a tab named library would be a second Drive)", () => {
    for (const file of ["../../app/library/index.tsx", "../../app/library/[id].tsx"]) {
      const text = read(file);
      expect(text, file).toMatch(/<Redirect href=\{(driveHref|fileHref)\(/);
      expect(text, file).toContain("useLocalSearchParams");
    }
    expect(exists("../../app/(app)/library/index.tsx")).toBe(false);
    expect(exists("../../app/(app)/library/_layout.tsx")).toBe(false);
  });

  it("have Drive's own pages at /drive", () => {
    for (const file of ["index", "_layout"]) {
      expect(read(`../../app/(app)/drive/${file}.tsx`), file).toContain(`lateScreen("(app)/drive/${file}")`);
    }
  });

  it("show a file full screen on a root route over the shell, so the tab bar is never over it; /drive/<id> redirects there", () => {
    expect(read("../../app/file/[id].tsx")).toContain('lateScreen("file/[id]")');
    expect(read("../../lazy/screens.ts")).toContain('"file/[id]"');
    expect(read("../../app/(app)/drive/[id].tsx")).toMatch(/<Redirect href=\{fileHref\(/);
    expect(read("../../app/_layout.tsx")).toMatch(/name="file\/\[id\]"/);
    expect(exists("../../app/(app)/file/[id].tsx")).toBe(false);
  });
});

describe("fileHref", () => {
  it("is a file's root route with its query, and Drive's page without an id", () => {
    expect(fileHref("porter-k7q2", { zoom: "2" })).toBe("/file/porter-k7q2?zoom=2");
    expect(fileHref(undefined)).toBe("/drive");
  });
});
