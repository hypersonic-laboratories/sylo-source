// The stage's boundaries, held by reading the source (the stages are React Native components the node tests do not render whole, as TakeoverStage.veil.test.ts):
// the page is drawn in one place (StagePage.tsx), no stage can be drawn without the phone's kept frame, and the stage mark is told by that one place.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this one makes, typed here
interface Dirent {
  readonly name: string;
  isDirectory(): boolean;
}
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
};
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const src = url.fileURLToPath(new URL("../../../../", import.meta.url));

/** Every source file of the app (tests excluded) with its comments taken out: comments are not code. */
function sources(dir: string = src): { readonly path: string; readonly code: string }[] {
  const all: { path: string; code: string }[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      all.push(...sources(`${path}/`));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      const code = fs
        .readFileSync(path, "utf8")
        .split("\n")
        .filter((line: string) => !/^\s*(\/\/|\/?\*)/.test(line))
        .join("\n");
      all.push({ path: path.slice(src.length), code });
    }
  }
  return all;
}
const files = sources();
const named = (path: string): string => files.find((file) => file.path === path)?.code ?? "";
const where = (pattern: RegExp): string[] => files.filter((file) => pattern.test(file.code)).map((file) => file.path);

/** The opening tag of each `<name` in `code`, to its closing `>` (braces counted, so an arrow function or a nested tag in a prop does not end it). */
function openingTags(code: string, name: string): string[] {
  const tags: string[] = [];
  const start = new RegExp(`<${name}(?![A-Za-z0-9])`, "g");
  for (let m = start.exec(code); m !== null; m = start.exec(code)) {
    let depth = 0;
    let end = m.index;
    for (; end < code.length; end++) {
      const c = code[end];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0 && code[end - 1] !== "=") break;
    }
    tags.push(code.slice(m.index, end + 1));
  }
  return tags;
}

const STAGE = "features/chat/browser/live/StagePage.tsx";

describe("the page is drawn on a stage in one place", () => {
  it("draws the sealed picture and the still only in StagePage.tsx", () => {
    expect(where(/<SealedPicture(?![A-Za-z0-9])/)).toEqual([STAGE]);
    expect(where(/<Still(?![A-Za-z0-9])/)).toEqual([STAGE]);
  });

  it("is what both stages render", () => {
    expect(named("features/chat/browser/live/LiveStage.tsx")).toMatch(/<StagePage(?![A-Za-z0-9])/);
    expect(named("features/chat/browser/takeover/TakeoverStage.tsx")).toMatch(/<StagePage(?![A-Za-z0-9])/);
  });

  it("lays the still under the live picture", () => {
    const code = named(STAGE);
    const still = code.search(/<Still(?![A-Za-z0-9])/);
    expect(still).toBeGreaterThan(-1);
    expect(still).toBeLessThan(code.search(/<SealedPicture(?![A-Za-z0-9])/));
  });

  it("is where the stage mark is told, and nowhere else", () => {
    expect(where(/liveTrace\(\s*`stage:/)).toEqual([STAGE]);
  });
});

describe("no stage is drawn without the phone's kept frame", () => {
  it("takes it as a required prop of each stage, so leaving it out is a type error", () => {
    for (const path of [
      "features/chat/browser/live/LiveStage.tsx",
      "features/chat/browser/takeover/TakeoverStage.tsx",
      "features/chat/browser/takeover/TakeoverScreen.tsx",
    ]) {
      const code = named(path);
      expect(code, path).toMatch(/\n\s*kept: [^;\n]*;/);
      expect(code, path).not.toMatch(/\bkept\?:/);
    }
  });

  it("passes it at every place a stage is drawn", () => {
    let drawn = 0;
    for (const file of files) {
      for (const name of ["LiveStage", "TakeoverStage", "TakeoverScreen"]) {
        for (const tag of openingTags(file.code, name)) {
          drawn += 1;
          expect(tag, `${file.path} <${name}`).toMatch(/\skept=\{/);
        }
      }
    }
    // (BrowserPreview's card, the full view's closed stage and its takeover, the takeover's three stages)
    expect(drawn).toBeGreaterThanOrEqual(6);
  });

  it("reads it from one place: the hook that gives the view", () => {
    expect(where(/useKeptFrame\(/)).toEqual(["features/chat/browser/live/use-live.ts"]);
    expect(named("features/chat/browser/live/use-live.ts")).toMatch(/const kept = useKeptFrame\(/);
  });
});
