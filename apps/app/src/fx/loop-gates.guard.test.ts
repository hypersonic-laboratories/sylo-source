/**
 * Every loop in the app runs through a gate: it stops when the app is in the background, when its screen is not in front, and when the person chose Reduced
 * (design/useReducedMotion.ts: useAmbientMotion, useLivingMotion, useTypingMotion, or the screen's own focus). A repeating animation or a frame callback that
 * reads none of them runs for as long as it is mounted: a hidden tab, a screen under a pushed one, the app behind another.
 *
 * A file that starts a loop and reads no gate is named here with why it is allowed, or it fails.
 *
 * A loop is any of: a repeating Reanimated value or frame callback (`withRepeat`, `useFrameCallback`, `Animated.loop`); a frame loop that asks for its
 * own next frame (`requestAnimationFrame`, a video's `requestVideoFrameCallback`) on every path, so it runs until something outside cancels it; a CSS
 * animation that repeats forever (`infinite` in the web's CSS, `animationIterationCount: "infinite"` in Reanimated's); and a library hook that runs a
 * frame callback for as long as it is mounted (Skia's `useVideo`, which asks for a frame every display frame, paused or not).
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

const SRC = filePathOf(new URL("../", import.meta.url));
const LOOP = /\bwithRepeat\(|\buseFrameCallback\(|\bAnimated\.loop\(/;
const GATE = /\b(useAmbientMotion|useLivingMotion|useTypingMotion|useScreenFocused|useIsFocused)\b/;

/** Not gated by a hook, and why. */
const ALLOWED: Record<string, string> = {
  "features/chat/useEndFollower.ts": "event-driven: asleep until a write or a spring is aimed, and puts itself back to sleep (features/chat/frame-gate.ts)",
  "features/onboarding/arrival/useFrameProbe.ts": "a dev probe, started by hand",
  "features/mepedia/globe/bench.ts": "a dev benchmark, started by hand",
  "dev/LensBench.tsx": "a dev benchmark screen",
  "dev/lab/PrimitivesLab.tsx": "the lab",
  "features/mepedia/graph/GrowGraph.native.tsx": "its callback is switched by the screen's focus (`focused && ready`)",
  "features/mepedia/graph/GrowGraph.web.tsx": "its frame loop runs only while its screen is in front and laid out (`focused && ready`)",
  "features/onboarding/autonomy/Aurora.tsx": "its gate is its caller's: `running` is the slider's and the track's ambient motion (useAmbientMotion)",
  "features/onboarding/born/GlobeBorn.tsx": "a dev build's frame meter for the web rigs, never in a release",
  "presence/media/ClearClip.native.tsx":
    "Skia's useVideo asks for a frame every display frame while it is mounted: its callers mount it only while their motion gate lets them (FilmedCreature `running`, SyloPresence `live`), and a resting face unmounts it between breaths",
  "features/voice/clip-player.web.ts": "follows a voice clip while it plays: started as it plays, cancelled as it pauses or ends",
  "ui/CodeField.tsx": "the caret blinks only while the field has focus and room for a digit, as the system caret does; Reduced holds it solid",
  "features/chat/ReceiptLine.tsx": "a receipt's close: steps until its `duration.quick` has run, then returns before asking again",
  "features/chat/dev/list-probe.ts": "a dev probe, started by hand; stops when `live` is cleared",
  "features/mepedia/graph/gpu/stage.ts":
    "the names loop asks again only while what they are drawn from changes (sleeps after IDLE_FRAMES unchanged, woken by `wake`), none while covered; a throw's run stops when it slows or its time is up",
  "nav/sylonav/RailHighlight.web.tsx": "the highlight's edges spring to their places and the loop returns once both are at rest",
  "presence/media/stackedAlpha.web.ts":
    "follows a clip's video frames while WebClip is mounted (every frame where there is no video-frame callback): its callers mount it only while their motion gate lets them, and a resting face unmounts it",
};

const files = () => ts.sys.readDirectory(SRC, [".ts", ".tsx"], ["**/node_modules/**", "**/apps/code/**", "**/*.test.*", "**/*.d.ts"]);

