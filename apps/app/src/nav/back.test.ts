import { TabRouter } from "expo-router/build/react-navigation/routers/TabRouter";
import { beforeEach, describe, expect, it } from "vitest";

import { chatMoved, forgetChats, TAB_BACK_BEHAVIOR, tabBackBehavior, takeChatBefore, WEB_TAB_BACK_BEHAVIOR } from "./back";
import { ALL_TABS } from "./tab-table";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const NAMES = ALL_TABS.map((t) => t.id);

// the router the shell builds (app/(app)/_layout.tsx), driven the way its buttons drive it
function shell(backBehavior: "history" | "firstRoute" | "fullHistory") {
  const router = TabRouter({ backBehavior });
  const ctx = { routeNames: NAMES, routeParamList: {}, routeGetIdList: {} };
  type State = ReturnType<typeof router.getInitialState>;
  let state = router.getInitialState(ctx as never);
  const focused = () => state.routes[state.index]?.name;
  return {
    focused,
    /** How many entries the navigator's history holds: expo-router's web linking writes a shorter history to the browser as a step back. */
    length: () => (state as unknown as { history: unknown[] }).history.length,
    go: (name: string) => {
      state = (router.getStateForAction(state, { type: "JUMP_TO", payload: { name } } as never, ctx as never) as State | null) ?? state;
    },
    /** Back: the router's own, or null when it has none (the system then leaves the app). */
    back: () => {
      const next = router.getStateForAction(state, { type: "GO_BACK" } as never, ctx as never) as State | null;
      if (!next) return null;
      state = next;
      return focused();
    },
  };
}

describe("Android's Back between the tabs", () => {
  it("returns to the tab the person came from, wherever Chat was reached from", () => {
    const app = shell(TAB_BACK_BEHAVIOR);
    app.go("mepedia");
    app.go("chat"); // a source in Mepedia that opens a message, a notification, a link, the sidebar
    expect(app.focused()).toBe("chat");
    expect(app.back()).toBe("mepedia");
  });

  it("goes back one tab at a time and then leaves the app, never in a circle", () => {
    const app = shell(TAB_BACK_BEHAVIOR);
    app.go("things");
    app.go("mepedia");
    app.go("things");
    expect(app.back()).toBe("mepedia");
    expect(app.back()).toBe("chat");
    expect(app.back()).toBeNull();
  });

  it("leaves the app from Chat when nothing came before it", () => {
    expect(shell(TAB_BACK_BEHAVIOR).back()).toBeNull();
  });

  it("is set on the shell's tabs on Android and the web, and left to the router on the phone's system bar", () => {
    const layout = fs.readFileSync(new URL("../app/(app)/_layout.tsx", import.meta.url), "utf8");
    expect(layout).toContain("{ backBehavior: tabBackBehavior(Platform.OS) }");
    expect(layout).toContain("options={TABS_OPTIONS}");
    expect(tabBackBehavior("android")).toBe(TAB_BACK_BEHAVIOR);
    expect(tabBackBehavior("web")).toBe(WEB_TAB_BACK_BEHAVIOR);
    expect(tabBackBehavior("ios")).toBeUndefined();
  });

  it("is the setting that does it: the router's default sends every tab to Chat, which left Chat nothing to go back to", () => {
    const app = shell("firstRoute");
    app.go("mepedia");
    app.go("chat");
    expect(app.back()).toBeNull();
  });
});

describe("the web's tab press is a step forward in the browser's history", () => {
  // expo-router's web linking (build/fork/useLinking.js) writes the change of a tab navigator's history length to the browser: longer is pushState,
  // shorter is `history.go(-n)`. A press must never make it shorter.
  const presses = ["mepedia", "chat", "today", "chat", "things", "library", "chat", "chat", "mepedia", "today", "mepedia"];

  it("lengthens the history on every press of another tab, Chat included", () => {
    const app = shell(WEB_TAB_BACK_BEHAVIOR);
    let focused = app.focused();
    for (const name of presses) {
      const before = app.length();
      app.go(name);
      if (name === focused) expect(app.length()).toBeGreaterThanOrEqual(before - 1);
      else expect(app.length()).toBe(before + 1);
      focused = name;
    }
  });

  it("is what the router's default is not: pressing Chat shortens its history, and the browser was sent back for it", () => {
    const app = shell("firstRoute");
    app.go("mepedia");
    const before = app.length();
    app.go("chat");
    expect(app.length()).toBeLessThan(before);
  });

  it("goes back the way the person came, as the browser's Back does", () => {
    const app = shell(WEB_TAB_BACK_BEHAVIOR);
    for (const name of ["today", "chat", "mepedia", "chat"]) app.go(name);
    expect([app.back(), app.back(), app.back(), app.back()]).toEqual(["mepedia", "chat", "today", "chat"]);
  });
});

describe("Android's Back between chats inside Chat", () => {
  beforeEach(forgetChats);

  it("goes back to the chat before, and then to the tabs", () => {
    chatMoved(null, "side-1");
    chatMoved("side-1", "side-2");
    expect(takeChatBefore()).toEqual({ chat: "side-1" });
    expect(takeChatBefore()).toEqual({ chat: null });
    expect(takeChatBefore()).toBeUndefined();
  });

  it("has nothing before a side chat the person was sent to from another tab", () => {
    expect(takeChatBefore()).toBeUndefined();
  });

  it("takes picking the chat before as Back, not as a step further", () => {
    chatMoved(null, "side-1");
    chatMoved("side-1", null);
    expect(takeChatBefore()).toBeUndefined();
  });

  it("ignores opening the chat that is already open, and goes with the person leaving Chat", () => {
    chatMoved("side-1", "side-1");
    expect(takeChatBefore()).toBeUndefined();
    chatMoved(null, "side-1");
    forgetChats();
    expect(takeChatBefore()).toBeUndefined();
  });
});
