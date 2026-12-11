// A Settings page opened from outside Settings goes through openSettingsPage (features/settings/shell/open-page.ts) and nothing else.
//
// Settings was once mounted out of sight after the tabs (router.prefetch("/settings")), so a push of /settings/<page> from outside
// landed in a stack that already held Settings' index ([index, page]) on the first open after a launch, and in a new one ([page]) after that. Back then
// went to Settings once and to where the person was every other time, and a page (the Unlock Log) patched its own Back with `?from=routine`. The page now
// opens alone over where the person was, whether Settings was mounted ahead or not (nav/settings-links.ts), and its Back is the stack's.
//
// Your Sylo's sheet was mounted ahead the same way; its way in is openYourSylo (features/sylo/open.ts), and what is inside the sheet pushes its own pages.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../apps/app/src", import.meta.url));
const SETTINGS_INSIDE = ["features/settings/", "screens/settings/", "app/settings/"];
const SYLO_INSIDE = ["features/sylo/", "features/stickers/", "screens/sylo/", "app/sylo/"];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return files(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The files outside `inside` that push or navigate to a path under `prefix`, as a string or as a `pathname`. */
function pushesInto(prefix: string, inside: string[]): string[] {
  const push = new RegExp(`router\\.(push|navigate)\\(\\s*(\\{\\s*pathname:\\s*)?["'\`]${prefix}`);
  return files(SRC)
    .map((path) => relative(SRC, path))
    .filter((path) => !inside.some((dir) => path.startsWith(dir)))
    .filter((path) => push.test(readFileSync(join(SRC, path), "utf8")));
}

describe("a Settings page opened from outside Settings", () => {
  it("is opened through openSettingsPage only, never by pushing /settings/... into a Settings that may already be mounted", () => {
    expect(pushesInto("/settings/", SETTINGS_INSIDE)).toEqual([]);
  });

  it("takes its Back from the stack, not from a `from` parameter of its own", () => {
    const log = readFileSync(join(SRC, "features/unlock-log/UnlockLogScreen.tsx"), "utf8");
    expect(log).not.toMatch(/from === "routine"/);
    expect(readFileSync(join(SRC, "features/routines/RoutineSheet.tsx"), "utf8")).not.toContain("from=routine");
    // and no Settings page offers one: a page's Back is the stack's own pop (popOr: router.back(), or Settings when nothing is under it)
    const parts = readFileSync(join(SRC, "features/settings/parts.tsx"), "utf8");
    expect(parts).not.toMatch(/\bonBack\??:/);
    expect(parts).toContain('const press = button === "close" ? () => shell.close() : popOr("/settings");');
  });
});

describe("Your Sylo's sheet, mounted ahead the same way", () => {
  it("is opened through openYourSylo only, from outside it", () => {
    expect(pushesInto("/sylo", SYLO_INSIDE)).toEqual([]);
  });
});
