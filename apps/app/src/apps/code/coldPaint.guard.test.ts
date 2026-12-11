/**
 * What makes Remote's first frame the sessions and the thread last seen (./listKept.ts), held where the screens are wired: the list is kept at module load, forgotten
 * when Remote is turned off, drawn by the store before a source is attached and never acted on, and the screen opens the session on show before the source is there.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const here = filePathOf(new URL("./", import.meta.url));
const read = (name: string) => fs.readFileSync(`${here}${name}`, "utf8");
const app = read("CodeApp.tsx");
const screen = read("CodeScreen.tsx");
const store = read("store.ts");
const off = read("turnedOff.ts");
const kept = read("listKept.ts");

describe("Remote's first frame", () => {
  it("keeps the list in the sealed cache and nowhere else, from the module load, so the cache hands it back before the first render", () => {
    expect(app).toContain("keepList();");
    expect(kept).toContain("keepInCache(useListKept, LIST_SLOT");
    expect(kept).not.toMatch(/localStorage|AsyncStorage|persist\(/);
  });

  it("forgets it when Remote is turned off, once the record is the person's own word, and with the cache at sign-out", () => {
    expect(off).toMatch(/forgetKept\(stillOff\);\s*forgetKeptList\(stillOff\);/);
    expect(kept).toContain("onCacheWipe(");
  });

  it("draws the screen before a source is attached only when there is a list kept, and the one thread draws the kept rows then, with no open of the old store", () => {
    expect(screen).toContain("if (!source && (off || !kept)) {");
    expect(screen).toContain("<ThreadView");
    expect(screen).not.toMatch(/\bopen\(sessionKey\)/);
    // the stream opens when the connection speaks the plane; the rows the device kept are the first frame
    expect(screen).toMatch(/const drawn = streaming \|\| \(keptId !== undefined && cachedThread\(keptId\) !== null\);/);
  });

  it("draws the kept list as the snapshot until the source's first list, and acts on none of it", () => {
    expect(store).toContain("snapshot: shown(EMPTY)");
    expect(store).toContain("snapshot: shown(source.snapshot())");
    expect(store).toContain("return keptViews.has(snapshot) ? undefined : snapshot.sessions.find((s) => s.key === key);");
    // no question is carried, and a computer the source has not told of is idle: setup, folders and starts ask nothing of it
    expect(store).toMatch(/asks: \[\],/);
    expect(store).toContain("map((h) => ({ ...h, online: false,");
  });

  it("chooses the default session only once the cache has had its chance to give back the one that was open", () => {
    expect(screen).toContain("const holding = named === undefined && left === undefined && !settled;");
    // holding draws nothing of Code's own (on a phone only the top row every page has, so the sidebar is in reach)
    expect(screen).toMatch(/holding \? \(\s*<PhoneTop \/>\s*\) : sessionKey \? \(/);
  });

  it("holds no skeleton over kept rows, and names each archived row's Unarchive for its session", () => {
    const sidebar = read("CodeSidebarColumn.tsx");
    expect(sidebar).toContain("if (!loaded && listed.length === 0) return <Loading />;");
    expect(read("SessionRow.tsx")).toContain("accessibilityLabel={t`Unarchive $" + "{name}`}");
  });

  it("keeps what the source lists, once for each change of it", () => {
    expect(store).toContain("rememberList(told);");
    expect(store).toContain("rememberList(source.snapshot());");
  });
});

describe("one steady frame from the first Remote frame to the thread (no empty title, list bones, one bare frame, then the thread)", () => {
  const thread = read("thread/ThreadView.tsx");
  const layout = read("CodeApp.tsx");
  const wait = fs.readFileSync(`${here}../../features/chat/ThreadWait.tsx`, "utf8");
  const fallback = fs.readFileSync(`${here}../../lazy/fallback.tsx`, "utf8");

  it("the bones are drawn in ONE place: the layout's layer (CodeApp) and, while its chunk arrives, the fallback's draw the same WaitFrame; nothing else in Remote draws them", () => {
    expect(layout).toMatch(/\{hiding \? <WaitFrame \/> : null\}/);
    expect(fallback).toMatch(/createElement\(WaitFrame\)/);
    expect(fallback).toMatch(/layoutOpensThread\(pathname\) \? RemoteWait/);
    expect(fallback).toMatch(/isRemoteThread\(key\) \? BareCanvas/);
    for (const file of ["CodeScreen.tsx", "thread/ThreadView.tsx", "NewThread.tsx", "CodeApp.tsx"]) {
      const text = read(file);
      expect(text, file).not.toContain("<ThreadWait");
      expect(text, file).not.toContain("<ChatBones");
    }
  });

  it("the layer stands from the layout's first render, from the address (a state initializer, not an effect), and the thread under it is laid out and not seen or reached", () => {
    expect(layout).toMatch(/useState\(\(\) => createWait\(opensThread\)\)/);
    expect(layout).toMatch(/style=\{hiding \? HIDDEN\.style : styles\.fill\} pointerEvents=\{hiding \? "none" : "box-none"\}/);
    expect(read("waitLayer.tsx")).toMatch(/opacity: 0/);
    expect(read("waitLayer.tsx")).toMatch(/"no-hide-descendants"/);
  });

  it("the cap is the wait's own number (10 s, past the slowest measured rows, never the empty chat's 4 s), from the later of the layer standing and a source attached, once for each time it goes up", () => {
    expect(layout).not.toContain("HOLD_MAX");
    expect(read("threadWait.ts")).toMatch(/export const WAIT_MAX = 10_000;/);
    expect(layout).toMatch(/if \(!standing \|\| !attached\) return;/);
    expect(layout).toMatch(/setTimeout\(wait\.cap, WAIT_MAX\)/);
    expect(layout).toMatch(/\[wait, standing, episode, attached\]/);
  });

  it("the bones are drawn from the first frame (delay 0), so none is blank before the bones come", () => {
    expect(wait).toContain('<ChatBones delay={0} exit="cut" />');
    const types = fs.readFileSync(`${here}../../ui/Skeleton.types.ts`, "utf8");
    expect(types).toContain('loading ? (delay <= 0 ? "bones" : "wait") : "content"');
    expect(thread).not.toContain("ChatBones");
  });
});
