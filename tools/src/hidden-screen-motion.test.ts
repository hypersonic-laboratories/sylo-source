import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");

function appFiles(dir = APP): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return appFiles(path);
    }
    return /\.tsx?$/u.test(name) && !/\.test\./u.test(name) ? [path] : [];
  });
}

describe("animation on a screen that can be hidden", () => {
  // A tab is mounted before it is seen and stays mounted behind the one in front. A layout animation started on a hidden screen is cut off before its last
  // frame on Android, so a routine made in Chat while Tasks sat behind it left a new row drawn over the first one and a gap under the list, until the app was
  // started again. The same holds for Feed, Library, Today, Mepedia and the Vault, where live data arrives while they are hidden. So no screen builds a beat of
  // its own: the one way to get one is `useListMotion`, which gives none while its screen is not in front.
  it("plays every screen's beat only while the screen is in front: the one way to get one is the focus-gated hook", () => {
    const motion = source("features/things/motion.ts");
    expect(motion).toMatch(/export function useListMotion\(\)[\s\S]*useScreenFocused\(\)/u);
    expect(motion, "the raw builders are not exported").not.toMatch(/export (const|function) (thingEnter|thingExit|thingSettle|thingReflow|swapIn|swapOut)\b/u);
    const offenders = appFiles()
      .filter((path) => !path.endsWith("features/things/motion.ts"))
      .filter(
        (path) =>
          /\b(thingEnter|thingExit|thingSettle|thingReflow|swapIn|swapOut)\(/u.test(readFileSync(path, "utf8")) ||
          /\bLinearTransition\b/u.test(readFileSync(path, "utf8")),
      )
      .map((path) => relative(APP, path))
      // the sheet's own glide plays only while its sheet is open, never behind another screen
      .filter((path) => path !== "ui/DetailSheet.tsx");
    expect(offenders).toEqual([]);
    for (const path of [
      // Tasks' sections and rows (its footnote has no beat of its own: it moves with Done's rows, which the list places)
      "features/things/ThingsGroups.tsx",
      "features/things/RoutinesSection.tsx",
      "features/routines/RoutinesList.tsx",
      // the phone's Library bands are plain rows the list places (LibraryScreen's FoldersRow); the desktop browser is where its tiles move
      "features/library/LibraryWide.tsx",
    ]) {
      expect(source(path), path).toContain("useListMotion");
    }
  });
});
