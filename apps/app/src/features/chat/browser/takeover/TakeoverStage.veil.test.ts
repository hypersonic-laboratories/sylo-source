// The stage's veil: while the stream settles (core/browser/neko.ts), the video it has is of the old shape, so it is not drawn. The rig held this
// (no old-shape frame in 14 trials); this holds it offline. The stage is a React Native component the node tests do not render, so the test reads
// its source: the video's opacity follows `settling` alone, whatever `played` or the wait is, and `reshaping` only picks the words over it.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const source = fs.readFileSync(url.fileURLToPath(new URL("TakeoverStage.tsx", import.meta.url)), "utf8");
// (comments are not code)
const code = source
  .split("\n")
  .filter((line: string) => !line.trim().startsWith("//"))
  .join("\n");

describe("the takeover stage's veil", () => {
  it("is the stream settling, and reads nothing else (not the wait, not the first frame played)", () => {
    const veiled = /const veiled = ([^;]+);/.exec(code);
    expect(veiled?.[1]).toBeDefined();
    expect(veiled?.[1]?.replace(/\s+/g, " ")).toBe("state.stream !== undefined && state.settling === true");
    expect(code.match(/const veiled =/g)).toHaveLength(1);
  });

  it("hides the video on the veil, in the same render the stage mounts in", () => {
    const wrapper = /<View style=\{\{[^}]*opacity: ([^}]+?) \}\}>\s*<StreamVideo/.exec(code);
    expect(wrapper?.[1]).toBe("veiled ? 0 : 1");
    expect(code.match(/<StreamVideo/g)).toHaveLength(1);
  });

  it("uses the wait only to pick the words over the veil", () => {
    expect(code).toMatch(/const reshaping = veiled && wait === undefined;/);
    expect(code).toMatch(/\{reshaping \? \(/);
    // the video's opacity does not read `reshaping`, which is false while any wait is on and would let the old shape show
    expect(/opacity: [^}]*reshaping[^}]*\}\}>\s*<StreamVideo/.test(code)).toBe(false);
  });
});
