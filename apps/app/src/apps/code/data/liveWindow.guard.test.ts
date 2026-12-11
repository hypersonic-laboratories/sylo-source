import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

// A session that writes fast pushes a frame per line; a thread that draws each one as its own render cannot keep up on a phone. The stream's plain new blocks
// go through the frame window, and everything that must keep its order (a refusal, a reset, a frame while the app is away) flushes it first.
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const src = fs.readFileSync(`${filePathOf(new URL("./", import.meta.url))}useThread.ts`, "utf8");

describe("the thread's stream draws a burst once", () => {
  it("plain new blocks wait in the frame window and anything else flushes it before it goes", () => {
    expect(src).toMatch(/createFrameWindow<BlocksFrame>\(LIVE_WINDOW_MS/);
    expect(src).toMatch(
      /f\.reset \|\| f\.refused \|\| f\.blocks\.length === 0 \|\| resyncing \|\| !currentForeground\(\)\.active\(\)\) \{\s*liveFrames\.flush\(\);\s*apply\(f\);/,
    );
    expect(src).toMatch(/liveFrames\.push\(f\);/);
  });

  it("an unmounted thread drops what waits", () => {
    expect(src).toMatch(/alive = false;\s*liveFrames\.cancel\(\);/);
  });
});
