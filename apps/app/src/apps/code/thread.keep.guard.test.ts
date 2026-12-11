/**
 * The thread's data path keeps identity (the app's tests have no component renderer, so these read the sources): the items go through `keepSame` before the
 * store and the held rows see them, the callbacks the list is handed read what changes through a ref so a parent that draws again never hands it new ones, and
 * the screens above the thread (the layout, the screen, the sidebar) select what they draw and not the whole snapshot, so a line in the open thread does not
 * draw them.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const code = (path: string) =>
  fs
    .readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("the thread's data path", () => {
  const thread = code("./thread/ThreadView.tsx");

  it("hands the store and the held rows the items kept by value", () => {
    // the rows built for the last threads are held by session, and an item that says the same is the object it was
    expect(thread).toMatch(/const built = listItemsOf\(thread\.rows, held, Date\.now\(\), atOf, reacted\);/);
    expect(thread).toMatch(/heldItems\(sessionKey\)/);
  });

  it("gives the list callbacks that do not change when the thread draws again", () => {
    expect(thread).toMatch(/const renderItem = useCallback\(\s*\(l: ListItem\) => \(/);
    expect(thread).toMatch(/const keyExtractor = useCallback\(\(l: ListItem\) => l\.id, \[\]\)/);
    expect(thread).toMatch(/const toLatest = useCallback\(/);
    expect(thread).toMatch(/const focusComposer = useCallback\(/);
    expect(thread).toMatch(/const plane = useMemo\(/);
  });
});

describe("the screens above the thread", () => {
  it.each(["./CodeApp.tsx", "./CodeScreen.tsx", "./CodeSidebarColumn.tsx", "./folders.ts", "./thread/ThreadView.tsx"])(
    "%s selects no whole snapshot",
    (file) => {
      expect(code(file)).not.toMatch(/useCode\(\(s\) => s\.snapshot\)/);
    },
  );
});
