// A page of Settings opened from outside Settings opens alone (nav/settings-links.ts): the action it becomes, and the links it leaves as they are.
import { describe, expect, it } from "vitest";

import {
  aloneInSettings,
  firstPageNeedsClose,
  frontNames,
  opensOnlySheet,
  type QueuedAction,
  runEach,
  SETTINGS_SHEETS,
  type SettingsLinkEnv,
  SHEET_ROUTE_ID,
  settingsIsOnTop,
  settingsRouteId,
} from "./settings-links";

const link = (href: string, event = "PUSH", withAnchor?: boolean): QueuedAction => ({
  type: "ROUTER_LINK",
  payload: { href, options: { event, ...(withAnchor === undefined ? {} : { withAnchor }) } },
});

// what expo-router's getStateFromPath makes of /settings/<page>: the anchor's first page under it
const stateOf = (href: string) => {
  const [path = "", query = ""] = href.split("?");
  const page = path.replace("/settings/", "");
  const params = Object.fromEntries(new URLSearchParams(query));
  return { routes: [{ name: "settings", state: { routes: [{ name: "index" }, { name: page, params, path: href }] } }] };
};

const env = (over: Partial<SettingsLinkEnv> = {}): SettingsLinkEnv => ({ native: true, settingsOnTop: () => false, stateOf, ...over });

describe("a push of a Settings page from outside Settings", () => {
  it("becomes a push of the settings route whose stack is that page alone, with its parameters", () => {
    expect(aloneInSettings(link("/settings/unlock-log"), env())).toEqual({
      type: "PUSH",
      payload: { name: "settings", params: { state: { index: 0, routes: [{ name: "unlock-log", params: {}, path: "/settings/unlock-log" }] } } },
    });
    const withParams = aloneInSettings(link("/settings/vault/add-login?site=netflix.com"), env());
    expect((withParams.payload as { params: { state: { routes: { params: object }[] } } }).params.state.routes[0]?.params).toEqual({ site: "netflix.com" });
  });

  it("is the same whether Settings was mounted ahead or not (the action does not read what the stack holds)", () => {
    const action = aloneInSettings(link("/settings/plan"), env());
    expect(aloneInSettings(link("/settings/plan"), env({ settingsOnTop: () => false }))).toEqual(action);
    expect((action.payload as { params: { state: { routes: unknown[] } } }).params.state.routes).toHaveLength(1);
  });

  it("is a navigate too (a link or router.navigate), and a dynamic page names its route as the router does", () => {
    const dynamic = aloneInSettings(link("/settings/calls/abc", "NAVIGATE"), {
      ...env(),
      stateOf: () => ({ routes: [{ name: "settings", state: { routes: [{ name: "calls/[id]", params: { id: "abc" } }] } }] }),
    });
    expect(dynamic.type).toBe("PUSH");
    expect((dynamic.payload as { params: { state: { routes: { name: string }[] } } }).params.state.routes[0]?.name).toBe("calls/[id]");
  });
});

describe("what is left as it came", () => {
  it("a link made inside an open Settings: the next page on its stack", () => {
    const action = link("/settings/plan");
    expect(aloneInSettings(action, env({ settingsOnTop: () => true }))).toBe(action);
  });

  it("the web, a replace, a preload, a dismissTo, a link that asks for its anchor, Settings' own index, and anything that is not a link", () => {
    for (const [action, over] of [
      [link("/settings/plan"), { native: false }],
      [link("/settings/plan", "REPLACE"), {}],
      [link("/settings/plan", "PRELOAD"), {}],
      [link("/settings/plan", "POP_TO"), {}],
      [link("/settings/plan", "PUSH", true), {}],
      [link("/settings"), {}],
      [link("/things/abc"), {}],
      [{ type: "GO_BACK" }, {}],
    ] as [QueuedAction, Partial<SettingsLinkEnv>][]) {
      expect(aloneInSettings(action, env(over))).toBe(action);
    }
  });

  it("a page the router has no state for", () => {
    const action = link("/settings/nowhere");
    expect(aloneInSettings(action, env({ stateOf: () => undefined }))).toBe(action);
  });
});

describe("Settings is open when it is the screen in front", () => {
  const root = (routes: string[], index?: number) => ({ index, routes: routes.map((name) => ({ name })) });

  it("is not open when a screen was pushed over it: a link from that screen opens Settings again, over it", () => {
    expect(settingsIsOnTop(root(["(app)", "settings"]))).toBe(true);
    expect(settingsIsOnTop(root(["(app)", "settings", "remote"]))).toBe(false);
    expect(settingsIsOnTop(root(["(app)", "settings", "remote"], 1))).toBe(true);
    expect(settingsIsOnTop(root(["(app)"]))).toBe(false);
    expect(settingsIsOnTop(undefined)).toBe(false);
  });

  it("follows each navigator's focused route down, whatever wraps the root stack", () => {
    const wrapped = {
      routes: [{ name: "__root", state: { index: 1, routes: [{ name: "(app)" }, { name: "settings", state: { routes: [{ name: "plan" }] } }] } }],
    };
    expect(frontNames(wrapped)).toEqual(["__root", "settings", "plan"]);
    expect(settingsIsOnTop(wrapped)).toBe(true);
  });

  it("and a link is judged against the screens in front when its turn comes, not against the state from before the first", () => {
    // a Back that closes Settings, then a push of one of its pages: the second is judged after the first was dispatched
    let open = true;
    const dispatched: QueuedAction[] = [];
    const queue = { queue: [{ type: "GO_BACK" }, link("/settings/plan")] as unknown[] };
    const run = () => {
      for (const action of queue.queue.splice(0) as QueuedAction[]) {
        dispatched.push(action);
        if (action.type === "GO_BACK") open = false;
      }
    };
    runEach(queue, run, {}, (action) => aloneInSettings(action, env({ settingsOnTop: () => open })));
    expect(dispatched.map((action) => action.type)).toEqual(["GO_BACK", "PUSH"]);
    expect(queue.queue).toEqual([]);
  });

  it("keeps a link made while the queue runs, and runs it after the ones before it", () => {
    const seen: string[] = [];
    const queue = { queue: [{ type: "A" }, { type: "B" }] as unknown[] };
    const run = () => {
      for (const action of queue.queue.splice(0) as QueuedAction[]) {
        seen.push(action.type);
        if (action.type === "A") queue.queue.push({ type: "C" });
      }
    };
    runEach(queue, run, {}, (action) => action);
    expect(seen).toEqual(["A", "B", "C"]);
  });
});

