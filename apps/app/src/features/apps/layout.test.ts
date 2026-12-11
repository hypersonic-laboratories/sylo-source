import { describe, expect, it } from "vitest";

import type { AppId, Placement } from "../../nav/apps";

import { dropAt, GAP, HEAD_H, layoutOf, ROW_H } from "./layout";

const APPS: AppId[] = ["chat", "things", "feed", "ideas", "mepedia", "library"];
const P: Placement = { tabbar: ["chat", "things", "feed"], sidebar: ["library", "ideas"], hidden: ["mepedia"] };
const L = layoutOf(P);

describe("layoutOf", () => {
  it("stacks heading, card and rows, one row high each", () => {
    expect(L.head.tabbar).toBe(0);
    expect(L.card.tabbar).toEqual({ top: HEAD_H, height: 3 * ROW_H });
    expect(L.row.chat).toBe(HEAD_H);
    expect(L.row.feed).toBe(HEAD_H + 2 * ROW_H);
    expect(L.head.sidebar).toBe(HEAD_H + 3 * ROW_H + GAP);
    expect(L.row.library).toBe(L.head.sidebar + HEAD_H);
    expect(L.height).toBe(L.card.hidden.top + ROW_H);
  });

  it("keeps room for one row in an empty group", () => {
    const empty = layoutOf({ tabbar: ["chat"], sidebar: [], hidden: [] });
    expect(empty.card.sidebar.height).toBe(ROW_H);
    expect(empty.card.hidden.top).toBe(empty.card.sidebar.top + ROW_H + GAP + HEAD_H);
  });
});

describe("dropAt", () => {
  const middle = (id: AppId) => (L.row[id] ?? 0) + ROW_H / 2;

  it("lands a row between the rows its middle has passed", () => {
    const d = dropAt(APPS, P, L, "mepedia", middle("library") + 4);
    expect(d.group).toBe("sidebar");
    expect(d.placement.sidebar).toEqual(["library", "mepedia", "ideas"]);
    expect(d.at).toBe(1);
    expect(d.line).toBe(L.row.ideas);
  });

  it("lands at the top of a group above its first row, and at its end below the last", () => {
    const top = dropAt(APPS, P, L, "mepedia", L.card.sidebar.top + 2);
    expect(top.placement.sidebar[0]).toBe("mepedia");
    expect(top.line).toBe(L.row.library);
    const end = dropAt(APPS, P, L, "mepedia", L.card.sidebar.top + 2 * ROW_H - 2);
    expect(end.placement.sidebar).toEqual(["library", "ideas", "mepedia"]);
    expect(end.line).toBe((L.row.ideas ?? 0) + ROW_H);
  });

  it("reorders inside a group, the dragged row's own place not counting", () => {
    const d = dropAt(APPS, P, L, "things", middle("feed") + 6);
    expect(d.placement.tabbar).toEqual(["chat", "feed", "things"]);
    expect(d.at).toBe(2);
  });

  it("puts nothing before Main chat", () => {
    const d = dropAt(APPS, P, L, "feed", 4);
    expect(d.group).toBe("tabbar");
    expect(d.placement.tabbar[0]).toBe("chat");
    expect(d.at).toBe(1);
  });

  it("drops into an empty group", () => {
    const q: Placement = { tabbar: ["chat", "things"], sidebar: ["feed"], hidden: [] };
    const l = layoutOf(q);
    const d = dropAt(APPS, q, l, "feed", l.card.hidden.top + 10);
    expect(d.placement.hidden).toEqual(["feed"]);
    expect(d.line).toBe(l.card.hidden.top);
  });

  it("swaps on a full tab bar, naming the app that goes to the sidebar, and draws no line", () => {
    const full: Placement = { tabbar: ["chat", "things", "feed", "ideas", "mepedia"], sidebar: ["library"], hidden: [] };
    const l = layoutOf(full);
    const d = dropAt(APPS, full, l, "library", (l.row.feed ?? 0) + ROW_H / 2 + 1);
    expect(d.group).toBe("tabbar");
    expect(d.displaced).toBe("ideas");
    expect(d.placement.tabbar).toEqual(["chat", "things", "feed", "library", "mepedia"]);
    expect(d.placement.sidebar).toEqual(["ideas"]);
    expect(d.line).toBeNull();
  });

  it("is the last group for a finger below everything", () => {
    expect(dropAt(APPS, P, L, "things", L.height + 200).group).toBe("hidden");
  });

  it("never loses or doubles an app", () => {
    for (let y = -20; y <= L.height + 40; y += 7) {
      for (const id of APPS.filter((a) => a !== "chat")) {
        const d = dropAt(APPS, P, L, id, y);
        expect([...d.placement.tabbar, ...d.placement.sidebar, ...d.placement.hidden].sort()).toEqual([...APPS].sort());
      }
    }
  });
});

describe("pod apps in the list", () => {
  it("gives a pod app a row like any other, and drops it into the tab bar's slot", () => {
    const withPod: Placement = { tabbar: ["chat", "things"], sidebar: ["a-usage" as AppId], hidden: [] };
    const layout = layoutOf(withPod);
    expect(layout.row["a-usage" as AppId]).toBe(layout.card.sidebar.top);
    const drop = dropAt([...APPS, "a-usage" as AppId], withPod, layout, "a-usage" as AppId, (layout.row.things ?? 0) + ROW_H / 2 + 1);
    expect(drop.placement.tabbar).toEqual(["chat", "things", "a-usage"]);
  });
});
