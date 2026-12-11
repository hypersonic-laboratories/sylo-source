// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
// The Mepedia tab's glue, pinned from the source (the pieces are unit-tested beside the code in features/mepedia/tab): the graph's frame loop
// runs only while the tab is the one in front and the graph is on screen, every small control on the tab is a real 44 pt to press (the web
// ignores a slop), the bars can be stepped without touch, and a build with a backend draws no waiting state.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
/** A file's code without its comments. */
const code = (path: string): string =>
  readFileSync(join(APP, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const TAB = "features/mepedia/tab";

/** Each JSX element in `source` whose props include `needle`: from its opening `<` to the end of its opening tag. */
function elementsWith(source: string, needle: string): string[] {
  const found: string[] = [];
  let at = source.indexOf(needle);
  while (at >= 0) {
    const open = source.lastIndexOf("<", at);
    let close = source.indexOf(">", at + needle.length);
    while (close > 0 && source[close - 1] === "=") {
      close = source.indexOf(">", close + 1);
    }
    found.push(source.slice(open, close + 1));
    at = source.indexOf(needle, at + needle.length);
  }
  return found;
}

describe("the graph runs only while it can be seen", () => {
  const parts = code(`${TAB}/Parts.tsx`);
  const view = code(`${TAB}/TabView.tsx`);

  it("GraphCard asks whether its screen is in front, and never passes a literal true", () => {
    expect(parts).toMatch(/useScreenFocused\(\)/);
    const graph = elementsWith(parts, "<GrowGraph")[0] ?? "";
    expect(graph).toMatch(/focused=\{(?!true\b)[^}]+\}/);
    expect(graph).not.toMatch(/\bfocused\s*(?:\/>|$|\s[a-z])/m);
  });
  it("the phone's fold pauses it while the strip stands in for the picture", () => {
    const graph = elementsWith(parts, "<GrowGraph")[0] ?? "";
    expect(graph).toMatch(/paused=\{/);
    expect(elementsWith(view, "<GraphCard").some((el) => /folded=\{folded\}/.test(el))).toBe(true);
  });
});

describe("every small control on the tab is a real 44 pt to press", () => {
  const parts = code(`${TAB}/Parts.tsx`);
  const rows = code(`${TAB}/RowViews.tsx`);
  const reaches = (el: string) => /containerStyle=\{[^}]*(?:TARGET_BOX|TARGET)/.test(el);

  it.each([
    ["the fold strip's previous chevron", parts, "accessibilityLabel={t`Previous period`}"],
    ["the fold strip's next chevron", parts, "accessibilityLabel={t`Next period`}"],
    ["Open graph", parts, "accessibilityLabel={t`Open the graph`}"],
    ["Stop", parts, "accessibilityLabel={t`Stop the update`}"],
    ["Show all", parts, "accessibilityLabel={t`Show the whole period`}"],
  ])("%s", (_name, source, needle) => {
    const els = elementsWith(source, needle);
    expect(els).toHaveLength(1);
    expect(reaches(els[0] as string)).toBe(true);
  });
  it("the N new facts badge", () => {
    const els = elementsWith(rows, ", waiting to be written onto the page`}");
    expect(els).toHaveLength(1);
    expect(reaches(els[0] as string)).toBe(true);
  });
});

describe("the bars can be stepped without touch", () => {
  const bars = code(`${TAB}/PeriodBars.tsx`);
  it("a screen reader's increment and decrement step the pick, and the arrow keys do on the web", () => {
    expect(bars).toMatch(/accessibilityActions=\{\[\{ name: "increment" \}, \{ name: "decrement" \}\]\}/);
    expect(bars).toMatch(/onAccessibilityAction=/);
    expect(bars).toMatch(/ArrowRight/);
    expect(bars).toMatch(/ArrowLeft/);
    expect(bars).toMatch(/tabIndex: 0/);
  });
});

describe("a build with a backend draws no waiting state", () => {
  const data = code(`${TAB}/use-data.ts`);
  it("reads no job and no unwritten page from any source", () => {
    expect(data).toMatch(/unwritten: NONE,/);
    expect(data).toMatch(/job: null,/);
    expect(data).not.toMatch(/updatePage/);
  });
  it("the in-app guide does not promise waiting facts to a real account", () => {
    const about = readFileSync(join(APP, "../../../packages/cli/src/about.ts"), "utf8");
    const mepedia = about.slice(about.indexOf("mepedia: {"));
    expect(mepedia.slice(0, mepedia.indexOf("\n  },"))).not.toMatch(/waiting/i);
  });
});

describe("the update job and a page's badge", () => {
  const parts = code(`${TAB}/Parts.tsx`);
  it("the live region names the step, never the detail line that changes on every tick", () => {
    const live = elementsWith(parts, 'accessibilityLiveRegion="polite"').find((el) => /PHASE_WORD/.test(el)) ?? "";
    expect(live).toMatch(/accessibilityLabel=\{t`\$\{\{ title: jobTitle\(job\.phase\) \}\}\. \$\{\{ phase: PHASE_WORD\[job\.phase\] \}\}`\}/);
    expect(live).not.toMatch(/detail/);
  });
  it("Updating… ends with the job (the rows are told whether one runs)", () => {
    const rows = code(`${TAB}/RowViews.tsx`);
    expect(rows).toMatch(/updatingOver\(/);
    expect(code(`${TAB}/TabView.tsx`)).toMatch(/running,/);
  });
});

describe("the tab holds still when nothing it draws changed", () => {
  const tab = code(`${TAB}/MepediaTab.tsx`);
  it("hands TabView the same functions every render, and reads only the unread words from the notes", () => {
    expect(tab).toMatch(/const onOpenPage = useCallback\(/);
    expect(tab).toMatch(/const onOpenGraph = useCallback\(/);
    expect(tab).not.toMatch(/useNotedState\(/);
    expect(tab).not.toMatch(/onOpenPage=\{\(/);
    expect(tab).not.toMatch(/onOpenGraph=\{\(/);
  });
});

describe("the dev routes and the article's way back say what the tab reads", () => {
  const routes = readFileSync(join(APP, "features/mepedia/devRoutes.ts"), "utf8");
  it("the lab lists no parameter of the old globe, and lists the tab's worlds", () => {
    const hrefs = [...routes.matchAll(/href: "(\/mepedia\?[^"]*)"/g)].map((m) => m[1] ?? "");
    const params = hrefs.flatMap(
      (href) =>
        href
          .split("?")[1]
          ?.split("&")
          .map((p) => p.split("=")[0] ?? "") ?? [],
    );
    for (const stale of ["reveal", "select", "autoplay", "kind", "turn", "spin", "zoom", "full", "bench", "rm", "page", "open", "arrive"]) {
      expect(params).not.toContain(stale);
    }
    expect(routes).toContain("/mepedia?world=tab");
    expect(routes).toContain("/mepedia?world=tab-scale");
  });
  it("the README names the tab's parameters, not the globe's", () => {
    const readme = readFileSync(join(APP, "README.md"), "utf8");
    expect(readme).not.toContain("/mepedia?select=<id>|kind=<group>");
    expect(readme).toContain("/mepedia?world=tab|tab-scale");
  });
  it("closing an article returns to the tab, not to a page parameter nothing reads", () => {
    expect(code("features/mepedia/ArticleScreen.tsx")).not.toMatch(/\/mepedia\?page=/);
  });
});

describe("the full-screen graph is the tab's own graph with the screen to itself", () => {
  const full = code("features/mepedia/graph/FullGraph.tsx");
  const grow = code("features/mepedia/graph/GrowScreen.tsx");
  it("the graph button opens it, from the route that has always been the graph's", () => {
    expect(grow).toMatch(/pageId === undefined \? <FullGraph /);
    expect(code(`${TAB}/MepediaTab.tsx`)).toMatch(/router\.push\(growHref\(/);
  });
  it("draws the tab's graph component, a filter of chips, a card with Open page, and the count the tab gives", () => {
    expect(full).toContain("<GpuGraph");
    expect(full).toContain("<KindChips");
    expect(full).toContain("label={t`Open page`}");
    expect(full).toContain("fullGraphPages(pages, group");
    expect(full).toMatch(/plural\(pages\.length, \{ one: "# page", other: "# pages" \}\)/);
    expect(full).toMatch(/selected=\{picked\}/);
  });
  it("is the sample world's pages in the sample world, so its count is the tab's", () => {
    const noted = code("features/mepedia/noted/use-noted.ts");
    expect(noted).toMatch(/standInTab\(world\)/);
    expect(code(`${TAB}/dev.ts`)).toMatch(/export function standInTab/);
  });
});

describe("the sample world's update runs, and Stop ends it", () => {
  const sample = code(`${TAB}/use-sample.ts`);
  it("gives the tab a way to start an update and a Stop on the running card", () => {
    expect(sample).toMatch(/updatePage/);
    expect(sample).toMatch(/\{ \.\.\.frame\.job, stop \}/);
    expect(sample).toMatch(/\{ \.\.\.DEMO_JOBS\[held\], stop \}/);
  });
  it("reads the clock from state, never Date.now() in render (the React compiler would freeze the card at its first frame)", () => {
    const body = sample.slice(sample.indexOf("export function useDevTab"));
    const render = body.replace(/useCallback\([\s\S]*?\n {4}\[run, facts\],\n {2}\)/, "");
    expect(render).toMatch(/sampleJobAt\(clock - run\.at/);
    expect(render.replace(/setClock\(Date\.now\(\)\)/g, "")).not.toMatch(/sampleJobAt\(Date\.now/);
    expect(render).toMatch(/setInterval\(\(\) => setClock\(Date\.now\(\)\)/);
  });
  it("is used by the tab only for the sample world, behind the same optional fields", () => {
    expect(code(`${TAB}/MepediaTab.tsx`)).toMatch(/useDevTab\(params\)/);
    expect(code(`${TAB}/use-data.ts`)).not.toMatch(/stop/);
  });
});

describe("the GPU graph never leaves the stage blank", () => {
  const stage = code("features/mepedia/graph/gpu/stage.ts");
  it("asks the video card for what the layout and the drawing need before cosmos takes the canvas, and fails to the pages graph when it cannot", () => {
    expect(stage).toMatch(/const probe = probeGpu\(\);\s*if \("why" in probe\) throw new Error\(probe\.why\);/);
    expect(stage).toContain("EXT_color_buffer_float");
    expect(stage).toContain("gl.drawArrays(gl.POINTS, 0, 1)");
  });
  it("holds the picture back (reduced motion) in one place, and always with a timer that brings it in", () => {
    expect(stage.match(/style\.opacity = "0"/g)?.length).toBe(1);
    expect(stage).toMatch(/setTimeout\(\(\) => this\.reveal\(\), plan\.afterMs\)/);
  });
});
