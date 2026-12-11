// What is kept of React's component stack for a report: only names and positions, at most 30 lines and 4 KB, and the error tracker's cause made from it.
import { parseStack } from "@sylo/diagnostics/stack";
import { describe, expect, it } from "vitest";

import { COMPONENT_STACK_NAME, componentFrames, componentStackError, MAX_COMPONENT_BYTES, MAX_COMPONENT_FRAMES, topComponents } from "./component-stack.ts";

const CANARY = "canary-3b9e7d20-words";
const PROD = [
  "",
  "    at s (https://app.sylo.im/_expo/static/js/web/index-9a1b2c3d.js:278:33772)",
  "    at Cr (https://app.sylo.im/_expo/static/js/web/index-9a1b2c3d.js:3816:80931)",
  "    at div",
  "    at Suspense",
].join("\n");

describe("componentFrames", () => {
  it("keeps each component's name and position, newest first, as V8 writes a frame", () => {
    expect(componentFrames(PROD)).toEqual([
      "    at s (https://app.sylo.im/_expo/static/js/web/index-9a1b2c3d.js:278:33772)",
      "    at Cr (https://app.sylo.im/_expo/static/js/web/index-9a1b2c3d.js:3816:80931)",
      "    at div",
      "    at Suspense",
    ]);
  });

  it("reads Safari's and Firefox's frames and writes them the same way", () => {
    expect(componentFrames("Foo@https://app.sylo.im/index.js:12:34\nBar@https://app.sylo.im/index.js:56:7")).toEqual([
      "    at Foo (https://app.sylo.im/index.js:12:34)",
      "    at Bar (https://app.sylo.im/index.js:56:7)",
    ]);
  });

  it("drops every line that is not a name and a position, so no text can ride in the stack", () => {
    const stack = `\n    at Foo (https://app.sylo.im/a.js:1:2)\n    at Bar says ${CANARY} to you\nthe person wrote ${CANARY}\n    at Baz (${CANARY} wrote this:1:2)x`;
    const kept = componentFrames(stack);
    expect(kept).toEqual(["    at Foo (https://app.sylo.im/a.js:1:2)"]);
    expect(JSON.stringify(kept)).not.toContain(CANARY);
  });

  it("keeps at most 30 frames and 4 KB", () => {
    const many = Array.from({ length: 80 }, (_, i) => `    at C${i} (https://app.sylo.im/index.js:${i}:1)`).join("\n");
    expect(componentFrames(many)).toHaveLength(MAX_COMPONENT_FRAMES);
    const long = Array.from({ length: 30 }, (_, i) => `    at C${i} (https://app.sylo.im/${"p/".repeat(120)}index.js:${i}:1)`).join("\n");
    const kept = componentFrames(long);
    expect(kept.length).toBeLessThan(30);
    expect(kept.join("\n").length).toBeLessThanOrEqual(MAX_COMPONENT_BYTES);
  });

  it("gives nothing for a missing stack", () => {
    expect(componentFrames(undefined)).toEqual([]);
    expect(componentFrames(null)).toEqual([]);
    expect(componentFrames("")).toEqual([]);
  });
});

describe("componentStackError", () => {
  it("is a stand-in named for the stack whose frames the tracker (and its source map) can read", () => {
    const error = componentStackError(PROD);
    expect(error).toBeInstanceOf(Error);
    expect(error?.name).toBe(COMPONENT_STACK_NAME);
    expect(error?.message).toBe("");
    const frames = parseStack(error?.stack ?? "");
    expect(frames.map((frame) => [frame.function, frame.lineno, frame.colno])).toEqual([
      ["Cr", 3816, 80931],
      ["s", 278, 33772],
    ]);
  });

  it("is none when no line is a frame", () => {
    expect(componentStackError(`words ${CANARY}`)).toBeUndefined();
  });
});

describe("topComponents", () => {
  it("names the first few components as a code the app's log can hold", () => {
    expect(topComponents(PROD)).toBe("s:Cr:div");
    expect(topComponents(PROD, 1)).toBe("s");
    expect(topComponents("")).toBeUndefined();
  });
});
