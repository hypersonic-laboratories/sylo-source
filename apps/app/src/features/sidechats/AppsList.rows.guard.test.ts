/**
 * The sidebar's apps are drawn again only for what they show. The list is mounted in a shut drawer, the sidebar around it draws at every step of a
 * connection, and the record's own handlers are made again at each of them: rows made from those were all drawn again every time the app came back.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const source = fs.readFileSync(filePathOf(new URL("./AppsList.tsx", import.meta.url)), "utf8");

describe("the sidebar's apps", () => {
  it("make their rows once for what the rows show, and not for the record's handlers or the sidebar's own draw", () => {
    const deps = /const rows = useMemo\(\(\) => \{[\s\S]*?\n {2}\}, \[([^\]]*)\]\);/.exec(source)?.[1];
    expect(deps).toBe("keys, reorder, send, tab, mainSelected, mainUnread, mainNeedsYou, mainDisabled, separator, drawn, locale");
    expect(source).toMatch(/\n {10}\{rows\}\n/);
  });

  it("read the record's write, whether it is ready, and the way to shut the sidebar when they are used, so a drop's handler is not made again for them", () => {
    expect(source).toMatch(/now\.current = \{ set, ready, close \};/);
    const deps = /const send = useCallback\([\s\S]*?\n {4}\[([^\]]*)\],\n {2}\);/.exec(source)?.[1];
    expect(deps).toBe("keys, apps, placement, surface");
  });
});
