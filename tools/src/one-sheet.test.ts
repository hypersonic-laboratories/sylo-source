// One sheet (apps/app/src/ui/DetailSheet.tsx): every sheet and dialog the app opens is that component, so a grabber, a drag down and the
// blurred page behind look and behave the same everywhere. These pin it from the source: no native form sheet, no second sheet component,
// and a task (a to-do) opens as the sheet on every platform and width.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = "apps/app/src";
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) {
      return files(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("one sheet", () => {
  const all = files(SRC);

  it("has no native form sheet and no page sheet: every sheet is the shared one (a file viewer is a full-screen viewer, not a sheet)", () => {
    const viewers = new Set([`${SRC}/features/chat/attachments/preview/FilePreview.tsx`]);
    const offenders = all.filter(
      (path) => !viewers.has(path) && /presentation:\s*"formSheet"|presentationStyle="pageSheet"|sheetAllowedDetents|sheetGrabberVisible/.test(code(path)),
    );
    expect(offenders).toEqual([]);
  });

  it("keeps no second sheet component", () => {
    expect(all.filter((path) => /WebDialog|notesSheetOptions|\bsheetOptions\b/.test(code(path)))).toEqual([]);
  });

  it("opens a to-do as the sheet on every platform and width", () => {
    expect(all.filter((path) => /useThingSheet|SHEET_AT/.test(code(path)))).toEqual([]);
    expect(code(`${SRC}/screens/(app)/things/_layout.tsx`)).toContain("detailOptions");
    expect(code(`${SRC}/features/things/ThingDetail.tsx`)).toContain("ThingSheet");
  });

  it("closes a route sheet through useSheetClose, one fade and no double pop", () => {
    for (const path of [
      `${SRC}/features/things/ThingSheet.tsx`,
      `${SRC}/features/background/TaskDetail.tsx`,
      `${SRC}/features/stickers/StickerSheet.tsx`,
      `${SRC}/features/routines/RoutineSheet.tsx`,
    ]) {
      expect(code(path), path).toContain("useSheetClose");
    }
  });

  it("opens a task as one detail, whatever it is opened from", () => {
    // the one task detail draws TaskBody; no other screen does, and the old copies (a run's sheet, a browser task's record) are gone
    expect(all.filter((path) => /<TaskBody\b/.test(code(path))).sort()).toEqual([`${SRC}/features/background/TaskDetail.tsx`]);
    expect(all.filter((path) => /\b(RunSheet|browserRecordHref)\b|sylo\/BrowserRecord"/.test(code(path)))).toEqual([]);
    // a root route over whatever page the person was on (the Tasks list, a chat, the Journal), and the to-do route hands a run to the same detail
    expect(code(`${SRC}/app/_layout.tsx`)).toMatch(/name="task\/\[id\]" options=\{detailOptions\}/);
    expect(code(`${SRC}/features/background/task.ts`)).toMatch(/\/task\//);
    expect(code(`${SRC}/features/things/ThingDetail.tsx`)).toContain("<TaskDetail");
    expect(code(`${SRC}/screens/task/[id].tsx`)).toContain("<TaskDetail");
  });

  it("draws every list of steps on the one rail", () => {
    for (const path of [`${SRC}/features/background/TaskBody.tsx`, `${SRC}/features/things/Activity.tsx`]) {
      expect(code(path), path).toContain("<TimelineRow");
      expect(code(path), path).not.toMatch(/strokeDasharray|borderStyle: "dotted"/);
    }
  });

  it("has no ✕ beside a sheet's grabber and its drag", () => {
    // the phone's way out is the grabber (a drag, or a tap on it); the wide card's own Close is DetailSheet's, so a sheet draws none of its own
    expect(code(`${SRC}/features/settings/ReportScreen.tsx`)).not.toContain('label="Close"');
  });
});
