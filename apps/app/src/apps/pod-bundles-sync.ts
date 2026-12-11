/**
 * Fills the pod app registry (./pod-apps.ts) from the `bundles` frame (client protocol, rule 1087; capability `pod_bundles`) and registers how a removal is sent. The frame
 * lists the whole registry each time, so each one replaces the last; where the edge says `on: false`, or the connection does not speak the capability, nothing is offered.
 *
 *   const stop = syncPodBundles(chat);   // chat: the signed-in ChatStore; stop() puts the registry away
 */

import { DEFAULT_GLYPH_ID } from "@sylo/bundle/glyph-pack";
import type { BuiltinSkillsFrame, BundlesFrame } from "@sylo/protocol/client/frames";
import { inferGlyphId } from "@/design/glyphs/infer-glyph";
import { podPackGlyphs } from "@/design/glyphs/pod-glyph";
import { fetchPodBundle, type PodTransport, podArtOf } from "./pod";
import {
  type PodApp,
  type PodBuiltin,
  type PodGlyphs,
  type PodOther,
  type PodSource,
  setPodApps,
  setPodBuiltinSetter,
  setPodBuiltins,
  setPodOffered,
  setPodOthers,
  setPodRemover,
} from "./pod-apps";
import { useKeptBundles } from "./pod-bundles-kept";

/** The part of the chat the sync reads and drives; the real `ChatStore` is one. */
export interface BundlesChat {
  readonly bundles?: BundlesFrame | undefined;
  onBundles(listener: (frame: BundlesFrame) => void): () => void;
  bundleRemove(id: string): boolean;
  /** The skills built into your Sylo (capability `builtin_skills`); a chat without them leaves the list empty. */
  readonly builtinSkills?: BuiltinSkillsFrame | undefined;
  onBuiltinSkills?(listener: (frame: BuiltinSkillsFrame) => void): () => void;
  builtinSkillSet?(id: string, on: boolean): boolean;
  /** Where the chat can fetch a bundle's files (the real one can), each app's own glyph and tile are drawn from them; without it the nav draws the grid glyph. */
  bundleGet?: PodTransport["bundleGet"];
  onPodApp?: PodTransport["onPodApp"];
}

type Art = ReturnType<typeof podArtOf>;

type Item = BundlesFrame["items"][number];

/** The source of an item as Manage apps words it: a GitHub label's `github.com/owner/name` gives the repo, any other address keeps the Sylo's own line. */
export function sourceOf(item: Item): PodSource {
  switch (item.source) {
    case "made":
      return { kind: "own" };
    case "file":
      return { kind: "file" };
    case "hub":
      return { kind: "hub" };
    case "github": {
      const repo = /github\.com\/([\w.-]+\/[\w.-]+)/u.exec(item.label)?.[1];
      return repo === undefined ? { kind: "url", label: item.label } : { kind: "repo", repo };
    }
    case "url":
      return { kind: "url", label: item.label };
  }
}

/** How long a switch waits for the edge's answer before it counts as kept: the list comes back whole on any change, and a refusal says so at once. */
export const BUILTIN_ANSWER_MS = 8000;

/** The built-in skills as the screens keep them. */
export function builtinsOf(frame: BuiltinSkillsFrame): PodBuiltin[] {
  return frame.items.map((item) => ({ id: item.id, title: item.title, subtitle: item.subtitle, off: item.off === true, replaced: item.replaced === true }));
}

/** Until an app's files come, a name that fits a pack glyph draws it; any other name keeps the plain default (no glyphs yet). */
function earlyGlyphs(title: string): { glyphs?: PodGlyphs } {
  const id = inferGlyphId(title);
  return id === DEFAULT_GLYPH_ID ? {} : { glyphs: podPackGlyphs(id) };
}

/** The registry as the screens keep it: the apps (an `a-` id each) and the skills and souls. */
export function registryOf(frame: BundlesFrame): { apps: PodApp[]; others: PodOther[] } {
  const apps: PodApp[] = [];
  const others: PodOther[] = [];
  for (const item of frame.items) {
    if (item.kind === "app") {
      apps.push({ id: `a-${item.id}`, name: item.title, kind: "view", source: sourceOf(item), ...earlyGlyphs(item.title) });
    } else {
      others.push({ id: item.id, kind: item.kind, name: item.title, source: sourceOf(item), active: item.active === true });
    }
  }
  return { apps, others };
}

