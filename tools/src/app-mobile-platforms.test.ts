// What one phone does that the other doesn't, read from the screens' sources (the app's node tests render none of them): Stop's question may turn
// with an iPhone held in landscape, Import's field rides above Android's keyboard, the QR scanners ask past Android's first refusal, and the search
// hides what is under it from TalkBack.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = "apps/app/src";
/** A source file with its comments taken out: comments are not code. */
const code = (file: string) =>
  readFileSync(join(ROOT, SRC, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/[^\n]*$/gm, "");

describe("Stop's question on the task's browser", () => {
  it("is a Modal that may turn to landscape, as the screen under it does on a phone", () => {
    const screen = code("features/chat/browser/takeover/TakeoverScreen.tsx");
    // (to the dialog's first view: an arrow in the Modal's props ends no tag)
    const modals = screen.match(/<Modal\b[\s\S]*?<View/g) ?? [];
    expect(modals).toHaveLength(1);
    // biome-ignore lint/security/noSecrets: a line of source code, which only looks random to the check.
    expect(modals[0]).toContain('supportedOrientations={["portrait", "landscape"]}');
    expect(screen).toContain("useLandscapeAllowed();");
  });
});

describe("Import memories", () => {
  it("scrolls in the keyboard-aware scroller, so the field to paste into stays above the keyboard on Android too", () => {
    const screen = code("features/mepedia/ImportScreen.tsx");
    expect(screen).toMatch(/<KeyboardAwareScrollView\s+key=\{scrollKey\}/);
    expect(screen).not.toMatch(/<ScrollView\b/);
    // iOS's own keyboard insets would add to the scroller's: one of them only
    // biome-ignore lint/security/noSecrets: a line of source code, which only looks random to the check.
    expect(screen).not.toContain("automaticallyAdjustKeyboardInsets");
    expect(screen).toContain("onScroll={edge.worklet as never}");
  });
});

describe("the QR scanners", () => {
  it("both ask for the camera through useCameraAsk, never by reading the permission themselves", () => {
    for (const file of ["features/pairing/ScanCode.native.tsx", "features/vault/ScanKey.native.tsx"]) {
      const scanner = code(file);
      expect(scanner, file).toContain("useCameraAsk()");
      expect(scanner, file).not.toContain("useCameraPermissions");
      expect(scanner, file).not.toContain("canAskAgain");
    }
  });
});

describe("the search over the app", () => {
  it("hides the app and the sidebar under it from the screen reader, with side chats on or off", () => {
    const drawer = code("features/sidechats/SideDrawer.tsx");
    expect(drawer).toContain("const hides = readerHides(open, searching);");
    // biome-ignore lint/security/noSecrets: a line of source code, which only looks random to the check.
    expect(drawer).toContain('importantForAccessibility={hides.sidebar ? "no-hide-descendants" : "auto"}');
    // biome-ignore lint/security/noSecrets: a line of source code, which only looks random to the check.
    expect(drawer).toContain('importantForAccessibility={hides.app ? "no-hide-descendants" : "auto"}');
    const plain = drawer.slice(drawer.indexOf("if (!RELEASE.chat.sideChats)"), drawer.indexOf("return <Drawer>"));
    expect(plain).toMatch(/importantForAccessibility=\{searching \? "no-hide-descendants" : "auto"\}[^>]*>\s*\{children\}/);
  });
});
