// The screens a person copies from write the device clipboard through the one writer, `writeDeviceClipboard` (or `useCopy` for a button), never
// through expo-clipboard's write directly: its web fallback answers false without throwing, and a screen would show "Copied" over an empty clipboard.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";

// the app's tests have no Node types: the one call these checks make, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const readFileSync = fs.readFileSync;
const join = (...parts: string[]) => parts.join("/").replace(/\/{2,}/gu, "/");

const ROOT = filePathOf(new URL("../../../../../", import.meta.url));

/** expo-clipboard's writes. Its reads (getStringAsync, hasStringAsync) are not the app's copy path and stay where they are. */
const EXPO_WRITE = /\b(?:setStringAsync|setString|setImageAsync|setUrlAsync)\b/u;

describe("the screens the person copies from go through it", () => {
  const read = (file: string) => readFileSync(join(ROOT, "apps/app/src", file), "utf8");

  it("the message menu's Copy and Share write through the one writer and never reach expo-clipboard", () => {
    const text = read("features/chat/MessageMenu.tsx");
    expect(text).not.toMatch(/expo-clipboard|setStringAsync/u);
    expect(text).toMatch(/writeDeviceClipboard/u);
    expect(text).toMatch(/copyMessageWords/u);
  });

  it("the code view's Copy writes through useCopy and never reaches expo-clipboard", () => {
    const text = read("features/chat/cards/artifacts/CodeView.tsx");
    expect(text).not.toMatch(/expo-clipboard|setStringAsync/u);
    expect(text).toMatch(/useCopy\(\)/u);
  });

  it("the Vault's secret copy writes through it, marked sensitive, and its buttons say what happened", () => {
    const copy = read("features/vault/clipboard.ts");
    expect(copy).not.toMatch(EXPO_WRITE);
    expect(copy).toMatch(/writeDeviceClipboard\(secret, \{ sensitive: true \}\)/u);
    for (const file of ["features/vault/useSecret.ts", "features/vault/useCode.ts"]) {
      // quiet: the Vault says its own words for a copy that landed ("Code copied. Clears in 1 minute.")
      expect(read(file), file).toMatch(/useCopy\(copySecret, \{ quiet: true \}\)/u);
    }
    expect(read("features/vault/parts.tsx")).toMatch(/copyLabel\(/u);
  });

  it("the Vault's kept number is forgotten on the line ending, on leaving the foreground, and on unmount", () => {
    const hook = read("features/vault/useSecret.ts");
    expect(hook).toMatch(/checked\.current\.phase\(copyPhase\)/u);
    expect(hook).toMatch(/checked\.current\.appState\(/u);
    expect(hook).toMatch(/checked\.current\.drop\(\)/u);
  });

  it("the other Copy buttons do too", () => {
    const screens = [
      "apps/code/Banners.tsx",
      "core/diagnostics/developer-screen.tsx",
      "features/chat/ui/UiQuote.tsx",
      "features/chat/cards/artifacts/documentExport.ts",
      "features/chat/cards/phone/handoff.ts",
      "features/chat/onboarding/device.ts",
      "features/chrome/ChromeBody.tsx",
      "features/mepedia/ArticleScreen.tsx",
      "features/mepedia/ImportScreen.tsx",
      "features/mepedia/deep/DeepImport.tsx",
      "features/onboarding/where/parts.tsx",
      "features/settings/ChannelSheet.tsx",
      "features/settings/ChatGptLink.tsx",
      "features/settings/HelpScreen.tsx",
    ];
    for (const file of screens) {
      expect(read(file), file).not.toMatch(EXPO_WRITE);
    }
  });
});
