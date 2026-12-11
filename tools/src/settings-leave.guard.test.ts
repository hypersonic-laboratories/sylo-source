// A page of Settings opens a place outside Settings through useOpenPlace (features/settings/shell/context.ts), never by pushing it itself.
//
// The web draws Settings in an overlay above the whole app. A page that pushed a route of the app (a person's Mepedia page from Personal Info) opened
// it underneath the overlay: the person saw Settings unchanged on top and the place dimmed behind it. The shell's `leaveTo` lets the overlay go
// first; `useOpenPlace` picks it on the web and a plain push on the phone, where the sheet is a screen of the app's own stack.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../apps/app/src", import.meta.url));
const INSIDE = ["features/settings/", "screens/settings/"];
// a push or navigate whose address is a string or template that is not a Settings page
const OUTSIDE_PUSH = /router\.(push|navigate)\(\s*(\{\s*pathname:\s*)?["'`](?!\/settings)/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return files(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("a page of Settings opening a place outside it", () => {
  it("goes through useOpenPlace, never a push of its own", () => {
    const found = INSIDE.flatMap((dir) => files(join(SRC, dir)))
      .map((path) => relative(SRC, path))
      .filter((path) => !path.startsWith("features/settings/shell/"))
      .filter((path) => OUTSIDE_PUSH.test(readFileSync(join(SRC, path), "utf8")));
    expect(found).toEqual([]);
  });
});
