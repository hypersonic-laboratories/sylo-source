/**
 * Which source Mepedia runs on, and the hooks its screens read it with. This is the one place that knows there are two:
 *
 *   a build with a backend   ./live-link: the notes your Sylo keeps, over the session's chat
 *   the sample-data build    the sample store's lines and its encyclopedia (./sample, ../pages/sample), or one of the dev states
 *
 *   const source = useMepediaSource();
 *   const state = useNotedState(source.noted);
 *   source.hasPages          // the encyclopedia of sample pages over the lines: the sample-data build alone
 *   source.pages             // the pages drawn over the lines and which parts they have (../pages/source): the sample pages, or a dev world's
 *   source.noted.does        // what can be done to a line: a build with a backend's source has it, the sample pages' doesn't
 *   source.brings            // bringing lines in (Import): your Sylo's notes, or the sample pages through ./sample-import
 *   source.keeping           // What Sylo keeps: the person's setting as their Sylo keeps it, or the sample chat's choices (../keeping)
 *
 * Dev, in the sample-data build only (/mepedia?noted=…): `sample` is the sample store's lines, read only, and every other name is a
 * pretend session on the signed-in build's own source (./dev-notes `NOTES_DEV_STATES`). Each is the globe of its notes in front and the
 * list one press away (/notes, a sheet over the globe), and stays until another is asked for (so a route under the tab can be tried on it);
 * `off` puts the samples back.
 * What Sylo keeps has its own (/mepedia/memory?keeping=…, ../keeping/dev-keeping `KEEPING_DEV_STATES`), stood up the same way.
 * And the pages have theirs (/mepedia?world=…, ../pages/dev-worlds `PAGES_DEV_WORLDS`): made-up notes that say who they are about,
 * with the pages worked out from them (../pages/derived), the parts of a page they can't fill left out. `off` puts the samples back.
 * `live-<world>` (`LIVE_DEV_WORLDS`) stands the same notes up on a pretend session instead (./dev-notes `standInGlobe`), with the pages
 * a build with a backend works out over its list (../pages/noted): the live look, where every note can be corrected, filed, forgotten
 * and put back. `live-written|refuses|changed|removed` (./dev-notes `WRITTEN_DEV_WORLDS`) add the pages your Sylo writes: an article
 * read, edited, refused, changed meanwhile and removed through the real code (./dev-notes `standInWritten`).
 */
import { useSyncExternalStore } from "react";

import { MOCK } from "@/api/config";
import { useThings } from "@/features/things/store";
import { clockNow } from "@/features/things/time";

import { assistantOfWord } from "../assistants";
import { SampleDreams } from "../dreams/sample";
import { ImportFetch } from "../ImportFetch";
import type { ImportExtras } from "../ImportScreen";
import type { KeepingDevState } from "../keeping/dev-keeping";
import { SampleKeeping } from "../keeping/sample";
import { leftOutBy, useMemoryPrefs } from "../memory";
import type { PagesDevWorld } from "../pages/dev-worlds";
import { NotedPages } from "../pages/noted";
import { SamplePages } from "../pages/sample";
import { SampleRebuild } from "../rebuild/sample";
import { useMepedia } from "../store";
import type { NotesDevState } from "./dev-notes";
import { liveMepedia } from "./live-link";
import { SampleNoted } from "./sample";
import { SAMPLE_ANSWER, SampleBrings } from "./sample-import";
import { type MepediaSource, NOTED_SOURCES, type NotedSource, type NotedState } from "./source";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const notes = __DEV__ && MOCK ? (require("./dev-notes") as typeof import("./dev-notes")) : undefined;
const keepings = __DEV__ && MOCK ? (require("../keeping/dev-keeping") as typeof import("../keeping/dev-keeping")) : undefined;
const worlds = __DEV__ && MOCK ? (require("../pages/dev-worlds") as typeof import("../pages/dev-worlds")) : undefined;
const tab = __DEV__ && MOCK ? (require("../tab/dev") as typeof import("../tab/dev")) : undefined;

const samplePages = { subscribe: (listener: () => void) => useMepedia.subscribe(listener), getPages: () => useMepedia.getState().pages };

/** The sample pages themselves, with every part a page has, what can be done to them, and the sample things their open loops are. */
const sampleEncyclopedia = new SamplePages(
  {
    subscribe: (listener) => useMepedia.subscribe(listener),
    get: () => useMepedia.getState(),
    forget: (pageId, factId) => useMepedia.getState().forget(pageId, factId),
    forgetPage: (pageId) => useMepedia.getState().forgetPage(pageId),
    undo: () => useMepedia.getState().undo(),
    dismissUndo: () => useMepedia.getState().dismissUndo(),
    load: (set) => {
      if (set === "default" || set === "empty" || set === "imported") useMepedia.getState().load(set);
    },
  },
  { subscribe: (listener) => useThings.subscribe(listener), getThings: () => useThings.getState().things },
);