/** A CSS animation that repeats forever: in the web's CSS text, or Reanimated's CSS animation props. */
const FOREVER = /\banimation(?:-iteration-count)?\s*:[^;}`"]*\binfinite\b|animationIterationCount:\s*["']infinite["']/;
/** A library hook that runs a frame callback for as long as it is mounted. */
const LIBRARY_FRAMES = /\buseVideo\(/;

/**
 * The frame loops in `text` that ask for their own next frame: a `requestAnimationFrame(f)` or `requestVideoFrameCallback(f)` (or `(…) => f(…)`) called
 * inside `f` itself, not under a condition. A loop that asks only under a condition (a play that has not ended, a layout still moving) stops itself;
 * one that asks after an early return may never return early (`if (dead) return` does not rest), so it is named with why it rests, as `withRepeat` is.
 */
function frameLoops(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const nameOf = (fn: ts.Node): string | null => {
    const f = fn as ts.FunctionLikeDeclaration;
    if (f.name && ts.isIdentifier(f.name)) return f.name.text;
    const p = fn.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && ts.isPropertyDeclaration(p)) return `this.${p.name.getText(sf)}`;
    return null;
  };
  const forks = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      n.arguments.length === 1 &&
      /(^|\.)(requestAnimationFrame|requestVideoFrameCallback)$/.test(n.expression.getText(sf).replace(/\?\./g, "."))
    ) {
      const arg = n.arguments[0];
      // `() => tick()` or `(t) => this.frame(t)`: the loop is the function it calls
      const called = ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) ? arg.body : null;
      const inner = called && ts.isCallExpression(called) ? called : called && ts.isBlock(called) ? firstCall(called) : null;
      const self = (inner ? inner.expression : arg).getText(sf);
      let fn: ts.Node | null = null;
      for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
        if (ts.isFunctionLike(p) && nameOf(p) === self) {
          fn = p;
          break;
        }
      }
      if (fn !== null) {
        let conditional = false;
        for (let p: ts.Node = n.parent; p !== fn; p = p.parent) {
          if (ts.isIfStatement(p) || ts.isConditionalExpression(p) || (ts.isBinaryExpression(p) && forks.has(p.operatorToken.kind))) conditional = true;
        }
        if (!conditional) out.push(`${self} (line ${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1})`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The first call in a block: `{ tick(); }` wraps the loop's own call. */
function firstCall(block: ts.Block): ts.CallExpression | null {
  for (const st of block.statements) if (ts.isExpressionStatement(st) && ts.isCallExpression(st.expression)) return st.expression;
  return null;
}

describe("the frame-loop finder", () => {
  const found = (text: string) => frameLoops("probe.ts", text);
  // the break: an early return before the next frame's ask let a loop through, though `if (dead) return` never rests; a wrapped callback hid the loop's name
  it("finds a loop that asks after an early return, or through an arrow", () => {
    expect(found("let dead = false; const tick = () => { if (dead) return; draw(); requestAnimationFrame(tick); };")).toHaveLength(1);
    expect(
      found("class S { raf = 0; frame = (now: number) => { if (this.dead || !this.active) return; draw(); this.raf = requestAnimationFrame(this.frame); }; }"),
    ).toHaveLength(1);
    expect(found("function tick() { draw(); requestAnimationFrame(() => tick()); }")).toHaveLength(1);
    expect(found("const tick = (t: number) => { draw(t); requestAnimationFrame((n) => { tick(n); }); };")).toHaveLength(1);
  });
  it("lets through a loop that asks only under a condition", () => {
    expect(found("const tick = () => { const k = step(); if (k < 1) requestAnimationFrame(tick); };")).toEqual([]);
    expect(found("const tick = () => { draw(); live && requestAnimationFrame(tick); };")).toEqual([]);
  });
});

describe("loops are gated", () => {
  const all = files().map((f) => {
    const text = ts.sys.readFile(f) ?? "";
    const src = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    // the web's CSS is a string, where `//` is part of an address: only whole comment lines go from it
    const css = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    return { rel: f.slice(SRC.length), src, css, frames: frameLoops(f, text) };
  });
  const loopsIn = (f: { src: string; css: string; frames: string[] }) =>
    LOOP.test(f.src) || FOREVER.test(f.css) || LIBRARY_FRAMES.test(f.src) || f.frames.length > 0;
  const loops = all.filter(loopsIn);

  it("finds the loops", () => {
    expect(loops.length).toBeGreaterThan(10);
  });
  it("every file that starts one reads a gate, or is named with its reason", () => {
    const bare = loops.filter((f) => !GATE.test(f.src) && !(f.rel in ALLOWED)).map((f) => f.rel);
    expect(bare).toEqual([]);
  });
  it("the allow-list holds no file that no longer loops or has gained a gate", () => {
    const stale = Object.keys(ALLOWED).filter((rel) => {
      const f = all.find((x) => x.rel === rel);
      return !f || !loopsIn(f) || (GATE.test(f.src) && rel !== "features/chat/useEndFollower.ts");
    });
    expect(stale).toEqual([]);
  });

  // the kinds the first scan missed: each is found, so a refactor that hides them fails here rather than passing empty
  it("finds the frame loops, the endless CSS animations and the library frame callbacks", () => {
    expect(all.filter((f) => f.frames.length > 0).length).toBeGreaterThanOrEqual(3);
    expect(all.filter((f) => FOREVER.test(f.css)).length).toBeGreaterThanOrEqual(8);
    expect(all.filter((f) => LIBRARY_FRAMES.test(f.src)).length).toBeGreaterThanOrEqual(1);
  });
});
