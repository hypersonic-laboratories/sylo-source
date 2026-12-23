/**
 * Who reads the whole list of sessions. A working session moves its time with every line, and each move is a new list: a reader of the list draws for every
 * one of them. The screen and the thread draw one session, so they read values of it (a key, a computer, a yes or no), and the sidebar, which a phone keeps
 * mounted in a shut drawer, reads the list only while it is on screen.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (file: string): string => fs.readFileSync(filePathOf(new URL(file, import.meta.url)), "utf8");

describe("the list of sessions", () => {
  it.each(["./CodeScreen.tsx", "./gone.ts", "./thread/ThreadView.tsx"])("is not read whole by %s", (file) => {
    expect(read(file)).not.toMatch(/useSessionList(While)?\(/);
  });

  it("is read by the sidebar only while its drawer is open or it is docked", () => {
    const source = read("./CodeSidebarColumn.tsx");
    expect(source).toMatch(/const sessions = useSessionListWhile\(open \|\| docked\);/);
    expect(source).not.toMatch(/useSessionList\(/);
  });

  it("gives the screen the session on show, its computer and its kept id as values of their own", () => {
    const source = read("./CodeScreen.tsx");
    expect(source).toMatch(/const sessionKey = useSessions\(\(s\) =>\s*\(?holding\s*\? undefined\s*: sessionToShow\(/);
    expect(source).toMatch(/const hostOfShown = useSessions\(\(s\) => \(sessionKey === undefined \? undefined : s\.byKey\[sessionKey\]\?\.hostId\)\);/);
    expect(source).toMatch(/const keptId = useSessions\(\(s\) => \{/);
  });

  it("leaves the thread alone when the screen draws: the thread is memoized and its handlers are made once", () => {
    expect(read("./thread/ThreadView.tsx")).toMatch(/export const ThreadView = memo\(function ThreadView\(/);
    const screen = read("./CodeScreen.tsx");
    expect(screen).toMatch(/const onEmptied = useCallback\(/);
    expect(screen).toMatch(/const onOpen = useCallback\(/);
    expect(screen).toMatch(/<ThreadView sessionKey=\{sessionKey\} live=\{streaming\} focused=\{focused\} onEmptied=\{onEmptied\} onOpen=\{onOpen\} \/>/);
  });
});
