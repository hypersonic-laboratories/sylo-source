// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// What a node test can't run of "Save it for me": the iOS store's attributes, the words the Kit screen says before and after a tap, and what the
// app does at launch. The store's logic is tested in the app (core/recovery/kit-store.test.ts, recovery.test.ts, kit/flow-keep.test.ts).
const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

describe("the iOS Kit item", () => {
  it("is synchronizable and readable only while the phone is unlocked, never after the first unlock", () => {
    const swift = code("modules/sylo-kit-store/ios/SyloKitStoreModule.swift");
    expect(swift).toContain("kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlocked,");
    expect(swift).not.toMatch(/AfterFirstUnlock/);
    expect(swift).toContain("item[kSecAttrSynchronizable as String] = true");
    // never this-device-only: that would keep it out of iCloud Keychain
    expect(swift).not.toMatch(/ThisDeviceOnly/);
  });

  it("tells the app when the screen is recorded or mirrored", () => {
    const swift = code("modules/sylo-kit-store/ios/SyloKitStoreModule.swift");
    expect(swift).toContain('Events("onCaptureChange")');
    expect(swift).toContain("UIScreen.capturedDidChangeNotification");
    expect(swift).toContain(".screen.isCaptured");
    // the scene's own capture state too, on the iOS versions that have it (a screen that says "not captured" does not clear a scene that says it is)
    expect(swift).toContain("scene.traitCollection.sceneCaptureState == .active");
  });
});

describe("the Emergency Kit screen", () => {
  const kit = code("src/features/onboarding/kit/EmergencyKit.tsx");

  it("says where Save it for me puts the Kit as what we know, never that it synced or that iCloud Keychain is on, with the risk before the tap", () => {
    const flow = code("src/features/onboarding/kit/flow.ts");
    expect(flow).toContain("return t`Saved to your phone’s secure store. It syncs to your other Apple devices if iCloud Keychain is on.`;");
    expect(flow).toContain("return t`Saved to your Google account’s end-to-end encrypted backup, if backup is on.`;");
    expect(flow).toContain("return t`Anyone who gets into your Apple account and knows one of your device passcodes could use this to open your Sylo.`;");
    expect(flow).toContain("return t`Anyone who gets into your Google account and knows one of your device passcodes could use this to open your Sylo.`;");
    expect(flow).not.toMatch(/Kept in|Backed up to|Kept on this phone|screen lock/);
    // what VoiceOver and TalkBack read says the same and no more: where it goes, and that it syncs only if the account's backup is on
    expect(kit).toContain(
      "accessibilityHint={t`Saves your Emergency Kit to your phone's secure store, which syncs if iCloud Keychain or Google backup is on`}",
    );
    expect(kit).not.toMatch(/get back in if you lose this phone|keeps your Emergency Kit safe/i);
    // the lines sit above the button, and the button only once the words were looked at
    expect(kit).toContain("{keepLines.where} {keepLines.risk}");
    expect(kit.indexOf("{keepLines.where}")).toBeLessThan(kit.indexOf("label={t`Save it for me`}"));
    expect(kit).toContain("if (!view.seen) return <View style={styles.placeholder} />;");
  });

  it("warns before the share sheet opens for Save a copy", () => {
    expect(code("src/features/onboarding/kit/flow.ts")).toContain("t`Anyone who gets this file can open your Sylo. Keep it somewhere private.`");
    expect(kit).toContain("Alert.alert(t`Save a copy`, copyWarning()");
    expect(kit).toContain("onPress={() => askCopy(() => void saveCopy(words)");
  });

  it("says so when Save a copy could not open the share sheet", () => {
    expect(kit).toContain("const copyFailedLine = () => t`Couldn’t open the share sheet. Try again.`;");
    expect(kit).toContain("void saveCopy(words).then((shared) => setCopyFailed(!shared))");
    expect(kit).toContain("{copyFailedLine()}");
  });
});

describe("the copy of the Kit's PDF", () => {
  it("gets a random name and, on iOS, complete file protection before the share sheet reads it", () => {
    const copy = code("src/features/kit/kitCopy.ts");
    expect(copy).toContain("kitCopyName()");
    expect(code("src/features/kit/kitCopyName.ts")).toContain("randomBytes(8)");
    expect(copy).not.toContain("name: KIT_PDF_NAME");
    expect(copy).toContain("protectFile");
    const swift = code("modules/sylo-kit-store/ios/SyloKitStoreModule.swift");
    expect(swift).toContain("[.protectionKey: FileProtectionType.complete]");
    expect(code("src/ui/shareFile.ts")).toContain("await written?.(out.uri);");
  });

  it("is swept after the sheet by the linger (features/kit/kitCopyLinger.test.ts), and by name at the next launch", () => {
    expect(code("src/features/kit/kitCopy.ts")).toContain("sweepAfterShare(Platform.OS, sweepKitCopy);");
    expect(code("src/features/kit/kitCopyLinger.ts")).toContain("export const ANDROID_LINGER_MS = 10 * 60_000;");
    // and not by closing the Kit screen on Android
    expect(code("src/features/onboarding/kit/EmergencyKit.tsx")).toContain("sweepsOnLeaving(Platform.OS) ? sweepKitCopy : undefined");
  });
});

describe("the Recovery words page in Settings", () => {
  const screen = code("src/core/recovery/recovery-words-screen.tsx");
  const lines = code("src/core/recovery/lines.ts");

  it("says the saved Kit is removed only once the store says it is gone, and says when it could not be", () => {
    expect(screen).toContain('kit.remove().then((gone) => setSaved(gone ? "removed" : "failed"))');
    expect(screen).not.toMatch(/\.forget\(\)/);
    expect(lines).toContain("t`Couldn't remove it. Try again.`");
    expect(screen).toContain("{removeKitFailedLine()}");
  });

  it("saves new words to the account first, and says on the line that no removes the saved Kit once they are saved", () => {
    expect(screen).toContain("saveNewWords(recovery, now.shown, choice)");
    expect(screen).toContain("{unreplacedKitLine(Platform.OS)}");
    // a phone that can't say whether a Kit is saved is not asked, and is told what will happen
    expect(screen).toContain("unknownKitLine()");
    expect(screen).toContain("unbackedKitLine()");
    // one save at a time
    expect(screen).toContain("if (saving.current.busy) {");
    expect(lines).toContain("Not replaced: the saved Emergency Kit is removed from this phone and your other Apple devices once these words are saved");
    expect(lines).not.toContain("will keep your old words");
  });
});

describe("the app at launch", () => {
  it("removes a copy of the Kit's PDF a killed app left in the cache, on a phone", () => {
    const layout = code("src/app/_layout.tsx");
    expect(layout).toContain('if (Platform.OS !== "web") sweepKitCopy();');
  });
});

describe("the words covered while the screen is captured", () => {
  it("by the card that shows them and by the settings words screen", () => {
    expect(code("src/features/kit/KitCard.tsx")).toContain("const captured = useScreenCaptured();");
    expect(code("src/core/recovery/recovery-words-screen.tsx")).toContain("useBackgrounded()");
    expect(code("src/core/device/secure-screen.ts")).toContain("return away || captured;");
  });
});
