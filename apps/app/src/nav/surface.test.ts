import { describe, expect, it } from "vitest";

import { displacedHint, GROUPS } from "./apps";
import { SURFACE, type Surface, surfaceOf } from "./surface";

const surfaces: Surface[] = ["bar", "rail"];
/** Every line a surface says, with the arguments filled. */
const lines = (s: Surface) => {
  const w = SURFACE[s];
  return [
    ...GROUPS.flatMap((g) => [w.group[g].title, w.group[g].caption]),
    w.dockCaption(5),
    w.dockCaption(11),
    w.moveTo.tabbar,
    w.moveTo.sidebar,
    w.displaced("Mepedia"),
    w.pin,
    w.pinnedNow("Notes"),
    w.unpinnedNow("Notes"),
    w.pinnedMoved("Notes", "Mepedia"),
  ];
};

describe("the words for where an app sits", () => {
  it("says a tab bar and a sidebar on a phone, as it always has", () => {
    expect(SURFACE.bar.group.tabbar.title).toBe("Tab bar");
    expect(SURFACE.bar.group.sidebar.title).toBe("Sidebar");
    expect(displacedHint("Mepedia", "bar")).toBe("The tab bar is full. Mepedia moves to your sidebar.");
  });

  it("says what the docked group holds: nothing new on a phone, the rail's own room beside the rail", () => {
    expect(SURFACE.bar.dockCaption(5)).toBe(SURFACE.bar.group.tabbar.caption);
    expect(SURFACE.bar.dockCaption(11)).toBe(SURFACE.bar.group.tabbar.caption);
    expect(SURFACE.rail.dockCaption(11)).toBe("Main chat first, room for 11");
    expect(SURFACE.rail.dockCaption(7)).toContain("7");
  });

  it("says the rail with 'on' and the pin's moves in the rail's own words", () => {
    expect(SURFACE.rail.pinnedNow("Remote")).toBe("Remote is on your rail");
    expect(SURFACE.rail.pinnedMoved("Remote", "Mepedia")).toBe("Remote is on your rail. Mepedia moved below the divider.");
    expect(SURFACE.bar.pinnedMoved("Remote", "Mepedia")).toBe("Remote is in your tab bar. Mepedia moved to the sidebar.");
  });

  it("never mentions a tab bar, a sidebar or a phone beside the rail, which has none of them to show", () => {
    for (const line of lines("rail")) expect(line, line).not.toMatch(/tab bar|sidebar|phone|tap\b/i);
    expect(displacedHint("Mepedia", "rail")).toBe("The rail is full. Mepedia moves below the divider.");
  });

  it("never mentions the rail on a phone, which has none", () => {
    for (const line of lines("bar")) expect(line, line).not.toMatch(/\brail\b|divider|click/i);
  });

  it("has a word for every group and every move on each surface, none empty", () => {
    for (const s of surfaces) for (const line of lines(s)) expect(line.trim().length).toBeGreaterThan(0);
  });

  it("is the rail exactly where the window has one", () => {
    expect(surfaceOf(true)).toBe("rail");
    expect(surfaceOf(false)).toBe("bar");
  });
});

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const code = (rel: string) =>
  fs
    .readFileSync(new URL(rel, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("no screen words its own place for an app", () => {
  it("leaves 'tab bar' and 'your sidebar' to nav/surface.ts in what Manage apps, its menu, the bar's note and the Hub's pin say", () => {
    for (const file of [
      "../features/apps/ManageApps.tsx",
      "../features/apps/AppMenu.tsx",
      "../features/hub/HubDetail.tsx",
      "../features/hub/words.ts",
      "./sylonav/bar-note.ts",
      "./apps.ts",
    ]) {
      expect(code(file), file).not.toMatch(/["'`][^"'`\n]*(tab bar|your sidebar|to sidebar)[^"'`\n]*["'`]/i);
    }
  });

  it("gives Manage apps, its menu and the bar the surface's words", () => {
    expect(code("../features/apps/ManageApps.tsx")).toMatch(/useSurface\(\)/);
    expect(code("../features/apps/ManageApps.tsx")).toMatch(/words\.group\[g\]\.title/);
    expect(code("../features/apps/AppMenu.tsx")).toMatch(/words\.moveTo\.tabbar/);
    expect(code("./sylonav/useBar.ts")).toMatch(/pinNote\(kept\.moved, surface\)/);
    expect(code("../features/apps/ManageApps.tsx")).toMatch(/movedHint\(displaced === null \? null : appLabel\(displaced\), surface\)/);
    expect(code("../features/apps/hint.ts")).toMatch(/displacedHint\(displaced, surface\)/);
    expect(code("./sylonav/bar-note.ts")).toMatch(/displacedHint\(.*, surface\)/);
  });
});

// The line a full dock gives up a place with is the surface's, and a caller that forgets to say which would speak for the phone beside a rail.
// The two functions take the surface with no default, so the types refuse it; this reads every caller as well, so a build that does not check types cannot slip it.
const readdir = (fs as unknown as { readdirSync(path: URL, options: { recursive: true }): string[] }).readdirSync;
const sources = readdir(new URL("..", import.meta.url), { recursive: true }).filter(
  (file) => /\.(ts|tsx)$/.test(file) && !/\.(test|guard\.test)\.tsx?$/.test(file),
);

/** Every call of `name` in `text`, as the argument text up to its closing bracket. */
function callsOf(name: string, text: string): string[] {
  const out: string[] = [];
  for (const at of text.matchAll(new RegExp(`(?<![\\w.])${name}\\(`, "g"))) {
    let depth = 1;
    let i = at.index + at[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i += 1) {
      if (text[i] === "(") depth += 1;
      else if (text[i] === ")") depth -= 1;
    }
    out.push(text.slice(start, i - 1));
  }
  return out;
}

describe("every line about a full dock names its surface", () => {
  it("the functions that speak for a surface take it with no default, so a caller that leaves it out is a type error, never the phone's words", () => {
    expect(code("./apps.ts")).toMatch(/function displacedHint\(label: string, surface: Surface\)/);
    expect(code("./sylonav/bar-note.ts")).toMatch(/function pinNote\(moved: string \| undefined, surface: Surface\)/);
    expect(code("../features/apps/hint.ts")).toMatch(/function movedHint\(displaced: string \| null, surface: Surface\)/);
  });

  for (const name of ["displacedHint", "pinNote", "movedHint"]) {
    it(`${name} is always called with a surface`, () => {
      let seen = 0;
      for (const file of sources) {
        const text = code(`../${file}`);
        // the definition itself is `function name(`
        for (const args of callsOf(name, text.replace(new RegExp(`function ${name}\\(`, "g"), "function _("))) {
          seen += 1;
          expect(args, `${file}: ${name}(${args})`).toMatch(/,\s*(surface|"bar"|"rail")\s*$/);
        }
      }
      expect(seen, `${name} is called somewhere`).toBeGreaterThan(0);
    });
  }
});
