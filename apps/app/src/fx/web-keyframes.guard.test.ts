/**
 * The web's own keyframes move only what the compositor moves alone: transform and opacity. A keyframe on anything else (a background or mask position, a
 * custom property that a background reads, a size, a colour) makes the browser work out the style and paint the layer again on every frame for as long as
 * it runs: a loading skeleton's shimmer, the band of light over a picture being made. Held as source, the way the app writes its web CSS (a string of rules
 * injected once), so a new keyframe is read wherever it is written.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

const SRC = filePathOf(new URL("../", import.meta.url));
const files = () => ts.sys.readDirectory(SRC, [".ts", ".tsx"], ["**/node_modules/**", "**/*.test.*", "**/*.d.ts"]);

/** What a keyframe may set: the compositor's two, and the easing of the step after it. */
const MOVES_ALONE = new Set(["transform", "opacity", "animation-timing-function"]);

/** Each `@keyframes name { … }` in `text`, by balanced braces: its name and the properties its steps set. */
function keyframes(text: string): { name: string; props: string[] }[] {
  const out: { name: string; props: string[] }[] = [];
  for (const m of text.matchAll(/@keyframes\s+([\w${}.-]+)\s*\{/g)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
    }
    // the declarations inside the steps: `name: value` pairs, interpolations dropped
    const body = text.slice(start, i - 1).replace(/\$\{[^}]*\}/g, "0");
    const props = [...body.matchAll(/([a-z-]+)\s*:/g)].map((d) => d[1]);
    out.push({ name: m[1], props });
  }
  return out;
}

describe("the web's keyframes", () => {
  const all = files().flatMap((f) => keyframes(ts.sys.readFile(f) ?? "").map((k) => ({ rel: f.slice(SRC.length), ...k })));

  it("finds the keyframes the app writes", () => {
    expect(all.length).toBeGreaterThan(20);
  });

  // the break: a skeleton's band moved by an animated custom property behind each bone's background, and the picture band by an animated mask position
  it("animate transform and opacity only", () => {
    const repaints = all
      .filter((k) => k.props.some((p) => !MOVES_ALONE.has(p)))
      .map((k) => `${k.rel} ${k.name}: ${k.props.filter((p) => !MOVES_ALONE.has(p)).join(", ")}`);
    expect(repaints).toEqual([]);
  });
});
