import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

/** Every sheet that asks to dock, by file: which details open in the right side panel on a wide web window. */
const docking = sources(SRC)
  .filter((file) => /<(DetailSheet|SettingsDialog)\b[^>]*\bdocks\b/s.test(readFileSync(file, "utf8")))
  .map((file) => relative(SRC, file))
  .sort();

describe("which sheets open in the right side panel", () => {
  it("is every detail and file, and no question, form or setup", () => {
    expect(docking).toEqual([
      "apps/code/TasksSheet.tsx",
      "features/background/TaskDetail.tsx",
      "features/background/TasksPanel.tsx",
      "features/chat/attachments/FileReader.tsx",
      "features/ideas/IdeaSheet.tsx",
      "features/mepedia/HistorySheet.tsx",
      "features/mepedia/noted/FactDetail.tsx",
      "features/mepedia/noted/NotesSheet.tsx",
      // the pass-through Settings' dialog gives a to-do's page (things/ThingSheet), the only one of its callers that asks
      "features/settings/shell/dialog.tsx",
      "features/things/ThingSheet.tsx",
    ]);
  });

  it("leaves a short question, a picker and Settings' own dialog as they were", () => {
    for (const kept of [
      "features/chat/ui/ConfirmLink.tsx",
      "features/chat/attachments/AttachSheet.tsx",
      "screens/(onboarding)/country.tsx",
      "features/mepedia/Dialog.tsx",
      "features/settings/activity/ActivitySheet.tsx",
      "features/routines/RoutineSheet.tsx",
      "features/stickers/StickerSheet.tsx",
    ]) {
      expect(docking).not.toContain(kept);
    }
  });

  it("gives the file previews and the live browser the same container, and a picture never docks (it is the lightbox over the window, as in Sylo RS)", () => {
    for (const file of [
      "features/chat/attachments/preview/FilePreview.tsx",
      "features/chat/cards/artifacts/ReaderDock.web.tsx",
      "features/chat/browser/takeover/TakeoverScreen.tsx",
    ]) {
      expect(readFileSync(join(SRC, file), "utf8"), file).toContain("side-panel/SidePanel");
    }
  });

  it("keeps what opens inside Your Sylo's page off the right edge, and a tab left behind out of the panel's room", () => {
    const read = (file: string) => readFileSync(join(SRC, file), "utf8");
    // a fact opened from the Journal is a card over Your Sylo's panel, not a second panel on its edge
    expect(read("features/sylo/YourSyloScreen.tsx")).toContain("<NoDocking>");
    expect(read("ui/DetailSheet.tsx")).toMatch(/docking: useDocking\(\)/);
    expect(read("ui/side-panel/use-side-panel.ts")).toContain("useDocking()");
    // every tab is told whether it is the one on show
    expect(read("nav/TabScreens.tsx")).toMatch(/<ScreenOnShow shown=\{inFront\}>/);
    expect(read("ui/side-panel/SidePanel.web.tsx")).toMatch(/awayPanel\(id, !onShow\)/);
    // opening Your Sylo clears every panel on show, the waiting browser too
    expect(read("features/sylo/open.ts")).toContain("closeSidePanels()");
  });

  it("lets the live browser leave for Your Sylo without returning to the task's sheet it was opened from", () => {
    const live = readFileSync(join(SRC, "features/chat/browser/LiveBrowserScreen.tsx"), "utf8");
    const body = live.split("const giveWay = () => {").at(1)?.split("\n  };").at(0) ?? "";
    expect(body).toMatch(/closeBrowser\(\)/);
    expect(body).not.toMatch(/returnToTask|leave\(\)/);
    expect(live).toMatch(/onGiveWay=\{giveWay\}/);
    expect(readFileSync(join(SRC, "features/chat/browser/takeover/TakeoverScreen.tsx"), "utf8")).toMatch(/onGiveWay=\{giveWay\}/);
  });

  it("registers every web panel with a way to give way, falling back to its dismiss", () => {
    expect(readFileSync(join(SRC, "ui/side-panel/SidePanel.web.tsx"), "utf8")).toMatch(/setPanelCloser\(id, \.\.\.wayOut\(dismiss, giveWay\)\)/);
  });

  it("draws the web panel on the body, apart from any page box that traps a fixed child (the chat list's rows contain their descendants)", () => {
    const web = readFileSync(join(SRC, "ui/side-panel/SidePanel.web.tsx"), "utf8");
    expect(web).toMatch(/createPortal\(\s*<aside[\s\S]*document\.body\s*,?\s*\)/);
    expect(web).toMatch(/letPageThrough\(anchor\.current,/);
  });

  it("claims a drop of files anywhere, and stages it while Chat's tab is on show (a route's panel over Chat is not a reason to refuse it)", () => {
    const drop = readFileSync(join(SRC, "features/chat/attachments/use-drop-in.ts"), "utf8");
    expect(drop).toMatch(/listenForFiles\(\s*document,[\s\S]*"drop"\s*,?\s*\)/);
    expect(drop).toMatch(/useScreenOnShow\(\)/);
    // a screen pushed over the tabs makes `useScreenFocused` false, and then nothing would claim the drop
    expect(drop).not.toMatch(/useScreenFocused/);
    expect(drop).toMatch(/listenForFiles\(node, \(files\) => arrival\.current\(files\), "paste"\)/);
  });

  it("opens a task beside an open task in its place, not over it", () => {
    const screen = readFileSync(join(SRC, "features/things/ThingsScreen.tsx"), "utf8");
    expect(screen).toMatch(/if \(!gate\.enter\(\)\) return;/);
    expect(screen).toMatch(/sameNavigator\(pathNow\(\), String\(href\)\)\) router\.replace\(href\)/);
  });
});
