// "Whose hold" is decided in one place (./holder.ts `holderOf`): no screen words a held task from what this device happened to see. These read the sources, since the
// screens are React Native components the node tests do not render.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  existsSync(path: string): boolean;
  readdirSync(path: string, options: { recursive: true }): string[];
};
const root = filePathOf(new URL("../../", import.meta.url));
const read = (path: string): string => fs.readFileSync(`${root}${path}`, "utf8");

const sources = fs.readdirSync(root, { recursive: true }).filter((path) => /\.(ts|tsx)$/u.test(path) && !/\.test\.(ts|tsx)$/u.test(path));

describe("whose hold a held task is", () => {
  it("is not read from what this device saw of its own views: the cross-view map, its reader and its hook are gone", () => {
    for (const path of sources) {
      const code = read(path);
      expect(code, path).not.toMatch(/subscribeHolds|#holdKnown|useHeldElsewhere|\.heldElsewhere\(/u);
    }
    expect(fs.existsSync(`${root}features/chat/browser/live/use-held.ts`)).toBe(false);
  });

  it("is told by holderOf in every file that words a hold (none says 'You have control' of a task without asking whose it is)", () => {
    const words = [
      "features/background/task.ts",
      "features/things/live-model.ts",
      "features/chat/browser/live/status.ts",
      "features/sylo/browserRows.ts",
      "features/sylo/computers.ts",
      "features/chat/store.ts",
    ];
    for (const path of words) {
      expect(read(path), path).toMatch(/holderOf|holderOfHold|heldElsewhereWord|elsewhere/u);
    }
    // the screens that word it by the view's hold read the run's holder into `holdOf`, never `.control` alone
    expect(read("features/chat/browser/LiveBrowserScreen.tsx")).toMatch(/holdOf\(view\.state, sealedOpen \? "none" : holderOfHold\(b\?\.control\)\)/u);
    expect(read("features/background/BrowserPreview.tsx")).toMatch(/holdOf\(view\.state, holderOfHold\(/u);
  });

  it("lets the live view's titles wrap whole: the phone header and the wide panel put no one-line cap on the task's title", () => {
    const phone = read("features/chat/browser/takeover/TakeoverScreen.tsx");
    const panel = read("features/chat/browser/takeover/TakeoverPanel.tsx");
    expect(phone).not.toMatch(/<Text variant="headline"[^>]*numberOfLines/u);
    expect(phone).not.toMatch(/<Text variant="subheadline"[^>]*numberOfLines/u);
    expect(panel).not.toMatch(/<Text variant="headline"[^>]*numberOfLines/u);
    expect(panel).not.toMatch(/styles\.subText[^>]*numberOfLines|numberOfLines[^>]*styles\.subText/u);
    expect(panel).toMatch(/header: \{\s*minHeight: PANEL_HEADER/u);
  });

  it("keeps the task once and the hold once in the header: the second line follows the title, and the stage is told through a ref, never by a callback that changes each render", () => {
    const screen = read("features/chat/browser/takeover/TakeoverScreen.tsx");
    expect(screen).toMatch(/const heldTitle = holdTitle\(state, driving, heldNow\)/u);
    expect(screen).toMatch(/headerSub\(\{[^}]*driving: titled/u);
    expect(screen).toMatch(/headerParts\(\{[^}]*driving: titled/u);
    // an effect that depends on a parent's inline callback told the parent the stage on every render, which set its state until React gave up (the blank chat after a reload)
    expect(screen).toMatch(/stageTold\.current\?\.\(/u);
    expect(screen).not.toMatch(/\[onStage, shapeW, shapeH\]/u);
  });

  it("words the chat's wheel need through the one holder function: a task another screen holds is not this screen's to go to", () => {
    expect(read("features/chat/need-find.ts")).toMatch(/holderOfHold\(item\.browser\.control\) !== "other"/u);
  });

  it("names the X for what it does: it hands back and closes while the person drives", () => {
    const phone = read("features/chat/browser/takeover/TakeoverScreen.tsx");
    expect(phone.match(/label=\{driving \? t`Hand back and close` : t`Close`\}/gu)).toHaveLength(2);
    expect(read("features/chat/browser/takeover/TakeoverPanel.tsx")).toMatch(/accessibilityLabel=\{driving \? t`Hand back and close` : t`Close`\}/u);
  });
});