/** The sample pages' Import: lines go onto the sample "you" page, under the name of the assistant picked, but the ones a left-out topic holds back. */
const sampleBrings = new SampleBrings({
  leftOut: (line) => leftOutBy(line, useMemoryPrefs.getState().leaveOutTopics) !== undefined,
  keep: (lines, from) => useMepedia.getState().importLines(lines, assistantOfWord(from) ?? NOTED_SOURCES[from]),
});

/**
 * The sample pages' What Sylo keeps: the choices the sample chat's "Remember that …" and the sample import follow, kept on this device
 * by the sample store (../memory) and nowhere else. No Sylo reads them; a build with a backend never reaches them.
 */
const sampleKeeping = new SampleKeeping({
  get: () => {
    const { rememberNew, showWhenRemembered, leaveOutTopics } = useMemoryPrefs.getState();
    return { remember: rememberNew, say: showWhenRemembered, leaveOut: leaveOutTopics };
  },
  set: ({ remember, say, leaveOut }) => useMemoryPrefs.setState({ rememberNew: remember, showWhenRemembered: say, leaveOutTopics: [...leaveOut] }),
  subscribe: (listener) => useMemoryPrefs.subscribe(listener),
});

/** The sample-data build's Mepedia: the sample pages' lines, the encyclopedia drawn over them, lines brought in onto them, and the sample choices. */
const sample: MepediaSource = {
  noted: new SampleNoted(samplePages),
  hasPages: true,
  pages: sampleEncyclopedia,
  brings: sampleBrings,
  keeping: sampleKeeping,
  rebuild: new SampleRebuild(),
  dreams: new SampleDreams(),
};

/** What only samples have for the import screen: a pretend reply for a dev link, and on the sample pages a pretend "Let Sylo do it". */
const SAMPLE_EXTRAS: ImportExtras = { answer: SAMPLE_ANSWER, Fetch: ImportFetch };
const DEV_EXTRAS: ImportExtras = { answer: SAMPLE_ANSWER };

let dev: { state: string; source: MepediaSource } | undefined;
const devListeners = new Set<() => void>();
const subscribeDev = (listener: () => void) => {
  devListeners.add(listener);
  return () => devListeners.delete(listener);
};
const devSource = () => dev?.source;

/**
 * Dev, in the sample-data build only: stands Mepedia on one of the list's states (see the header), or back on the samples for any other
 * word.
 * Without a word nothing changes. Call it from a layout effect: it tells the screens which source they're on.
 */
export function setDevNoted(state: string | undefined): void {
  if (!notes || state === undefined || state === dev?.state) return;
  const pretend = notes.NOTES_DEV_STATES.find((known): known is NotesDevState => known === state);
  if (state === "sample") {
    // the sample store's lines, read only, and the pages they make: you alone, every line yours
    const noted = new SampleNoted(samplePages);
    dev = { state, source: { noted, hasPages: false, pages: new NotedPages(noted) } };
  } else if (pretend !== undefined) dev = { state: pretend, source: notes.standInNotes(pretend) };
  else dev = undefined;
  for (const listener of [...devListeners]) listener();
}

/**
 * Dev, in the sample-data build only: stands What Sylo keeps (and the list beside it) on one of its states (../keeping/dev-keeping), or
 * back on the samples for any other word. Without a word nothing changes. Call it from a layout effect, as `setDevNoted`.
 */
export function setDevKeeping(state: string | undefined): void {
  if (!keepings || state === undefined || `keeping:${state}` === dev?.state) return;
  // the sample choices with two topics already left out (the designed page's own dev state)
  if (state === "topics") {
    useMemoryPrefs.getState().leaveOut("my health");
    useMemoryPrefs.getState().leaveOut("work gossip");
  }
  const pretend = keepings.KEEPING_DEV_STATES.find((known): known is KeepingDevState => known === state);
  dev = pretend === undefined ? undefined : { state: `keeping:${pretend}`, source: keepings.standInKeeping(pretend) };
  for (const listener of [...devListeners]) listener();
}

/**
 * Dev, in the sample-data build only: stands Mepedia on a world of made-up notes that say who they are about, and the pages worked out
 * from them (../pages/dev-worlds), or back on the samples for any other word. Without a word nothing changes. Call it from a layout
 * effect, as `setDevNoted`.
 */
