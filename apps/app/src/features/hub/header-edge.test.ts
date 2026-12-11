// The Hub's top row stays put while the page scrolls under it, and the page dissolves into it through the app's one header fade (the same stops the chat and the
// tabs draw, checked by ui/edgeFade.guard). Every screen of the Hub gives the frame its row; none draws it inside the scrolling page, where it would leave with it.
import { describe, expect, it } from "vitest";

import { expectHeaderFade } from "../../ui/edgeFade.guard";
import { fadeHeight } from "../../ui/edgeFadeCurve";
import { HEADER_TOP, headerRest, hubFadeHeight, ROUND } from "./header-edge";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const source = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

const SAFE_TOPS = [62, 47, 24, 0];

describe("the Hub's pinned header fade", () => {
  it("is the app's header fade, for a phone with a status bar and a window with none, and for a taller row", () => {
    for (const safe of SAFE_TOPS) {
      for (const web of [false, true]) {
        for (const wide of [false, true]) {
          const height = hubFadeHeight(safe, headerRest(wide), web);
          expect(height).toBeGreaterThanOrEqual(fadeHeight(safe, safe + headerRest(wide)));
          expectHeaderFade(safe, height, `hub ${web ? "web" : "native"} ${wide ? "wide" : "phone"}`);
        }
      }
      // a larger text size measures a taller row: the fade follows it down
      const tall = hubFadeHeight(safe, 120, false);
      expect(tall).toBeGreaterThanOrEqual(fadeHeight(safe, safe + 120));
      expectHeaderFade(safe, tall, "hub tall row");
    }
  });

  it("reaches no less far on the web than on a phone, where there is no status bar to clear", () => {
    expect(hubFadeHeight(0, headerRest(true), true)).toBeGreaterThan(20);
  });

  it("stands the row where the controls are drawn: the room above them and their own height", () => {
    expect(headerRest(false)).toBe(HEADER_TOP.phone + ROUND);
    expect(headerRest(true)).toBe(HEADER_TOP.wide + ROUND);
  });
});

describe("a Hub screen's header", () => {
  it("is handed to the frame, which pins it, and is not drawn inside the scrolling page", () => {
    for (const file of ["./HubHome.tsx", "./HubPage.tsx", "./HubShelf.tsx"]) {
      const text = source(file);
      const frame = text.slice(text.indexOf("<HubFrame"));
      const open = frame.slice(0, frame.indexOf("\n    >") === -1 ? frame.indexOf(">") : frame.indexOf("\n    >"));
      expect(open, file).toContain("header=");
      // no <Header> or search row as a child of the scroll's content
      const body = frame.slice(open.length, frame.indexOf("</HubFrame>"));
      expect(body, file).not.toMatch(/<Header\b|<WideTop\b|<SearchBar\b/);
    }
  });

  it("is drawn flat: no blur behind a control or a field in the pinned row, since the page now scrolls under it", () => {
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const parts = code(source("./parts.tsx"));
    const home = code(source("./HubHome.tsx"));
    const slice = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));
    const pieces = [
      ["RoundButton", slice(parts, "export function RoundButton(", "export function Header(")],
      ["Header", slice(parts, "export function Header(", "export function Audit(")],
      ["SearchBar", slice(parts, "export function SearchBar(", "export function ShelfHead(")],
      ["WideTop", slice(home, "function WideTop(", "const styles")],
    ] as const;
    for (const [name, text] of pieces) {
      expect(text.length, name).toBeGreaterThan(40);
      expect(text, name).not.toMatch(/backdropFilter|blur|BlurView|<Glass\b|navMaterial\.frost/i);
    }
    // the round controls are the opaque tonal surface (as the chat header's flat circles)
    expect(pieces[0][1]).toContain("navMaterial.tonal");
  });

  it("is drawn over the page with the shared edge fade and the scroll edge's progress", () => {
    const frame = source("./frame.tsx");
    expect(frame).toContain('from "@/ui/EdgeFade"');
    expect(frame).toContain("useScrollEdge");
    expect(frame).toMatch(/<EdgeFade[^>]*progress=\{edge\.progress\}/);
    // no blur in the fade, no band: the page's own colour only (EdgeFade's own guards say the rest)
    expect(frame).not.toMatch(/backdropFilter|BlurView/);
  });
});
