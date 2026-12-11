/**
 * The rows on screen, held apart from the chat screen's state: a scroll changes them with each row it brings in, and a reader draws again only when
 * what it makes of them changes. Held in the screen's state, they drew the whole chat screen (its list's frame and its dock) four times a second while
 * the thread scrolled at rest.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { readFileSync } from "../../ui/headlessChrome";
import { useVisibleRead, type VisibleRows, visibleRows } from "./visible-rows";

const BEAT = 250;
let root: HookRoot;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

/** A reader of whether row `id` is on screen, counting its draws. */
function reader(rows: VisibleRows, id: string) {
  const seen: boolean[] = [];
  const Probe = () => {
    seen.push(useVisibleRead(rows, (ids) => ids !== null && ids.includes(id)));
    return null;
  };
  root.render(createElement(Probe));
  return seen;
}

describe("the rows on screen", () => {
  // breaks when every change of the rows on screen draws the reader again, though what it reads of them is the same
  it("draw a reader again only when what it reads of them changes", () => {
    const rows = visibleRows(BEAT);
    const seen = reader(rows, "t1");
    expect(seen).toEqual([false]);
    rows.see(["a", "t1"]);
    root.flush();
    expect(seen).toEqual([false, true]);
    // a scroll brings rows in and takes others out, the reply still on screen: nothing to draw
    for (const ids of [
      ["t1", "b"],
      ["t1", "b", "c"],
      ["b", "t1", "c", "d"],
    ]) {
      vi.advanceTimersByTime(BEAT);
      rows.see(ids);
      root.flush();
    }
    vi.advanceTimersByTime(BEAT);
    root.flush();
    expect(seen).toEqual([false, true]);
    rows.see(["c", "d"]);
    vi.advanceTimersByTime(BEAT);
    root.flush();
    expect(seen).toEqual([false, true, false]);
  });

  it("hand a reader the last of a burst of changes a beat later", () => {
    const rows = visibleRows(BEAT);
    const seen = reader(rows, "t1");
    rows.see(["a"]);
    rows.see(["b"]);
    rows.see(["t1"]);
    root.flush();
    expect(seen.at(-1)).toBe(false);
    vi.advanceTimersByTime(BEAT);
    root.flush();
    expect(seen.at(-1)).toBe(true);
    expect(rows.ids()).toEqual(["t1"]);
  });

  it("give a reader the same object while it is the same by its own measure", () => {
    const rows = visibleRows(0);
    const got: { id: string }[] = [];
    const Probe = () => {
      got.push(
        useVisibleRead(
          rows,
          (ids) => ({ id: ids?.[0] ?? "" }),
          (a, b) => a.id === b.id,
        ),
      );
      return null;
    };
    root.render(createElement(Probe));
    root.render(createElement(Probe));
    expect(got).toHaveLength(2);
    expect(got[1]).toBe(got[0]);
  });

  // breaks when the chat screen holds the rows on screen in its own state again
  it("are what the chat screen hands its list, and none of its state", () => {
    const src = readFileSync(new URL("../../app/(app)/chat/index.tsx", import.meta.url), "utf8");
    expect(src).toContain("const [visible] = useState(() => visibleRows(VISIBLE_BEAT_MS));");
    expect(src).toContain("onVisibleIdsChange={visible.see}");
    expect(src).not.toMatch(/useState<string\[\] \| null>\(null\)/);
  });
});
