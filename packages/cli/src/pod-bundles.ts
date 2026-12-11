// The pod bundles as a run meets them (docs/specs/commands/v1.md, rules 242 and 243; the bundle standard): the apps, skills and souls installed on the person's Sylo, and the
// services `sylo bundle` needs to list, read, make, check, install and take them out. A host that does not offer them leaves `SyloContext.bundles` out, and the
// namespace is not in its command line at all.

import { BAR_TABS } from "@sylo/protocol/client/apps";

export type PodKind = "app" | "skill" | "soul";

export type PodSourceKind = "made" | "github" | "url" | "file" | "hub";

/** An installed item as the model reads it: the words the person sees and where it came from. */
export interface PodListed {
  readonly id: string;
  readonly kind: PodKind;
  readonly title: string;
  readonly subtitle: string;
  readonly version: number;
  /** The source line ("Made by your Sylo", "From github.com/o/r"). */
  readonly source: string;
  /** Where it came from, as the registry keeps it; none for the voice before any soul. */
  readonly from?: PodSourceKind;
  /** Whether its words are read as outside content: not made by the person's Sylo in work that read none. */
  readonly outside: boolean;
  /** An app's place in the person's apps: their record's entry for it where it lists one, else the place it was installed at. */
  readonly place?: "tab" | "sidebar" | "hidden";
  /** For an app docked as a tab, how many docked apps come before it in the person's record; absent where the record was not read. */
  readonly docked?: number;
  /** The soul in use. */
  readonly active?: true;
  /** What the person should know of how it came to be as it is: an update from the Hub, a return to the version before, one that waits for their OK. */
  readonly note?: string;
}

/**
 * Where an app is, in words for the person (apps spec, rule 6). A phone's tab bar draws the first `BAR_TABS` docked apps; one docked past them is in the
 * sidebar's Apps list there and on a wide window's rail. So only an app the bar draws is said to be in it, and one whose turn is not known is said where every device shows it.
 */
export function appPlaceText(place: "tab" | "sidebar" | "hidden", docked: number | undefined): string {
  switch (place) {
    case "tab":
      if (docked === undefined) {
        return "docked: in the sidebar's Apps list, and in the tab bar or on the rail where it has room";
      }
      return docked < BAR_TABS ? "in the tab bar" : "docked past the tab bar's first five: in the sidebar's Apps list on a phone, and on a wide window's rail";
    case "sidebar":
      return "in the sidebar";
    case "hidden":
      return "in their apps, not shown";
  }
}

/** One rule a bundle breaks: the path, the bundle standard's rule number and a message that holds no file content. */
export interface PodProblem {
  readonly path: string;
  readonly rule: number;
  readonly message: string;
}

/**
 * What the work is, for what it may do with bundles (commands spec, rule 242): `own` the person's own live turn, or a task of theirs, that read nothing from outside;
 * `started` work the person's words started that has since read outside content; `none` a routine, or work outside content started.
 */
export type PodStance = "own" | "started" | "none";

export type PodSource = { readonly url: string } | { readonly file: string } | { readonly draft: string };

/** What an install did. `where` is the words for the person: where the item went. */
export interface PodInstalled {
  readonly item: PodListed;
  readonly where: string;
  readonly replaced: boolean;
  /** A soul that now applies: its tone, and whether one was in use before (the previous soul is kept for `use --previous`). */
  readonly soul?: { readonly tone: string; readonly hadPrevious: boolean };
  /** An app's one self-test run at install: `ok`, or the call that was refused and its code (`host.fetch no_host`). Absent for an app with no `read` to run. */
  readonly selfTest?: string;
}

export type PodChecked =
  | { readonly ok: true; readonly kind: PodKind; readonly files: number }
  | { readonly ok: false; readonly problems: readonly PodProblem[] };

export type PodInstallResult = { readonly ok: true; readonly installed: PodInstalled } | { readonly ok: false; readonly problems: readonly PodProblem[] };

