/**
 * Dev, in the sample-data build only: the tab on made-up data (./fixture), in any of its states, for a headless browser to shoot.
 *
 *   /mepedia?world=tab           58 pages, about 700 facts over ten months, a busy week, facts waiting for tonight, pages with new facts
 *   /mepedia?world=tab-scale     1,500 pages and 5,000 facts: the size it has to stay fast at
 *     &mode=day|week|month|year  the pill · &back=<n> n periods before this one · &pick=<bar> a bar picked · &play=<bar> a frame of playback
 *     &list=facts|pages|sources  the list · &group=people|places|plans|work|guides  the Pages list's kind
 *     &job=reading|planning|writing|done   the update job, held at a phase (Stop ends it) · &expand=<pageId>  a page's "N new facts", open (its "Update page" runs the job)
 *     &q=<words>                 a question in the search field · &limit=<rows> that many rows before the foot · &waiting=open the waiting box open
 *     &y=<pt>                    the lists scrolled this far (a still of the folded strip) · &visit=<n> which page the featured chip shows
 */
import { MOCK } from "@/api/config";

import type { Mode } from "../growth/periods";
import type { MepediaSource, NotedSource, NotedState } from "../noted/source";
import { NO_PARTS, type PagesSource, type PagesState } from "../pages/source";
import type { Group } from "../palette";
import { DEMO_JOBS, demoFixture, type Fixture, scaleFixture } from "./fixture";
import type { TabDev } from "./TabView";
import type { List } from "./use-tab";

let demo: Fixture | undefined;
let scale: Fixture | undefined;

const num = (v: string | undefined): number | undefined => (v === undefined || v === "" ? undefined : Number(v));

/** The tab's world for these params, or none (a world that is not the tab's, or a build that is not the sample-data one). */
export function devWorld(
  params: Readonly<Record<string, string | undefined>>,
): { fx: Fixture; dev: TabDev; job: keyof typeof DEMO_JOBS | undefined } | undefined {
  if (!MOCK || (params.world !== "tab" && params.world !== "tab-scale")) return undefined;
  const fx = fixtureOf(params.world);
  const init = {
    mode: params.mode as Mode | undefined,
    list: params.list as List | undefined,
    pick: num(params.pick),
    play: num(params.play),
    back: num(params.back),
  };
  const limit = num(params.limit);
  return {
    fx,
    job: params.job !== undefined && params.job in DEMO_JOBS ? (params.job as keyof typeof DEMO_JOBS) : undefined,
    dev: {
      init,
      group: (params.group as Group | undefined) ?? null,
      expand: params.expand,
      scrollY: num(params.y),
      visit: num(params.visit) ?? 3,
      ...(params.q === undefined ? {} : { query: params.q }),
      ...(limit === undefined ? {} : { limit }),
      ...(params.waiting === "open" ? { waitingOpen: true } : {}),
    },
  };
}

const fixtureOf = (world: "tab" | "tab-scale"): Fixture => (world === "tab-scale" ? (scale ??= scaleFixture()) : (demo ??= demoFixture()));

/**
 * Mepedia on the tab's sample world: the same pages the tab draws, as the source the page, the graph and the rest read, so a page opened from a
 * row or from the featured chip is there. Read only, and nothing in it is anyone's pod.
 */
export function standInTab(world: "tab" | "tab-scale"): MepediaSource {
  const fx = fixtureOf(world);
  const pagesState: PagesState = { pages: fx.pages, loading: false };
  const pages: PagesSource = { subscribe: () => () => undefined, getState: () => pagesState, has: NO_PARTS, noun: "fact", samples: false };
  const notedState: NotedState = { status: "ready", lines: [], more: false, total: 0 };
  const noted: NotedSource = { subscribe: () => () => undefined, getState: () => notedState, loadMore: () => undefined, refresh: () => Promise.resolve() };
  return { noted, hasPages: false, pages };
}
