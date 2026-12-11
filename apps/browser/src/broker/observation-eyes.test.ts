// The observation from minor 44 (the browser-box spec, rule 35 and change `eyes-and-hands`): a ref new to a look on a page seen before is marked, a page too
// long for one result keeps its head and its tail with a gap line between, and a node the page lays out but does not show is not listed.
import { readObservation } from "@sylo/protocol/box/observation";
import { MAX_RESULT_TEXT, type RoleWord } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { AxNode } from "./ax.ts";
import { treeOf } from "./ax.ts";
import { type Page, type PageNode, RefBook, writeObservation } from "./observation.ts";

const EYES = 44;
let keys = 0;

function node(role: RoleWord | undefined, name = "", more: Partial<Omit<PageNode, "role" | "name">> = {}): PageNode {
  keys += 1;
  return { key: `k${keys}`, role, name, states: [], ignored: false, children: [], ...more };
}

function page(children: readonly PageNode[]): Page {
  return {
    title: "Example",
    url: "https://www.example.com/",
    tabs: [{ tab: "t1", current: true, title: "Example", url: "https://www.example.com/" }],
    root: node(undefined, "Example", { children }),
  };
}

const lines = (text: string): string[] => text.split("\n").slice(5);

describe("a ref new to a look", () => {
  it("is marked on a page whose look holds refs given before, and on no page seen for the first time", () => {
    const refs = new RefBook();
    const save = node("button", "Save");
    const before = writeObservation(page([save]), refs, { minor: EYES });
    expect(lines(before)).toEqual(['  e1 button "Save"']);
    const after = writeObservation(page([save, node("button", "Saved, undo")]), refs, { minor: EYES });
    expect(lines(after)).toEqual(['  e1 button "Save"', '  *e2 button "Saved, undo"']);
    const read = readObservation(after);
    expect(read.ok && read.observation.nodes.map((each) => [each.ref, each.fresh])).toEqual([
      ["e1", undefined],
      ["e2", true],
    ]);
    // Seen again, it is no longer new; and an earlier minor is written as before.
    expect(lines(writeObservation(page([save, node("button", "Other")]), refs, { minor: 43 }))).toEqual(['  e1 button "Save"', '  e3 button "Other"']);
  });
});

describe("a page too long for one result", () => {
  const long = (count: number): PageNode[] => [
    ...Array.from({ length: count }, (_, at) => node("link", `Product number ${at} with a name long enough to fill a page quickly`)),
    node("dialog", "Basket", { children: [node("button", "Done")] }),
  ];

  it("keeps its head and its tail, with the gap line where lines were left out, within the cap", () => {
    const text = writeObservation(page(long(1000)), new RefBook(), { minor: EYES });
    expect([...text].length).toBeLessThanOrEqual(MAX_RESULT_TEXT);
    const read = readObservation(text);
    expect(read.ok).toBe(true);
    const observation = read.ok ? read.observation : undefined;
    expect(observation?.gap).toBeGreaterThan(0);
    expect(observation?.more).toBe(1002 - (observation?.nodes.length ?? 0));
    expect(lines(text).at(-1)).toMatch(/^ {4}e\d+ button "Done"$/u);
    expect(lines(text)).toContain(`[more not shown here: ${observation?.more} more lines]`);
    // The head is most of it.
    expect(observation?.gap ?? 0).toBeGreaterThan((observation?.nodes.length ?? 0) * 0.7);
  });

  it("is cut at its tail alone on an earlier minor", () => {
    const text = writeObservation(page(long(1000)), new RefBook(), { minor: 43 });
    expect(text).not.toContain('"Done"');
    expect(text.split("\n").at(-1)).toMatch(/^\[more not shown: \d+ more lines\]$/u);
  });
});

describe("a node the page lays out but does not show", () => {
  const ax = (nodeId: string, role: string, name: string, dom: number, childIds: string[] = [], parentId?: string): AxNode =>
    ({
      nodeId,
      role: { type: "role", value: role },
      name: { type: "computedString", value: name },
      // biome-ignore lint/style/useNamingConvention: the DevTools protocol's own name.
      backendDOMNodeId: dom,
      childIds,
      ignored: false,
      ...(parentId === undefined ? {} : { parentId }),
    }) as AxNode;

  it("lists no words, heading or alert of it, and keeps its controls", () => {
    const nodes = [
      ax("1", "RootWebArea", "Shop", 1, ["2", "3", "4", "5"]),
      ax("2", "StaticText", "Payment successful", 12, [], "1"),
      ax("3", "heading", "Thank you", 13, [], "1"),
      ax("4", "button", "Close", 14, [], "1"),
      ax("5", "StaticText", "Review your order", 15, [], "1"),
    ];
    const root = treeOf({
      nodes,
      keyOf: (each) => `k:${each.nodeId}`,
      passwords: new Set(),
      secrets: new Set(),
      frames: new Map(),
      unseen: new Set([12, 13, 14]),
    });
    const text = writeObservation({ ...page([]), root }, new RefBook(), { minor: EYES });
    expect(text).not.toContain("Payment successful");
    expect(text).not.toContain("Thank you");
    expect(text).toContain('button "Close"');
    expect(text).toContain('text "Review your order"');
  });
});
