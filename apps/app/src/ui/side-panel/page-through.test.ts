import { describe, expect, it } from "vitest";

import { INTERACTIVE, type LayerNode, letPageThrough } from "./page-through";

type Fake = LayerNode & { position: string; holds: boolean; text: string };

function node(position: string, parent: Fake | null, over: Partial<Pick<Fake, "holds" | "text">> = {}): Fake {
  return {
    position,
    holds: over.holds ?? false,
    text: over.text ?? "",
    parentElement: parent,
    get textContent() {
      return this.text;
    },
    style: { pointerEvents: "auto" },
    querySelector(selector: string) {
      return selector === INTERACTIVE && this.holds ? {} : null;
    },
  } as Fake;
}

const position = (n: LayerNode) => (n as Fake).position;

describe("letPageThrough", () => {
  it("lets the page through every empty layer round the anchor, not only the nearest (the nav bar stayed dead under the task panel)", () => {
    const body = node("static", null);
    // what the router draws for a route: two layers inside one another, both empty once the panel is drawn on the body
    const outer = node("absolute", body);
    const inner = node("absolute", outer);
    const wrapper = node("relative", inner);
    const anchor = node("static", wrapper);
    const undo = letPageThrough(anchor, body, position);
    expect(inner.style.pointerEvents).toBe("none");
    expect(outer.style.pointerEvents).toBe("none");
    expect(wrapper.style.pointerEvents).toBe("auto");
    undo?.();
    expect(inner.style.pointerEvents).toBe("auto");
    expect(outer.style.pointerEvents).toBe("auto");
  });

  it("stops at the first box that holds the page's own things, and leaves it and everything above it alone", () => {
    const body = node("static", null);
    const page = node("absolute", body, { holds: true });
    const layer = node("absolute", page);
    const anchor = node("static", layer);
    letPageThrough(anchor, body, position);
    expect(layer.style.pointerEvents).toBe("none");
    expect(page.style.pointerEvents).toBe("auto");
  });

  it("leaves a panel asked for inside the page alone: the first absolute box around it holds words", () => {
    const body = node("static", null);
    const row = node("absolute", body, { text: "A message" });
    const anchor = node("static", row);
    expect(letPageThrough(anchor, body, position)).toBeNull();
    expect(row.style.pointerEvents).toBe("auto");
  });

  it("finds nothing to release when no layer is absolutely placed", () => {
    const body = node("static", null);
    const anchor = node("static", node("relative", body));
    expect(letPageThrough(anchor, body, position)).toBeNull();
  });
});
