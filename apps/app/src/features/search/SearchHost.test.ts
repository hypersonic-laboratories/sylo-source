/** The search layer draws an app's own search when the sidebar's field asked for that app's scope, and the app's one search otherwise. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const slot = vi.hoisted(() => ({ search: undefined as object | undefined }));
// a server render reads a store's initial state, not what was set: the store here is a plain one the test sets
const shell = vi.hoisted(() => ({ tab: "remote" as string | null, closed: 0 }));
vi.mock("@/nav/accessory/store", () => ({ useShell: (pick: (s: object) => unknown) => pick(shell) }));
vi.mock("@/nav/url-tab", () => ({ currentUrlTab: () => null }));
const asked = vi.hoisted(() => ({ open: false, scope: null as string | null }));
vi.mock("../chat/search/open-search", () => ({
  useSearchOpen: Object.assign((pick: (s: object) => unknown) => pick(asked), {
    getState: () => ({ close: () => void shell.closed++ }),
  }),
}));
vi.mock("./Search", () => ({ Search: () => createElement("i", { "data-mark": "main-search" }) }));
vi.mock("@/nav/app-sidebar", () => ({ useAppSidebar: (id: string | null) => (id === "remote" ? { search: slot.search } : undefined) }));

import { SearchHost } from "./SearchHost";

const draw = () => renderToStaticMarkup(createElement(SearchHost));

afterEach(() => {
  asked.open = false;
  asked.scope = null;
  slot.search = undefined;
  shell.tab = "remote";
  shell.closed = 0;
});

describe("SearchHost", () => {
  it("draws nothing while closed", () => {
    expect(draw()).toBe("");
  });

  it("draws the app's one search for the unscoped ask", () => {
    asked.open = true;
    expect(draw()).toContain("main-search");
  });

  it("draws Remote's own search, and not the app's, when the ask is scoped to Remote", () => {
    slot.search = { Screen: () => createElement("i", { "data-mark": "remote-search" }), hint: "h" };
    asked.open = true;
    asked.scope = "remote";
    const out = draw();
    expect(out).toContain("remote-search");
    expect(out).not.toContain("main-search");
  });

  it("draws nothing, and not the app's one search, for a scope with no search of its own", () => {
    asked.open = true;
    asked.scope = "remote";
    expect(draw()).toBe("");
  });

  it("draws nothing while the tab on show is not the scope's app", () => {
    slot.search = { Screen: () => createElement("i", { "data-mark": "remote-search" }), hint: "h" };
    asked.open = true;
    asked.scope = "remote";
    shell.tab = "chat";
    expect(draw()).toBe("");
  });
});
