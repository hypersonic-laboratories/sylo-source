import { describe, expect, it } from "vitest";
import { holdInert } from "./inert";

function page() {
  const attrs = new Set<string>();
  return { attrs, setAttribute: (name: string) => void attrs.add(name), removeAttribute: (name: string) => void attrs.delete(name) };
}

describe("holdInert", () => {
  it("makes the page inert while held, and reachable again once let go", () => {
    const main = page();
    const release = holdInert(main);
    expect(main.attrs.has("inert")).toBe(true);
    release();
    expect(main.attrs.has("inert")).toBe(false);
  });

  it("keeps the page inert while another layer still holds it, whichever lets go first", () => {
    const main = page();
    const chats = holdInert(main);
    const sylo = holdInert(main);
    sylo();
    expect(main.attrs.has("inert")).toBe(true);
    chats();
    expect(main.attrs.has("inert")).toBe(false);

    const sylo2 = holdInert(main);
    const chats2 = holdInert(main);
    sylo2();
    expect(main.attrs.has("inert")).toBe(true);
    chats2();
    expect(main.attrs.has("inert")).toBe(false);
  });

  it("counts a release once: letting go twice never frees the page under another layer", () => {
    const main = page();
    const chats = holdInert(main);
    const sylo = holdInert(main);
    sylo();
    sylo();
    expect(main.attrs.has("inert")).toBe(true);
    chats();
    expect(main.attrs.has("inert")).toBe(false);
  });
});
