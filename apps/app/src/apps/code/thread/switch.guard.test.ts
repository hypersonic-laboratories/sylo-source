// The new thread is one switch in one place; a session opened on the data plane is a state change, never a route that mounts the screen again.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(filePathOf(new URL(`../${name}`, import.meta.url)), "utf8");

describe("the one switch to the new thread", () => {
  it("CodeScreen draws ThreadView once, and opens its stream from the transport and the computer's advertisement", () => {
    const screen = read("CodeScreen.tsx");
    expect(screen.match(/<ThreadView/g)).toHaveLength(1);
    expect(screen).toMatch(/streamPathFor\(hostOfShown\)/);
    expect(screen).not.toMatch(/threadPath|pathToDraw|planeDenied/);
  });
  it("the sidebar opens a session on the data plane through the sessions store, before any route", () => {
    const sidebar = read("CodeSidebarColumn.tsx");
    const open = sidebar.slice(sidebar.indexOf("export function openSession"), sidebar.indexOf("export function openNewSession"));
    expect(open.indexOf("useSessions.getState().open(key)")).toBeGreaterThan(-1);
    expect(open.indexOf("useSessions.getState().open(key)")).toBeLessThan(open.indexOf("router.replace"));
  });
  it("the tap starts the session's read before the thread is drawn, through one open the thread then joins", () => {
    const sidebar = read("CodeSidebarColumn.tsx");
    const open = sidebar.slice(sidebar.indexOf("export function openSession"), sidebar.indexOf("export function openNewSession"));
    expect(open).toMatch(/useSessions\.getState\(\)\.open\(key\);\s*warmStream\(transport, picked\);/);
    expect(sidebar).toMatch(/transport\.warm\(key, cachedThread\(cacheIdOf\(key\)\)\?\.cursor\)/);
    // the thread is not live until the connection says so: it opens nothing of its own before
    expect(read("thread/ThreadView.tsx")).toMatch(/const transport = live \? bound : undefined;/);
    expect(read("CodeScreen.tsx")).toMatch(/live=\{streaming\}/);
  });
  it("the new thread never reads the old store's thread or opens it", () => {
    const view = read("thread/ThreadView.tsx");
    // the header's task count is the one thing it reads there: tasks are not a stream block
    expect(view).not.toMatch(/s\.threads\[(?!sessionKey\]\?\.tasks\b)|\.open\(sessionKey\)|showEarlier|router\.replace/);
  });
  it("the thread's column has a web variant that never subscribes to AppState (react-native-web throws on its focus event)", () => {
    expect(read("thread/ThreadView.tsx")).not.toMatch(/features\/chat\/KeyboardColumn/);
    expect(read("thread/ThreadView.tsx")).toMatch(/from "\.\/ThreadColumn"/);
    expect(read("thread/ThreadColumn.web.tsx").replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/AppState|useReanimatedKeyboardAnimation|KeyboardController/);
  });
  it("the list's pinned report drives the jump-to-latest circle, which is mounted above the composer", () => {
    const view = read("thread/ThreadView.tsx");
    expect(view).toMatch(/<ChatList[\s\S]*onPinnedChange=\{onPinnedChange\}/);
    expect(view).toMatch(/<JumpToLatest visible=\{away && items\.length > 0\}/);
    expect(read("thread/away.ts")).toMatch(/setAway\(!pinned\)/);
  });
});
