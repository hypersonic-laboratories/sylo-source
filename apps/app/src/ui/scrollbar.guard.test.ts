import { describe, expect, it } from "vitest";

import { filePathOf } from "../../test-support/file-path";
import { FRAME } from "../nav/frame-geometry";
import { node, readFileSync } from "./headlessChrome";

const { readdirSync } = node.getBuiltinModule("node:fs") as {
  readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};

/**
 * One scrollbar for every scroll surface on the web and the desktop shell, set once in public/index.html: thin and natural.
 * No screen styles its own: a screen that did drew a second kind of scrollbar beside it.
 */
const html = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");

function sources(dir: URL, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const next = new URL(e.name + (e.isDirectory() ? "/" : ""), dir);
    if (e.isDirectory()) sources(next, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(filePathOf(next));
  }
  return out;
}

describe("the scrollbar", () => {
  it("is thin and thumb-only, one rule for every scroller, in the document", () => {
    const width = html.match(/::-webkit-scrollbar \{ width: (\d+)px; height: (\d+)px;/);
    expect(width, "the ::-webkit-scrollbar size").not.toBeNull();
    expect(Number(width?.[1])).toBeLessThanOrEqual(10);
    expect(width?.[2]).toBe(width?.[1]);
    // the frame's arithmetic leaves the bar's room out of a tab's page (nav/frame.ts PAGE_SCROLL_ROOM): the two say one width
    expect(Number(width?.[1])).toBe(FRAME.scrollbar);
    expect(html).toMatch(/\[data-sylo-page\] \{ scrollbar-gutter: stable both-edges; \}/);
    expect(html).toMatch(/::-webkit-scrollbar-track, ::-webkit-scrollbar-corner \{ background: transparent; \}/);
    expect(html).toMatch(/::-webkit-scrollbar-thumb \{[^}]*border-radius: 99px/);
    expect(html).toMatch(/::-webkit-scrollbar-thumb:hover/);
    expect(html).toMatch(/@supports not selector\(::-webkit-scrollbar\) \{ \* \{ scrollbar-width: thin;/);
  });

  it("is styled by no screen: only the rail may hide its own", () => {
    const own = sources(new URL("../", import.meta.url)).filter((file) => {
      const src = readFileSync(file, "utf8");
      return /scrollbarWidth|scrollbarColor|scrollbar-color|::-webkit-scrollbar|scrollbar-width: (?!none)/.test(src) && !file.endsWith("/sylonav/Rail.web.tsx");
    });
    expect(own).toEqual([]);
  });
});
