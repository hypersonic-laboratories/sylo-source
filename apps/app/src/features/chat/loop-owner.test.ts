/**
 * Who holds the screen's working loop, and what it costs the rows: the real hook and provider in a headless React root (../../fx/test-hook-root).
 * The loop used to ride a context value, so each message's start and end drew every reply row on screen; now a row reads a boolean of its own.
 * These count the draws of 60 rows when the loop changes hands. The rows are the same elements at each look, as the list's are while only the
 * owner changes (the chat screen hands its children on untouched).
 */
import { createContext, createElement, type ReactElement, use, useLayoutEffect } from "react";
import { beforeEach, describe, expect, test } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { LoopOwnerContext, LoopOwnerProvider, useOwnsLoop } from "./loop-owner";

const draws = new Map<string, number>();
const seen = new Map<string, boolean>();
function Row({ id }: { id: string }) {
  draws.set(id, (draws.get(id) ?? 0) + 1);
  seen.set(id, useOwnsLoop(id));
  return null;
}
const ids = Array.from({ length: 60 }, (_, i) => `turn-${i}`);
const rowsOf = (list: readonly string[]) => list.map((id) => createElement(Row, { key: id, id }));
const screen = (owner: string | null, rows: ReactElement[]) => createElement(LoopOwnerProvider, { owner, children: rows });
const holders = () => [...seen].filter(([, owns]) => owns).map(([id]) => id);
const drawnSince = () =>
  [...draws]
    .filter(([, n]) => n > 0)
    .map(([id]) => id)
    .sort();
const forget = () => draws.clear();

let root: HookRoot;
let rows: ReactElement[];
beforeEach(() => {
  draws.clear();
  seen.clear();
  root = hookRoot();
  rows = rowsOf(ids);
});

describe("the row that holds the loop", () => {
  test("is the one named, and none holds it when none is", () => {
    root.render(screen(null, rows));
    expect(holders()).toEqual([]);
    root.render(screen("turn-7", rows));
    expect(holders()).toEqual(["turn-7"]);
    root.render(screen(null, rows));
    expect(holders()).toEqual([]);
  });

  test("is right for a row that mounts under an owner, and for the owner that arrives with its row", () => {
    root.render(screen("turn-3", rows));
    expect(holders()).toEqual(["turn-3"]);
    const more = [...rows, ...rowsOf(["turn-late"])];
    root.render(screen("turn-3", more));
    expect(seen.get("turn-late")).toBe(false);
    root.render(screen("turn-late", more));
    expect(holders()).toEqual(["turn-late"]);
  });

  test("a turn that mounts as the owner draws the loop on its first render", () => {
    // a reply starting: the new turn arrives in the commit that makes it the owner (a row that drew first without the loop would flash it off)
    const firstDraws: boolean[] = [];
    function Fresh({ id }: { id: string }) {
      const owns = useOwnsLoop(id);
      firstDraws.push(owns);
      seen.set(id, owns);
      return null;
    }
    root.render(screen("turn-3", rows));
    root.render(screen("turn-new", [...rows, createElement(Fresh, { key: "turn-new", id: "turn-new" })]));
    expect(firstDraws[0]).toBe(true);
    expect(firstDraws).toEqual([true]);
    expect(holders()).toEqual(["turn-new"]);
  });

  test("the rows already there are told before the paint (a layout effect, not a passive one)", () => {
    // children's layout effects run first, then their parents', then every passive effect: a probe in a parent of the provider sees whether the
    // rows were told by the end of the layout phase
    let told = false;
    let heard = false;
    function Ear() {
      const store = use(LoopOwnerContext);
      useLayoutEffect(() => store.subscribe(() => void (heard = true)), [store]);
      return null;
    }
    function Frame({ owner }: { owner: string | null }) {
      useLayoutEffect(() => {
        told = heard;
      });
      return createElement(LoopOwnerProvider, { owner, children: [...rows, createElement(Ear, { key: "ear" })] });
    }
    root.render(createElement(Frame, { owner: null }));
    heard = false;
    root.render(createElement(Frame, { owner: "turn-5" }));
    expect(told).toBe(true);
  });

  test("a row outside any provider is not the holder", () => {
    root.render(createElement(Row, { id: "turn-0" }));
    expect(seen.get("turn-0")).toBe(false);
  });
});

describe("what the loop changing hands draws", () => {
  test("a message starting draws the row that takes the loop, and none of the other 59", () => {
    root.render(screen(null, rows));
    forget();
    root.render(screen("turn-59", rows));
    expect(drawnSince()).toEqual(["turn-59"]);
    expect(seen.get("turn-59")).toBe(true);
  });

  test("the loop moving on draws the one that lets it go and the one that takes it", () => {
    root.render(screen("turn-10", rows));
    forget();
    root.render(screen("turn-11", rows));
    expect(drawnSince()).toEqual(["turn-10", "turn-11"]);
    forget();
    root.render(screen(null, rows));
    expect(drawnSince()).toEqual(["turn-11"]);
  });

  test("the same owner again draws nobody", () => {
    root.render(screen("turn-10", rows));
    forget();
    root.render(screen("turn-10", rows));
    expect(drawnSince()).toEqual([]);
  });
});

describe("what a context value would have drawn (the way it was)", () => {
  // the old shape: the owner in a context value, read with `use`. The same screen, the same untouched rows: this is the count the store removes.
  const OwnerValue = createContext<string | null>(null);
  function ValueRow({ id }: { id: string }) {
    draws.set(id, (draws.get(id) ?? 0) + 1);
    seen.set(id, use(OwnerValue) === id);
    return null;
  }
  const valueRows = ids.map((id) => createElement(ValueRow, { key: id, id }));

  test("a message starting drew every row on screen, 60 of 60, where the store draws 1", () => {
    root.render(createElement(OwnerValue, { value: null }, ...valueRows));
    forget();
    root.render(createElement(OwnerValue, { value: "turn-59" }, ...valueRows));
    expect(drawnSince()).toHaveLength(60);
  });
});
