// The picker sheet on a wide window: its title sits in the close bar, not in a row of its own under a bar of nothing ("too much room above the title").
import { describe, expect, it } from "vitest";

const node = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
const fs = node?.getBuiltinModule?.("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const pick = fs.readFileSync(new URL("./Pick.tsx", import.meta.url), "utf8");
const detail = fs.readFileSync(new URL("../../ui/DetailSheet.tsx", import.meta.url), "utf8");

describe("the picker's title on a wide window", () => {
  it("is asked to sit in the close bar", () => {
    expect(pick).toMatch(/<DetailSheet[\s\S]*?\n\s+headerInBar\n/);
  });

  it("is drawn once: in the bar, and not again under it, while the phone's sheet keeps its own header", () => {
    expect(detail).toMatch(/\{headerInBar && header \? <View style=\{styles\.barTitle\}>\{header\}<\/View> : null\}/);
    expect(detail).toMatch(/\{phone \|\| headerInBar \? null : pinned\}/);
    // the phone path still draws `pinned` in its own header block
    expect(detail).toMatch(/\{pinned\}\n\s+<\/View>\n\s+<\/GestureDetector>/);
  });

  it("is off for every other sheet", () => {
    expect(detail).toMatch(/headerInBar = false,/);
  });
});
