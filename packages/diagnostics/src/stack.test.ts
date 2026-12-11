import { describe, expect, test } from "vitest";
import { parseStack } from "./stack.ts";

const STACK = [
  "TypeError: the message",
  "    at Sylo.alarm (index.js:120:7)",
  "    at async Promise.all (index 0)",
  "    at new Turns (index.js:40:11)",
  "    at Object.handler [as fetch] (file:///srv/app/main.js:9:3)",
  "    at index.js:2:1",
  "    at run (/srv/app/node_modules/lib/index.js:5:5)",
  "    at process (node:internal/process/task_queues:105:5)",
].join("\n");

describe("parseStack", () => {
  test("reads each frame with a file position, oldest first, skipping the header and frames without a position", () => {
    expect(parseStack(STACK)).toEqual([
      {
        function: "process",
        filename: "node:internal/process/task_queues",
        abs_path: "node:internal/process/task_queues",
        lineno: 105,
        colno: 5,
        in_app: false,
      },
      { function: "run", filename: "/srv/app/node_modules/lib/index.js", abs_path: "/srv/app/node_modules/lib/index.js", lineno: 5, colno: 5, in_app: false },
      { filename: "index.js", abs_path: "index.js", lineno: 2, colno: 1, in_app: true },
      { function: "Object.handler", filename: "file:///srv/app/main.js", abs_path: "file:///srv/app/main.js", lineno: 9, colno: 3, in_app: true },
      { function: "new Turns", filename: "index.js", abs_path: "index.js", lineno: 40, colno: 11, in_app: true },
      { function: "Sylo.alarm", filename: "index.js", abs_path: "index.js", lineno: 120, colno: 7, in_app: true },
    ]);
  });

  test("skips lines and drops the newest frames when asked", () => {
    const frames = parseStack(STACK, 2, 1);
    expect(frames.map((frame) => frame.function)).toEqual(["process", "run", undefined, "Object.handler"]);
  });

  test("reads a path holding a space and a parenthesis, in a named frame and an anonymous one", () => {
    const stack = ["Error: x", "    at run (/srv/my app (copy)/main.js:3:4)", "    at /srv/my app (copy)/main.js:7:8"].join("\n");
    expect(parseStack(stack)).toEqual([
      { filename: "/srv/my app (copy)/main.js", abs_path: "/srv/my app (copy)/main.js", lineno: 7, colno: 8, in_app: true },
      { function: "run", filename: "/srv/my app (copy)/main.js", abs_path: "/srv/my app (copy)/main.js", lineno: 3, colno: 4, in_app: true },
    ]);
  });

  test("skips eval frames, whose location is no file's", () => {
    const stack = [
      "Error: x",
      "    at eval (eval at <anonymous> (file:///srv/app/main.js:9:3), <anonymous>:1:1)",
      "    at Object.eval (eval at compile (/srv/app/compile.js:2:3), <anonymous>:5:6)",
      "    at main (/srv/app/main.js:9:3)",
    ].join("\n");
    expect(parseStack(stack)).toEqual([{ function: "main", filename: "/srv/app/main.js", abs_path: "/srv/app/main.js", lineno: 9, colno: 3, in_app: true }]);
  });

  test("reads a stack this runtime wrote", () => {
    function thrower(): never {
      throw new Error("x");
    }
    let stack = "";
    try {
      thrower();
    } catch (error) {
      stack = error instanceof Error ? (error.stack ?? "") : "";
    }
    expect(parseStack(stack).at(-1)).toMatchObject({ function: "thrower", in_app: true });
  });
});