export function setDevPages(world: string | undefined): void {
  if (!notes || !worlds || !tab || world === undefined || `world:${world}` === dev?.state) return;
  const known = worlds.PAGES_DEV_WORLDS.find((each): each is PagesDevWorld => each === world);
  const live = LIVE_DEV_WORLDS.find((each) => `live-${each}` === world);
  const written = notes.WRITTEN_DEV_WORLDS.find((each) => `live-${each}` === world);
  const grown = worlds.GROW_WORLD.exec(world);
  if (world === "tab" || world === "tab-scale") dev = { state: `world:${world}`, source: tab.standInTab(world) };
  else if (grown !== null) dev = { state: `world:${world}`, source: worlds.standInGrow(Number(grown[1]), clockNow()) };
  else if (known !== undefined) dev = { state: `world:${known}`, source: worlds.standInPages(known, clockNow()) };
  else if (live !== undefined) dev = { state: `world:${world}`, source: standInLive(live, { notes, worlds }) };
  else if (written !== undefined) dev = { state: `world:${world}`, source: notes.standInWritten(written) };
  else dev = undefined;
  for (const listener of [...devListeners]) listener();
}

/**
 * The dev worlds of the live look (`?world=live-<name>`): one subject; two that no note names together; a few, connected; seventy-two,
 * twelve of them in the index only; notes that name no one (you alone at the globe's centre); and the few, read slowly (the globe's
 * bones while every note is read), and one whose only page has a page title of the longest length (its "Hold to forget …" button must wrap it). In the
 * few, Ana's page shares a note with Casa Lume's: forgetting either takes it from both.
 */
export const LIVE_DEV_WORLDS = ["one", "apart", "few", "many", "none", "slow", "long"] as const;

/** The `long` world's one subject: a title of the longest a page's can be (48 characters), more than a phone's hold button holds on one line. */
const LONG_TITLE_DEV = "Renovating the old Alentejo farmhouse phase two";

function standInLive(
  world: (typeof LIVE_DEV_WORLDS)[number],
  from: { readonly notes: NonNullable<typeof notes>; readonly worlds: NonNullable<typeof worlds> },
): MepediaSource {
  const now = Date.now();
  if (world === "long") {
    const says = ["The builders start in March", "The architect wants the plans by Friday", "Ana’s parents are paying for the roof"];
    return from.notes.standInGlobe(
      says.map((text, i) => ({ text, ago: (i * 3 + 1) * 86_400_000, about: [{ kind: "project" as const, name: LONG_TITLE_DEV }] })),
    );
  }
  const of: PagesDevWorld = world === "one" ? "one" : world === "many" ? "over" : world === "none" ? "none" : "three";
  const made = from.worlds.devNotes(of, now).map(({ text, at, about }) => ({ text, ago: now - at, ...(about === undefined ? {} : { about: [...about] }) }));
  // two subjects no note names together: Ana's notes, and one of Lisbon's, apart
  const apart = made.map((note) => (note.about?.length === 2 ? { ...note, about: note.about.slice(0, 1) } : note));
  return from.notes.standInGlobe(world === "apart" ? apart.filter((note) => note.about?.[0]?.name !== "Casa Lume") : made, world === "slow" ? 1500 : 250);
}

/**
 * Dev, in the sample-data build only: stands Mepedia on a source another dev state made. Chat's receipts stand a pretend session up
 * (features/chat/noted/dev-receipts.ts), and Mepedia reads the same one, so its list and its put-back bar can be seen beside them.
 */
export function setDevSource(state: string, source: MepediaSource): void {
  if (!MOCK) return;
  dev = { state, source };
  for (const listener of [...devListeners]) listener();
}

/** Dev: a pretend session on one of the list's states, for another page's dev state to stand up; undefined in what ships. */
export const pretendNotes = (state: NotesDevState): MepediaSource | undefined => notes?.standInNotes(state);

/** Dev: the name of the state Mepedia is stood on, if it is on one. */
export function devStateName(): string | undefined {
  return dev?.state;
}

/** The source this build's Mepedia runs on. */
export function useMepediaSource(): MepediaSource {
  const stood = useSyncExternalStore(subscribeDev, devSource, devSource);
  if (MOCK) return stood ?? sample;
  return liveMepedia;
}

/**
 * The sample-data build's extras for the import screen, and none anywhere else: a build with a backend has no pretend reply to bring in
 * and no pretend fetch, whatever its release cut says. On a dev state of the list there is the pretend reply alone.
 */
export function useImportExtras(): ImportExtras | undefined {
  const stood = useSyncExternalStore(subscribeDev, devSource, devSource);
  if (!MOCK) return undefined;
  return stood === undefined ? SAMPLE_EXTRAS : DEV_EXTRAS;
}

export function useNotedState(source: NotedSource): NotedState {
  return useSyncExternalStore(source.subscribe, source.getState, source.getState);
}