describe("a link that opens only a sheet of Settings", () => {
  const stackOf = (...names: string[]) => ({ index: 0, routes: names.map((name) => ({ name })) });

  it("presents Settings transparently, so the sheet lies over the page the person was on: the receipt's View, Connect email, the model notice", () => {
    for (const sheet of ["detail", "connect-sheet", "model-add"]) {
      const action = aloneInSettings(link(`/settings/${sheet}`), env({ stateOf: () => ({ routes: [{ name: "settings", state: stackOf(sheet) }] }) }));
      const state = (action.payload as { params: { state: { routes: { name: string }[] } } }).params.state;
      expect(state.routes.map((route) => route.name)).toEqual([sheet]);
      expect(opensOnlySheet(state), sheet).toBe(true);
    }
  });

  it("does not for a page, nor for a sheet that comes with a page under it", () => {
    expect(opensOnlySheet(stackOf("unlock-log"))).toBe(false);
    expect(opensOnlySheet(stackOf("model"))).toBe(false);
    expect(opensOnlySheet(stackOf("model", "model-add"))).toBe(false);
    expect(opensOnlySheet(stackOf())).toBe(false);
    expect(opensOnlySheet(undefined)).toBe(false);
  });

  it("covers every sheet the phone draws, the model dialogs among them; report is a page on the phone", () => {
    for (const name of ["model-add", "model-detail", "model-remove", "detail", "connect-sheet", "disconnect", "logout", "activity-event"]) {
      expect(SETTINGS_SHEETS.has(name), name).toBe(true);
    }
    expect(SETTINGS_SHEETS.has("report")).toBe(false);
  });
});

describe("a sheet-only link on a Settings that was mounted ahead", () => {
  // the root stack holds a `settings` route mounted ahead (a preload: no params, so it was mounted as a normal modal), and the router matches a PUSH to a route
  // by name and by this id (expo-router's StackRouter: `id === getId({ params: route.params })`, for the routes and the preloaded routes alike)
  const warm = { key: "settings-warm", name: "settings", params: undefined };
  const sheetLink = (sheet: string) =>
    aloneInSettings(link(`/settings/${sheet}`), env({ stateOf: () => ({ routes: [{ name: "settings", state: { index: 0, routes: [{ name: sheet }] } }] }) }));
  const pageLink = aloneInSettings(
    link("/settings/unlock-log"),
    env({ stateOf: () => ({ routes: [{ name: "settings", state: { index: 0, routes: [{ name: "unlock-log" }] } }] }) }),
  );
  const paramsOf = (action: QueuedAction) => (action.payload as { params: { state: { routes: { name: string }[] } } }).params;

  it("does not match the preloaded route: it gets a route of its own, which mounts transparent", () => {
    const wanted = settingsRouteId(paramsOf(sheetLink("connect-sheet")));
    expect(wanted).toBe(SHEET_ROUTE_ID);
    expect(wanted).not.toBe(settingsRouteId(warm.params));
  });

  it("is the same for every sheet, so a second sheet-only link finds the open one rather than stacking another", () => {
    expect(settingsRouteId(paramsOf(sheetLink("detail")))).toBe(settingsRouteId(paramsOf(sheetLink("model-add"))));
  });

  it("leaves a page link, a plain open and a sheet that comes with a page on the route mounted ahead (no id: they match it)", () => {
    expect(settingsRouteId(paramsOf(pageLink))).toBeUndefined();
    expect(settingsRouteId(undefined)).toBeUndefined();
    expect(settingsRouteId({})).toBeUndefined();
    expect(settingsRouteId({ state: { routes: [{ name: "model" }, { name: "model-add" }] } })).toBeUndefined();
  });
});

describe("the first page of Settings' stack", () => {
  const stack = { routes: [{ key: "a" }, { key: "b" }] };
  it("has Close unless it is the index (which draws its own) or has a Back under it", () => {
    expect(firstPageNeedsClose({ key: "a", name: "unlock-log" }, stack)).toBe(true);
    expect(firstPageNeedsClose({ key: "a", name: "index" }, stack)).toBe(false);
    expect(firstPageNeedsClose({ key: "b", name: "plan" }, stack)).toBe(false);
    expect(firstPageNeedsClose({ key: "a", name: "plan" }, { routes: [] })).toBe(false);
  });
});
