import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import { askArrived, keepsAsks } from "./asks";

type Item = { id: string; asks: number };
type State = { items: Item[]; asks: number; draft: string; add: (item: Item) => void };

/** A store as the chat's is made: its own writes and outside ones, the count kept beside the items. */
function store() {
  let counted = 0;
  const count = (item: Item) => {
    counted += 1;
    return item.asks;
  };
  const made = createStore<State>()(
    keepsAsks(count, (set) => ({
      items: [],
      asks: 0,
      draft: "",
      add: (item) => set((s) => ({ items: [...s.items, item] })),
    })),
  );
  return { made, counted: () => counted };
}

describe("the open asks, kept beside the items", () => {
  it("are counted whenever the items change, by the store's own writes and by outside ones", () => {
    const { made } = store();
    made.getState().add({ id: "a", asks: 1 });
    expect(made.getState().asks).toBe(1);
    made.setState({ items: [...made.getState().items, { id: "b", asks: 2 }] });
    expect(made.getState().asks).toBe(3);
    made.setState((s) => ({ items: s.items.filter((it) => it.id !== "a") }));
    expect(made.getState().asks).toBe(2);
    made.setState({ items: [] });
    expect(made.getState().asks).toBe(0);
  });

  it("are left alone by a write that keeps the items, and count each row once while it is the same object", () => {
    const { made, counted } = store();
    const a = { id: "a", asks: 1 };
    made.setState({ items: [a] });
    const once = counted();
    made.setState({ draft: "Hello" });
    expect(counted()).toBe(once);
    made.setState((s) => ({ items: [...s.items, { id: "b", asks: 0 }] }));
    // only the new row was counted: the first is the same object
    expect(counted()).toBe(once + 1);
    expect(made.getState().asks).toBe(1);
  });
});

describe("a card that waits on the person arriving", () => {
  it("is the count of open asks going up, not the chat opening on cards or a card being answered", () => {
    expect(askArrived(0, 1)).toBe(true);
    expect(askArrived(2, 3)).toBe(true);
    expect(askArrived(undefined, 2)).toBe(false);
    expect(askArrived(1, 1)).toBe(false);
    expect(askArrived(2, 1)).toBe(false);
  });
});