/** An item or a draft read: its files by path and size, and, with a path, that file's text. */
export interface PodShown {
  readonly item?: PodListed;
  readonly files: readonly { readonly path: string; readonly size: number }[];
  readonly text?: string;
  /** Content-free lines about an app's server code: its schedules, whether each has a signed routine, which keys are set, the last runs. */
  readonly lines?: readonly string[];
  /** Whether what is shown is read as outside content (an item installed from outside). */
  readonly outside: boolean;
}

/** An installed item packed as a `.sylo` file: only the files of its layout, with the hash the installed copy has. */
export interface PodShared {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly hash: string;
  readonly item: PodListed;
}

export interface PodBundles {
  /** What this work may do (rule 242); read at each call. */
  stance(): PodStance;
  list(): readonly PodListed[];
  show(id: string, options: { readonly draft: boolean; readonly path?: string }): Promise<PodShown>;
  check(id: string): Promise<PodChecked>;
  /** Fetches, checks, stores and lists. A url or a file marks the work as having read outside content. Failures are `CommandError`s. */
  install(from: PodSource, options: { readonly replace: boolean }, signal: AbortSignal): Promise<PodInstallResult>;
  /** Packs an installed item's own files (never its rows, saved items, files, keys, grants or runs) as a `.sylo` zip. Failures are `CommandError`s. */
  share(id: string): Promise<PodShared>;
  /** Takes an item out: its files, an app's entry in the record and what it kept. A soul in use goes back to the one before. */
  remove(id: string): Promise<PodListed>;
  /** Starts a draft from the kind's template with `id` set. */
  draft(kind: PodKind, id: string): Promise<readonly string[]>;
  /** Writes one file of a draft: `text` whole or added to the end, or a picture from an attachment as the icon. */
  put(id: string, path: string, input: { readonly text: string; readonly append: boolean } | { readonly picture: string }): Promise<{ readonly size: number }>;
  /** A kind's template: a complete valid bundle. */
  template(kind: PodKind): readonly { readonly path: string; readonly text: string }[];
  /** The nav glyph pack's ids that fit the words (the closest first), or all of them by category when there are no words. */
  glyphs(words: string): string;
  /** Swaps an app installed from the Hub with the version its last update replaced, keeping what it kept. Failures are `CommandError`s. */
  back(id: string): Promise<PodListed>;
  /** Puts an installed soul in use, or with `previous` the one before the last change; `title` and `tone` are the soul's, absent when the earlier voice is back. */
  use(target: { readonly id: string } | "previous"): Promise<{ readonly title?: string; readonly tone?: string; readonly hadPrevious: boolean }>;
  /** The ids of the built-in skills the person turned off; empty when the record is unreadable. */
  builtinOff?(): readonly string[];
}

/** What an action of a pod app takes: a flag, as the model writes it. */
export interface PodActionFlag {
  readonly name: string;
  readonly about: string;
  readonly required?: boolean;
}

/** One action Sylo can run in an installed app: the generated ones of its tables and its own, as the manifest says them. */
export interface PodAppAction {
  readonly name: string;
  readonly says: string;
  readonly kind: "read" | "write";
  /** Whether the app's own manifest declares it (`custom`) or it is one of a table's generated actions (`table`). */
  readonly from?: "table" | "custom";
  readonly flags: readonly PodActionFlag[];
}

/** An installed app as the command line needs it: its id, title and what Sylo can do in it. */
export interface InstalledPodApp {
  readonly id: string;
  readonly title: string;
  readonly actions: readonly PodAppAction[];
}

/** The installed apps and the one way Sylo runs an action in one: through the same desk the app's screen calls through (`app.call`), so the screen and Sylo cannot differ. */
export interface PodApps {
  apps(): readonly InstalledPodApp[];
  /** Runs `action` of `app`; `args` are the flags as written. Answers the result as text; a refusal is a `CommandError`. */
  call(app: string, action: string, args: Readonly<Record<string, string>>, signal: AbortSignal): Promise<string>;
}
