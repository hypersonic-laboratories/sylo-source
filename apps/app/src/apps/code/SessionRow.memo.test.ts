// A session row draws again only when what it draws changed: opening a session must not draw every row of the list.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import type { Session } from "./model";
import { sameRow } from "./sessionRowSame";

const session = { key: "a", title: "t", state: "idle", at: 1, folder: "/x", hostId: "h", harness: "claude" } as unknown as Session;
const props = (over: Record<string, unknown> = {}) =>
  ({
    session,
    host: undefined,
    off: false,
    away: false,
    selected: false,
    now: 10,
    seenAt: undefined,
    name: "t",
    menuOpen: false,
    onOpen: () => undefined,
    onArchive: () => undefined,
    onUnarchive: () => undefined,
    onHold: () => undefined,
    ...over,
  }) as Parameters<typeof sameRow>[0];

describe("sameRow", () => {
  it("ignores handlers made again for the same session", () => {
    expect(sameRow(props(), props())).toBe(true);
  });
  it.each([{ selected: true }, { menuOpen: true }, { now: 11 }, { name: "u" }, { away: true }, { off: true }, { seenAt: 5 }, { session: { ...session } }])(
    "draws again for %j",
    (over) => {
      expect(sameRow(props(), props(over))).toBe(false);
    },
  );
});

describe("the row", () => {
  it("is memoized on sameRow, so the sidebar's draw for one opened session leaves the rest", () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const source = fs.readFileSync(filePathOf(new URL("./SessionRow.tsx", import.meta.url)), "utf8");
    expect(source).toMatch(/export const SessionRow = memo\(function SessionRow/);
    expect(source.trimEnd()).toMatch(/\}, sameRow\);$/);
  });
});

describe("the sidebar", () => {
  it("holds the order still (./steady.ts), the pointer or a finger on the rows included", () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const source = fs.readFileSync(filePathOf(new URL("./CodeSidebarColumn.tsx", import.meta.url)), "utf8");
    expect(source).toMatch(/const \{ list: listed, on: touch \} = useSteady\(sorted\.listed\)/);
    // Recents (the steady list, less what is pinned or in a section of the person's own) is the list the pointer holds still
    expect(source).toMatch(/<View \{\.\.\.touch\}>\s*<SwipeGroup>\{listIn\(recents, "recents"\)\}<\/SwipeGroup>/);
  });
});
