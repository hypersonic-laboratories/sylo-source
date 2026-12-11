/**
 * The pod apps the nav and Manage apps know beyond the build's own: the apps your Sylo made or the person installed from a link or a file (ids `a-…`), and the
 * Hub's tool-only apps (no screen). One module-level list with a subscription, so the pure nav rules (nav/apps.ts) read it without a hook and the screens
 * read it with `usePodApps`. Nothing here fetches: the `bundles` frame's store fills it with `setPodApps`, and the same store registers how a removal is sent
 * with `setPodRemover`. With the build flag off the list reads empty, so a store build shows none.
 *
 *   const apps = usePodApps();           // [{ id: "a-usage", name: "Usage", kind: "view", source: { kind: "own" }, glyphs: { idle, selected } }]
 */

import { t } from "@lingui/core/macro";
import { useSyncExternalStore } from "react";
import { RELEASE } from "../release";

/** Where an app came from, for the line under its name in Manage apps. */
export type PodSource =
  | { readonly kind: "own" }
  | { readonly kind: "repo" /** `owner/name` on github.com. */; readonly repo: string }
  | { readonly kind: "file" }
  | { readonly kind: "hub" }
  /** Any other address; the Sylo's own words for it ("From example.com"). */
  | { readonly kind: "url"; readonly label: string };

/** The glyph states of a bundle, as the bundle standard normalizes them (docs/specs/bundle/v1.md, rule 19): `currentColor` svg text, 24 box. */
export type PodGlyphs = { readonly idle: string; readonly selected: string; readonly inactive?: string };

export interface PodApp {
  /** `a-…` for an app of a bundle, the Hub's id for a tool app. */
  readonly id: string;
  readonly name: string;
  /** A view app has a screen; a tool app only adds commands, so it can sit only in Not shown. */
  readonly kind: "view" | "tool";
  readonly source: PodSource;
  readonly glyphs?: PodGlyphs;
  /** The tile picture's address, when the bundle has one; without it the selected glyph is drawn on the wash. */
  readonly icon?: string;
}

const FIRST_PARTY = new Set(["chat", "tasks", "things", "feed", "ideas", "today", "library", "mepedia", "remote", "hub", "search"]);

let current: readonly PodApp[] = [];
const listeners = new Set<() => void>();

/**
 * Whether two lists say the same (they are plain words and numbers). The edge sends the whole registry on every connection, so a list is set again each
 * time the app comes back: the same one keeps the list held, and tells no reader, or the bar, the sidebar's apps and every screen that names an app are drawn again.
 */
const sameList = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Replaces the list. An id a first-party app owns, or one listed twice, is dropped: an app is one row. */
export function setPodApps(next: readonly PodApp[]): void {
  const seen = new Set<string>();
  const list = next.filter((app) => {
    if (FIRST_PARTY.has(app.id) || seen.has(app.id)) return false;
    seen.add(app.id);
    return true;
  });
  if (sameList(list, current)) return;
  current = list;
  for (const listener of listeners) listener();
}

export function podApps(): readonly PodApp[] {
  return current;
}

