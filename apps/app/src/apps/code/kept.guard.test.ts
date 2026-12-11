/**
 * What keeps Remote's place and messages, held where the screens are wired: the open session is remembered, a session's kept lines paint before a read, Coding sessions turned off forgets them, and nothing of it lies anywhere but the app's
 * one sealed cache (./kept.ts).
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string): string[];
};
const here = filePathOf(new URL("./", import.meta.url));
const read = (name: string) => fs.readFileSync(`${here}${name}`, "utf8");
const screen = read("CodeScreen.tsx");
const thread = read("thread/ThreadView.tsx");
const app = read("CodeApp.tsx");
const store = read("store.ts");
const kept = read("kept.ts");

describe("Remote keeps its place", () => {
  it("shows the session that was open when no session is named, and keeps the one on screen", () => {
    expect(screen).toContain("sessionToShow({ named, left, sessions: sessionsOf(s), loaded, marks, shown: onShow.current })");
    expect(screen).toContain("if (named !== undefined && sessionKey !== undefined) keepOpen(sessionKey);");
  });

  it("opens a session's list at its newest row, with the rows the last visit kept in the first frame", () => {
    // each session is a thread of its own (keyed by it), and the list is inverted: offset 0 is the newest row, so no scroll place is kept or restored
    expect(thread).toMatch(/<ThreadBody\s+key=\{`\$\{sessionKey\}:\$\{attempt\}`\}/);
    expect(read("thread/ChatList.tsx")).toContain("inverted");
    expect(thread).not.toMatch(/useKept|placeOf|startAt/);
    // the kept blocks are read in the state's first value, and the rows' store is seeded with the first build: nothing draws twice before the first paint
    expect(read("data/useThread.ts")).toContain("const [blocksKept] = useState(() => (id ? heldBlocks(id) : undefined));");
    expect(thread).toContain("createThreadStore([...items].reverse().map(chatItemOf), (turn, reaction) => {");
  });
});

describe("Remote keeps its messages", () => {
  it("paints a session's kept lines as it is opened, and the newest page settles them", () => {
    expect(store).toMatch(/keepOpen\(key, true\);\s*seedFromCache\(key\);\s*void readOpen\(\);/);
    expect(store).toMatch(/\|\| thread\.cached === true\) &&\s*session\.session !== undefined &&\s*session\.run === undefined/);
    expect(store).toContain("settledWith = fromEnd && thread.cached === true ? reconciled(thread, got) : undefined");
  });

  it("keeps lines only through the app's cache: no store of Remote's own on disk", () => {
    expect(kept).toContain("keepInCache(source, slot,");
    expect(kept).toContain("keepInCache(useKept, KEPT_SLOT");
  });

  it("is forgotten when Coding sessions is turned off: the layout hands the turn-off to `codeTurnedOff`, once the record is the person's own word", () => {
    expect(app).toMatch(/codeTurnedOff\(record\.ready, \(\) => off\.current\)/);
    expect(app).toContain("keepIndex();");
  });

  it("writes what is waiting when the app leaves the front, and a switch of session at once", () => {
    expect(app).toMatch(/if \(next !== "active"\) flushCache\(\);/);
    expect(kept).toMatch(/useKept\.getState\(\)\.setOpen\(key\);\s*flushCache\(\);/);
  });

  it("lies nowhere in the clear: no file of Remote's writes to a store, cookie, address or setting of its own", () => {
    // these are the only ways a screen of this app keeps a thing on disk besides the sealed cache (core/cache): none is used here
    const forbidden = [
      /localStorage|sessionStorage|document\.cookie/,
      /AsyncStorage|SecureStore|createMMKV|react-native-mmkv/,
      /zustandStorage|zustand\/middleware|\bpersist\(/,
      /writeFile|FileSystem\.|indexedDB\.open/,
      /history\.(replaceState|pushState)|router\.setParams/,
    ];
    const files = fs.readdirSync(here).filter((name) => /\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name));
    expect(files.length).toBeGreaterThan(20);
    // no screen writes the address by hand: a new session opens at its own id with a router replace
    const found = files.flatMap((name) => forbidden.filter((pattern) => pattern.test(read(name))).map((pattern) => `${name}: ${pattern}`));
    expect(found).toEqual([]);
  });
});
