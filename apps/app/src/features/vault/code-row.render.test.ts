/**
 * The authenticator row's top line when the text size changes under it (owner-clipboard-2, D1: with Vault open on Android, the person made the text larger, Show split
 * into "Sho / w" and Remove went off the screen). A mounted view whose `flexBasis` changes keeps the basis Yoga computed first on Android (react/react-native#59741):
 * measured on an emulator at 1.0 -> 1.6, a row that gained `flexBasis: "100%"` stayed on the site's line, one that gained `width: "100%"` went under it. So the row
 * rendered at 1.0 and at 1.6 (by react-native-web, node for node) must give no view another flex basis, and must still stack: its actions take the full line.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));

import { CodeTop } from "./CodeTop.tsx";

const STACKS_FROM = 1.35;
const SIZE_DEFAULT = 1;
const SIZE_LARGE = 1.6;

/** What each element of the row's top line says about its flex basis and its width, in document order (react-native-web writes one class per style value). */
function classes(fontScale: number): { basis: string[][]; width: string[][] } {
  const stacked = fontScale >= STACKS_FROM;
  const html = renderToStaticMarkup(
    createElement(CodeTop, {
      stacked,
      disc: createElement("i", null, "E"),
      label: "Authenticator code for example.com",
      title: createElement("b", null, "example.com"),
      actions: createElement("u", null, "Show Remove"),
    }),
  );
  const each = [...html.matchAll(/<div\b[^>]*?class="([^"]*)"/gu)].map((match) => (match[1] ?? "").split(/\s+/u));
  return {
    basis: each.map((names) => names.filter((name) => /flexBasis/u.test(name))),
    width: each.map((names) => names.filter((name) => /^r-width-/u.test(name))),
  };
}

describe("the authenticator row's top line from 1.0 to 1.6", () => {
  const at1 = classes(SIZE_DEFAULT);
  const at16 = classes(SIZE_LARGE);

  it("gives no view another flex basis, which Android would not take (a basis that changes on a mounted view is ignored)", () => {
    expect(at16.basis).toEqual(at1.basis);
    expect(at1.basis.flat().length).toBeGreaterThan(0);
  });

  it("stacks all the same: the actions take the whole line by their width, and only at 1.6", () => {
    expect(at1.width.flat()).toEqual([]);
    expect(at16.width.flat().length).toBe(1);
  });
});
