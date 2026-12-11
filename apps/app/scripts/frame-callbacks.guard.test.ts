import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// No frame loop runs on its own. A `useFrameCallback` created with the default autostart runs a worklet on the UI thread for every vsync for as long as its
// component is mounted: on an idle chat that was 60 wakeups a second and a phone that heated up for nothing (the chat's scroll follower did it). Every call is
// created inactive (`useFrameCallback(cb, false)`, README gotcha 1) and switched on by a gate that knows when there is something to draw: the motion gates
// (`useAmbientMotion`, `useLivingMotion`) for scenery and living signs, `./features/chat/frame-gate.ts` for the chat's follower. This reads the app's source.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // dev/ holds the lab and the harnesses, which are not in a person's app
      return entry.name === "dev" ? [] : sources(path);
    }
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

/** Strings, template literals and comments, as the blanks of the same length (new lines kept), so a bracket or a comma in one cannot be mistaken for code. */
const LITERALS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g;
const blanked = (source: string): string => source.replace(LITERALS, (literal) => literal.replace(/[^\n]/g, " "));

/** The arguments of the call whose opening parenthesis comes just before `open` in `code` (already blanked), split at the commas that are not inside brackets. */
export function callArguments(code: string, open: number): string[] {
  const args: string[] = [];
  let depth = 1;
  let from = open;
  for (let i = open; i < code.length && depth > 0; i += 1) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") {
      depth += 1;
    } else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth === 0) {
        args.push(code.slice(from, i).trim());
      }
    } else if (c === "," && depth === 1) {
      args.push(code.slice(from, i).trim());
      from = i + 1;
    }
  }
  // a trailing comma (a formatter's) ends the list, it does not start an argument
  return args.filter((arg, index) => arg !== "" || index < args.length - 1);
}

/** Every `useFrameCallback(` call in the source that is not created inactive, as `file:line`. */
export function awakeFrameCallbacks(name: string, source: string): string[] {
  const code = blanked(source);
  const found: string[] = [];
  for (const m of code.matchAll(/\buseFrameCallback\(/g)) {
    const line = code.slice(0, m.index).split("\n").length;
    if (callArguments(code, m.index + m[0].length)[1] !== "false") {
      found.push(`${name}:${line}`);
    }
  }
  return found;
}

describe("no frame loop runs by itself", () => {
  const files = sources(SRC).map((path) => ({ name: relative(SRC, path), text: readFileSync(path, "utf8") }));

  it("sees the files it should (a scan that finds nothing proves nothing)", () => {
    const withCalls = files.filter((f) => /\buseFrameCallback\(/.test(f.text)).map((f) => f.name);
    for (const name of ["features/chat/useEndFollower.ts", "ui/Skeleton.tsx", "fx/Sky.native.tsx", "presence/rig/Avatar.native.tsx"]) {
      expect(withCalls).toContain(name);
    }
  });

  it("creates every useFrameCallback inactive: the second argument is false", () => {
    const awake = files.flatMap((f) => awakeFrameCallbacks(f.name, f.text));
    // a frame loop that starts on its own wakes the UI thread sixty times a second whether or not anything moves: pass `false` and switch it with `setActive`
    expect(awake).toEqual([]);
  });

  it("reads a call's flag whatever is inside the callback", () => {
    const call = (args: string) => `useFrameCallback(${args})`;
    // a bracket and a comma inside a string, a template and a comment are not the call's
    const body = '(info) => { const s = `a)`; go(")", [1, 2]); /* ), */ return s; // ) \n}';
    expect(awakeFrameCallbacks("x.ts", call(`${body}, false`))).toEqual([]);
    expect(awakeFrameCallbacks("x.ts", call(body))).toEqual(["x.ts:1"]);
    expect(awakeFrameCallbacks("x.ts", call(`${body}, true`))).toEqual(["x.ts:1"]);
    expect(awakeFrameCallbacks("x.ts", call(`${body}, run`))).toEqual(["x.ts:1"]);
    expect(awakeFrameCallbacks("x.ts", `go();\n${call("tick, false")};`)).toEqual([]);
    expect(awakeFrameCallbacks("x.ts", `go();\n${call("tick")};`)).toEqual(["x.ts:2"]);
    expect(awakeFrameCallbacks("x.ts", call("\n  tick,\n  false,\n"))).toEqual([]);
  });
});