/** Each app's own glyphs and tile picture, read from its files once per version (the `bundles` frame carries none). */
const art = new Map<string, Art>();

/** The first wait after a version's files failed to come, doubled after each further failure up to the last; a version is not asked for again before its wait ends. */
export const ART_RETRY_MS = 60_000;
const ART_RETRY_MOST_MS = 30 * 60_000;

/**
 * The versions whose files did not come (missing, broken or timed out), with when each may be asked for again. A connection brings the `bundles` frame on each sync and on
 * each change, and every fetch of a whole bundle is decoded and hashed on the JavaScript thread: asking again on every frame kept a phone's thread busy without end.
 */
const failed = new Map<string, { readonly tries: number; readonly until: number }>();

/** Fetches, one at a time, the files of every app whose art is not known yet and not waiting after a failure, and hands each result to `done`; stops when `live()` says so. */
async function loadArt(chat: BundlesChat, frame: BundlesFrame, live: () => boolean, done: () => void, now: () => number): Promise<void> {
  if (chat.bundleGet === undefined || chat.onPodApp === undefined) return;
  const transport = chat as unknown as PodTransport;
  for (const item of frame.items) {
    if (item.kind !== "app" || art.has(item.hash)) continue;
    const before = failed.get(item.hash);
    if (before !== undefined && now() < before.until) continue;
    const got = await fetchPodBundle(transport, item);
    if (!("files" in got)) {
      const tries = (before?.tries ?? 0) + 1;
      failed.set(item.hash, { tries, until: now() + Math.min(ART_RETRY_MS * 2 ** (tries - 1), ART_RETRY_MOST_MS) });
      if (!live()) return;
      continue;
    }
    failed.delete(item.hash);
    art.set(item.hash, podArtOf(got.files));
    if (!live()) return;
    done();
  }
}

/** Test seam: forget every app's art and every failed fetch. */
export function resetPodArt(): void {
  art.clear();
  failed.clear();
}

export function syncPodBundles(chat: BundlesChat, now: () => number = Date.now): () => void {
  let live = true;
  /** The frame a connection brought; the kept one (./pod-bundles-kept.ts) shows until one comes, and a missing frame never clears it. */
  let last: BundlesFrame | undefined;
  const kept = useKeptBundles;
  const publish = (): void => {
    const frame = last ?? kept.getState().frame;
    const { apps, others } = registryOf(frame ?? { type: "bundles", on: false, items: [] });
    const known = new Map(frame?.items.map((item) => [`a-${item.id}`, art.get(item.hash)]));
    setPodApps(apps.map((app) => ({ ...app, ...known.get(app.id) })));
    setPodOthers(others);
    setPodOffered(frame?.on === true);
  };
  const apply = (frame: BundlesFrame | undefined): void => {
    if (frame === undefined) return;
    last = frame;
    kept.getState().keep(frame.on ? frame : undefined);
    publish();
    if (frame.on) void loadArt(chat, frame, () => live && last === frame, publish, now);
  };
  apply(chat.bundles);
  publish();
  setPodRemover((id) => chat.bundleRemove(id));
  const applyBuiltins = (frame: BuiltinSkillsFrame | undefined): void => {
    if (frame !== undefined) setPodBuiltins(builtinsOf(frame), frame.on);
  };
  applyBuiltins(chat.builtinSkills);
  /** The ones waiting for an answer to a switch: the next frame settles them, kept unless it says `refused`. */
  const asking = new Set<(kept: boolean) => void>();
  const offBuiltins = chat.onBuiltinSkills?.((frame) => {
    applyBuiltins(frame);
    for (const settle of [...asking]) settle(frame.refused !== true);
  });
  setPodBuiltinSetter((id, on) => {
    if (chat.builtinSkillSet === undefined) return false;
    return new Promise<boolean>((resolve) => {
      const settle = (kept: boolean): void => {
        clearTimeout(timer);
        asking.delete(settle);
        resolve(kept);
      };
      const timer = setTimeout(() => settle(true), BUILTIN_ANSWER_MS);
      asking.add(settle);
      if (!chat.builtinSkillSet?.(id, on)) settle(false);
    });
  });
  const off = chat.onBundles(apply);
  const offKept = kept.subscribe(() => {
    if (last === undefined) publish();
  });
  return () => {
    live = false;
    off();
    offKept();
    offBuiltins?.();
    for (const settle of [...asking]) settle(false);
    setPodBuiltinSetter(null);
    setPodRemover(null);
  };
}
