// `/apps` with no app in the address used to fall through to the one dynamic route under it (`[id]`) with no id, and opened `/apps/undefined` ("This app can't open right
// now"). The folder's index route answers it instead: this holds that route, its screen and the late table's entry for it, so the bare address always has somewhere to go.
// It lives outside src/app on purpose: Expo Router bundles every module under its root, and a test there would pull its imports (and vitest) into the web export.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

const text = (relative: string): string => ts.sys.readFile(pathOf(relative)) ?? "";

describe("the /apps route", () => {
  it("is an index route of the folder that holds the app screens, not the dynamic [id] route with no id", () => {
    expect(text("../app/(app)/apps/index.tsx")).toContain('lateScreen("(app)/apps/index")');
  });

  it("draws a screen that sends the person back to the chat, never an app of its own", () => {
    const screen = text("../screens/(app)/apps/index.tsx");
    expect(screen).toContain('<Redirect href="/chat" />');
    expect(screen).not.toContain("useLocalSearchParams");
  });

  it("is in the late table the web fetches its screens from", () => {
    expect(text("./screens.ts")).toMatch(/^ {2}"\(app\)\/apps\/index": \(\) => s\d+,$/m);
  });
});
