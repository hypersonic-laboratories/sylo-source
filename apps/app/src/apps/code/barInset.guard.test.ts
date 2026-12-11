/** The top of the one thread: the list starts below the header by its measured height, and an away computer adds no card over the rows (it is said in the header's line and the rail). */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(`${filePathOf(new URL("./", import.meta.url))}${name}`, "utf8");

describe("the header and the list's top", () => {
  it("starts the list below the header's measured height, flush under it, and puts no offline card over the rows", () => {
    const thread = read("thread/ThreadView.tsx");
    expect(thread).toContain("const top = useMemo(() => <View style={{ height: chrome.headerH + 8 }} />, [chrome.headerH]);");
    expect(thread).toContain("ListFooterComponent={top}");
    expect(thread).toContain("onLayout={chrome.onHeaderLayout}");
    expect(thread).not.toMatch(/OfflineBar|barRoom/);
    // the away line is the header's and the rail's, from the computer's own readiness words
    expect(thread).toContain("headerLine({ harness: session.harness, state }, hostName)");
    expect(thread).toContain("hostStatus={hostStatus}");
  });
});