export function podAppById(id: string): PodApp | undefined {
  return current.find((app) => app.id === id);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Told whenever the registry's readers are: what the hooks below listen with. */
export const subscribePodApps = subscribe;

/** What the edge's `bundles` frame says of the account: whether its mode offers pod apps. Until it says so, and in a build without the flag, there are none. */
let offered = false;

export function setPodOffered(next: boolean): void {
  if (offered === next) return;
  offered = next;
  for (const listener of listeners) listener();
}

const NONE: readonly PodApp[] = [];
const shown = () => (RELEASE.podBundles && offered ? current : NONE);

/** A skill or a soul installed on the Sylo: listed under the apps in Manage apps with its source and Remove (a soul also Use / In use). */
export interface PodOther {
  readonly id: string;
  readonly kind: "skill" | "soul";
  readonly name: string;
  readonly source: PodSource;
  /** The soul in use. */
  readonly active: boolean;
}

let others: readonly PodOther[] = [];

export function setPodOthers(next: readonly PodOther[]): void {
  if (sameList(next, others)) return;
  others = next;
  for (const listener of listeners) listener();
}

const shownOthers = () => (RELEASE.podBundles && offered ? others : NO_OTHERS);
const NO_OTHERS: readonly PodOther[] = [];

/** One skill built into your Sylo, as the `builtin_skills` frame lists it (client protocol, rule 1096). */
export interface PodBuiltin {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  /** The person turned it off. */
  readonly off: boolean;
  /** An installed skill with this id is used instead. */
  readonly replaced: boolean;
}

let builtins: readonly PodBuiltin[] = [];
/** What the edge's `builtin_skills` frame says of the account's mode: nothing is listed until it says `on`. */
let builtinsOn = false;
/** The switches the person just flipped and the edge has not answered: shown at once, dropped when the whole list comes back or the flip is refused. */
let flipped: ReadonlyMap<string, boolean> = new Map();
let shownBuiltins: readonly PodBuiltin[] = [];
const NO_BUILTINS: readonly PodBuiltin[] = [];

function drawBuiltins(): void {
  shownBuiltins =
    RELEASE.podBundles && builtinsOn
      ? builtins.map((item) => (flipped.has(item.id) && !item.replaced ? { ...item, off: flipped.get(item.id) !== true } : item))
      : NO_BUILTINS;
  for (const listener of listeners) listener();
}

/** The built-in skills, whole (a later list replaces the last and settles every flip). */
export function setPodBuiltins(next: readonly PodBuiltin[], on: boolean): void {
  builtins = next;
  builtinsOn = on;
  flipped = new Map();
  drawBuiltins();
}

type BuiltinSetter = (id: string, on: boolean) => boolean | Promise<boolean>;
let builtinSetter: BuiltinSetter | null = null;

/** The bundles store says how a switch is sent (`builtin_skill_set`); it answers false when the edge kept nothing. Null puts it away. */
export function setPodBuiltinSetter(next: BuiltinSetter | null): void {
  builtinSetter = next;
}

/** Turns a built-in skill on or off: the switch flips at once and flips back when the change is not kept (false). */
export async function setPodBuiltin(id: string, on: boolean): Promise<boolean> {
  flipped = new Map(flipped).set(id, on);
  drawBuiltins();
  const kept = builtinSetter === null ? false : await builtinSetter(id, on);
  if (!kept && flipped.get(id) === on) {
    const rest = new Map(flipped);
    rest.delete(id);
    flipped = rest;
    drawBuiltins();
  }
  return kept;
}

/** The built-in skills to list: empty while the build has no bundles or the edge has not offered them. */
export function usePodBuiltins(): readonly PodBuiltin[] {
  return useSyncExternalStore(
    subscribe,
    () => shownBuiltins,
    () => shownBuiltins,
  );
}

/** The skills and souls to list: empty while the build has no bundles or the edge has not offered them. */
export function usePodOthers(): readonly PodOther[] {
  return useSyncExternalStore(subscribe, shownOthers, shownOthers);
}

const offeredNow = () => RELEASE.podBundles && offered;

/** Whether apps your Sylo makes are offered here at all: the build has bundles and the edge says this account's mode offers them. */
export function usePodOffered(): boolean {
  return useSyncExternalStore(subscribe, offeredNow, offeredNow);
}

/** The pod apps to show: empty while the build has no bundles or the edge has not offered them. */
export function usePodApps(): readonly PodApp[] {
  return useSyncExternalStore(subscribe, shown, shown);
}

/** The line under an app's name where it is listed. */
export function sourceLine(source: PodSource): string {
  switch (source.kind) {
    case "own":
      return t`Made by your Sylo`;
    case "repo": {
      const repo = source.repo;
      return t`From github.com/${repo}`;
    }
    case "file":
      return t`From a file`;
    case "hub":
      return t`From the Hub`;
    case "url":
      return source.label;
  }
}

type Remover = (id: string) => boolean | Promise<boolean>;
let remover: Remover | null = null;

/** The bundles store says how a removal is sent (`bundle_remove`, by registry id); null puts it away. */
export function setPodRemover(next: Remover | null): void {
  remover = next;
}

/** Removes a pod app (record id `a-<id>`) through the registered sender; false when none is registered, so the screen can say so. */
export async function removePodApp(id: string): Promise<boolean> {
  return remover === null ? false : await remover(id.replace(/^a-/u, ""));
}

/** Removes an installed skill or soul by its registry id. */
export async function removePodOther(id: string): Promise<boolean> {
  return remover === null ? false : await remover(id);
}

/** Test seam: forget everything. */
export function resetPodApps(): void {
  current = [];
  others = [];
  builtins = [];
  builtinsOn = false;
  flipped = new Map();
  shownBuiltins = NO_BUILTINS;
  builtinSetter = null;
  remover = null;
  offered = false;
  for (const listener of listeners) listener();
}
