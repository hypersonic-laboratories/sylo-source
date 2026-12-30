// The desktop window's side of ./desk-pane.ts: a chat that opens in the main column offers the typing to its box once, as it opens and never later; the
// routes over the app go back to it; the routes in Chat say what the main column shows; and the sidebar moves between chats in place.
import { createElement, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

const at = vi.hoisted(() => ({ went: [] as string[], frames: [] as (() => void)[], params: { id: "c-sam" } as { id?: string } }));

vi.mock("@/nav/desktop", () => ({ DESKTOP: true }));
vi.mock("@/ui/pointer", () => ({ FINE_POINTER: true }));
vi.mock("expo-router", () => ({
  router: {
    dismissTo: (to: string) => at.went.push(`dismissTo ${to}`),
    navigate: (to: string) => at.went.push(`navigate ${to}`),
    replace: (to: string) => at.went.push(`replace ${to}`),
  },
  Redirect: () => null,
  // the page is the one in front for as long as it is drawn
  useFocusEffect: (run: () => undefined | (() => void)) => useEffect(run, [run]),
  useLocalSearchParams: () => at.params,
}));

const { goToChat, inChat, overTheApp, useDeskFocus, usePane } = await import("./desk-pane");

/** What the window's page holds: the element that has the typing. */
const page = { activeElement: null as unknown };
let root: HookRoot;

beforeEach(() => {
  at.went.length = 0;
  at.frames.length = 0;
  at.params = { id: "c-sam" };
  page.activeElement = null;
  usePane.setState({ shown: null });
  vi.stubGlobal("document", page);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => at.frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  vi.unstubAllGlobals();
});

/** The frames asked for so far, run. */
const nextFrames = () => at.frames.splice(0).forEach((run) => run());

describe("a chat that opens in the main column", () => {
  const box = () => ({ focus: vi.fn() });
  const Chat = ({ field, mayWrite, focused }: { field: { current: ReturnType<typeof box> }; mayWrite: boolean; focused: boolean }) => {
    useDeskFocus(field as never, mayWrite, focused);
    return null;
  };

  it("puts the typing in its box as it opens, where the box can be written to", () => {
    const field = { current: box() };
    root.render(createElement(Chat, { field, mayWrite: true, focused: true }));
    nextFrames();
    expect(field.current.focus).toHaveBeenCalledOnce();
  });

  it("never takes the typing later, once a box that couldn't be written to at the opening can", () => {
    const field = { current: box() };
    // a group still being checked, a chat that is shut
    root.render(createElement(Chat, { field, mayWrite: false, focused: true }));
    nextFrames();
    // the person went on to type in the sidebar's search meanwhile; the chat is checked, and can be written to now
    root.render(createElement(Chat, { field, mayWrite: true, focused: true }));
    nextFrames();
    expect(field.current.focus).not.toHaveBeenCalled();
  });

  it("leaves the typing where it is in another field, and takes nothing while another page is in front", () => {
    const field = { current: box() };
    page.activeElement = { tagName: "INPUT" };
    root.render(createElement(Chat, { field, mayWrite: true, focused: true }));
    nextFrames();
    root.render(createElement(Chat, { field, mayWrite: true, focused: false }));
    nextFrames();
    expect(field.current.focus).not.toHaveBeenCalled();
    // its own box already having it is no other field
    page.activeElement = field.current;
    root.render(createElement(Chat, { field, mayWrite: true, focused: true }));
    nextFrames();
    expect(field.current.focus).toHaveBeenCalledOnce();
  });
});

describe("the routes in the window", () => {
  const Screen = () => null;

  it("take an address over the app back to the app under it, and the page opens in Chat's main column", () => {
    root.render(createElement(overTheApp("person", Screen)));
    at.params = { id: "CCCCCCCCCCCCCCCCCCCCCC" };
    root.render(createElement(overTheApp("group", Screen)));
    root.render(createElement(overTheApp("list", Screen)));
    expect(at.went).toEqual(["dismissTo /chat/people/c-sam", "dismissTo /chat/people/groups/CCCCCCCCCCCCCCCCCCCCCC", "dismissTo /chat/people"]);
  });

  it("say what the main column shows while their page is in front, and no longer once it isn't", () => {
    root.render(createElement(inChat("person", Screen)));
    expect(usePane.getState().shown).toEqual({ page: "person", id: "c-sam" });
    root.unmount();
    expect(usePane.getState().shown).toBeNull();
    root = hookRoot();
  });
});

describe("the sidebar moving between chats", () => {
  it("puts the chat it opens in place of the chat open in the main column, and on top of anything else", () => {
    goToChat("/chat/people/c-jo" as never);
    usePane.setState({ shown: { page: "list", id: "" } });
    goToChat("/chat/people/c-jo" as never);
    usePane.setState({ shown: { page: "person", id: "c-sam" } });
    goToChat("/chat/people/c-jo" as never);
    usePane.setState({ shown: { page: "group", id: "CCC" } });
    goToChat("/chat/people/c-sam" as never);
    expect(at.went).toEqual(["navigate /chat/people/c-jo", "navigate /chat/people/c-jo", "replace /chat/people/c-jo", "replace /chat/people/c-sam"]);
  });
});
