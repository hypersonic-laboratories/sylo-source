/**
 * What Remote's thread screen costs when its thread patches without a row changing (a page read, a flag, a poll that brought nothing new): the screen draws, and
 * it must not draw the composer and the whole list again for it. Their elements are made over what they show, and the list is handed one function to hear its
 * measured rows for as long as the rows being measured are the same.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const thread = read("./thread/ThreadView.tsx");
const held = read("../../features/chat/held-rows.ts");

describe("Remote's thread screen", () => {
  it("makes its composer, its empty note and its list over what they show, not anew on every draw", () => {
    // the composer is given a memoised `plane` and a boolean of the rows, and the one list is handed callbacks that keep their identity
    expect(thread).toContain("const plane = useMemo(");
    expect(thread).toContain("const top = useMemo(");
    expect(thread).toContain("const foot = useMemo(");
    expect(thread).not.toMatch(/const top = \(\s*</);
    expect(thread.match(/<ChatList\b/g)?.length).toBe(1);
    expect(thread).toContain("data={drawn}");
    expect(thread).toContain("renderItem={renderItem}");
  });

  it("hands the list one function to hear its measured rows", () => {
    expect(held).toMatch(/const onMeasured = useCallback\(/);
    expect(held).not.toMatch(/const onMeasured = \(/);
  });
});
