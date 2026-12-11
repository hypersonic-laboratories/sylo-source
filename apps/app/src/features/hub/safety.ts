/**
 * What an item's page says about it, as data, pure so each piece is tested as it is: the Safety card's lines (what it can use, the sites it works with, what
 * you'll need, what it can reach, what it never does) and the full lists under "See details", the lists of what it does, and the facts at the foot. The page draws
 * these; nothing here knows how.
 */
import { t } from "@lingui/core/macro";

import type { HubEntry, SkillEntry, SoulEntry } from "./catalogue";
import { permissionRows } from "./how";
import { dateOf } from "./page-text";
import { needRows, needsLines } from "./skills";
import { HUB_LINES } from "./words";

export type Glyph = "lock" | "browser" | "plug" | "globe" | "spark";

/** One row of a list on the page: a title, a line under it and, for the sites it looks at, their chips. */
export interface Item {
  readonly title: string;
  readonly note?: string;
  readonly chips?: readonly string[];
  readonly glyph?: Glyph;
  /** Worth a closer look: the row's own note says why. The shared Safety card draws no colour for it. */
  readonly care?: boolean;
}

/** One line of the Safety card: a label over words, or, for what it never does, a label over one line each. */
export interface SafeLine {
  readonly key: "use" | "works" | "need" | "reach" | "never" | "change" | "stays";
  readonly label: string;
  readonly text: string;
  readonly never?: readonly string[];
}

/** One list under "See details": its title and its rows, or the sites it works with as chips. */
export interface SafeDetail {
  readonly title: string;
  readonly items?: readonly Item[];
  readonly chips?: readonly string[];
  readonly note?: string;
}

/** One fingerprint under "See details": what it is the hash of, in a person's words, and the 64 hex digits (hub spec, rule 3). */
export interface HashRow {
  readonly label: string;
  readonly value: string;
}

export interface Safe {
  readonly lines: readonly SafeLine[];
  readonly details: readonly SafeDetail[];
  /** The hashes of what the item is made of, for a reviewer matching an install against the signed list: one quiet, collapsed list under the details. */
  readonly hashes: readonly HashRow[];
}

/** A Safety line with the full list that goes with it (what it can reach, with why; what it can use; the sites it works with), where there is one. */
export interface SafeSection {
  readonly line: SafeLine;
  readonly detail?: SafeDetail;
}

/** Which side of the shared Safety card a line stands on: what it can do on the left, what holds back or stays yours on the right. */
export function sideOf(key: SafeLine["key"]): "left" | "right" {
  return key === "never" || key === "stays" ? "right" : "left";
}

/** Which list is a line's own: they are written side by side above, so the page can say each line in full and have nothing left to open. */
const OWN_DETAIL: Readonly<Record<SafeLine["key"], (detail: SafeDetail) => boolean>> = {
  use: (detail) => detail.title === HUB_LINES.canUse,
  reach: (detail) => detail.title === HUB_LINES.canReach,
  works: (detail) => detail.chips !== undefined,
  need: (detail) => detail.title === HUB_LINES.youNeed,
  change: (detail) => detail.title === HUB_LINES.changes,
  stays: (detail) => detail.title === HUB_LINES.staysYours,
  never: () => false,
};

/** The Safety card as the page draws it: each line with its full list, everything shown at once. */
export function sectionsOf(safe: Safe): SafeSection[] {
  return safe.lines.map((line) => {
    const detail = safe.details.find(OWN_DETAIL[line.key]);
    return detail === undefined ? { line } : { line, detail };
  });
}

/** A line has something to say: words, or a list of things it never does. */
const lineSays = (line: SafeLine): boolean => line.text.trim() !== "" || (line.never?.length ?? 0) > 0;
/** A group has something to show: rows or chips. */
const detailShows = (detail: SafeDetail): boolean => (detail.items?.length ?? 0) > 0 || (detail.chips?.length ?? 0) > 0;

/** The one place a Safety card is finished: a line or a group with nothing in it is left out, so no label ever stands over nothing, for any kind and any entry. */
function shown(lines: readonly SafeLine[], details: readonly SafeDetail[], hashes: readonly HashRow[]): Safe {
  return { lines: lines.filter(lineSays), details: details.filter(detailShows), hashes: hashes.filter((row) => row.value !== "") };
}

/** Names a line may start with: a name keeps its capital where a verb ("Read", "Search") gives its up inside a sentence. */
const NAMES = new Set([
  "Sylo",
  "Claude",
  "Codex",
  "Mac",
  "Windows",
  "Linux",
  "Chrome",
  "Safari",
  "Google",
  "Gmail",
  "Slack",
  "Notion",
  "GitHub",
  "Drive",
  "Apple",
]);

export const lower = (text: string): string => {
  const first = text.split(/[\s,.;:!?]/, 1)[0] ?? "";
  return /^[A-Z][a-z]/.test(text) && !NAMES.has(first) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
};

/** The first `n` of a list as one sentence ("Read your email, open pages in a browser and 6 more"). */
export function listOf(items: readonly string[], n: number): string {
  const shown = items.slice(0, n).map((text, at) => (at === 0 ? text : lower(text)));
  const rest = items.length - n;
  if (rest > 0) {
    const joined = shown.join(t`, `);
    return t`${joined} and ${rest} more`;
  }
  if (shown.length <= 1) return shown[0] ?? "";
  const head = shown.slice(0, -1).join(t`, `);
  const last = shown[shown.length - 1];
  return t`${head} and ${last}`;
}

/** An item's description as its paragraphs: the author writes them as prose, a blank line between, and the page sets each down as its own. */
export function paragraphsOf(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
}

/**
 * A soul's example exchanges, one for each time the person speaks: its `sample` is up to ten lines in the order they were said (hub spec, rule 11), so
 * a person's line opens a new exchange and the soul's reply belongs to the one before it. A sample that opens with the soul's own line keeps it as an exchange of its own.
 */
export function exchangesOf(sample: SoulEntry["sample"]): SoulEntry["sample"][number][][] {
  const exchanges: SoulEntry["sample"][number][][] = [];
  for (const line of sample) {
    const last = exchanges[exchanges.length - 1];
    if (last === undefined || (line.from === "person" && last.some((each) => each.from === "sylo"))) exchanges.push([line]);
    else last.push(line);
  }
  return exchanges;
}

/** Safety, in plain words and for each kind: an app says what it reaches and never does, a soul what it changes and what stays yours, a skill what it uses and needs and what it never does. */
export function safetyOf(entry: HubEntry): Safe {
  if (entry.kind === "app") {
    const reaches: Item[] = entry.reaches.map((reach) => ({ title: reach.what, note: reach.why, glyph: "lock" as const }));
    // an app that reaches nothing says so in plain words (the spec allows 0 to 8): that is the claim, not a blank
    const reach =
      entry.reaches.length === 0
        ? HUB_LINES.reachNone
        : listOf(
            entry.reaches.map((each) => each.what),
            3,
          );
    return shown(
      [
        { key: "reach", label: HUB_LINES.canReach, text: reach },
        { key: "never", label: HUB_LINES.never, text: "", never: entry.never },
      ],
      [{ title: HUB_LINES.canReach, items: reaches }],
      hashesOf(entry),
    );
  }
  if (entry.kind === "soul") {
    return shown(
      [
        { key: "change", label: HUB_LINES.changes, text: HUB_LINES.changesLine },
        { key: "stays", label: HUB_LINES.staysYours, text: listOf(HUB_LINES.stays, 3) },
      ],
      [
        { title: HUB_LINES.changes, items: [{ title: HUB_LINES.changesLine }] },
        { title: HUB_LINES.staysYours, items: HUB_LINES.stays.map((title) => ({ title })) },
      ],
      hashesOf(entry),
    );
  }
  return skillSafety(entry);
}

/** What a skill uses, the sites it works with, and what you must set up first. The cloud browser is left out of "You'll need": your Sylo opens it for you. */
function skillSafety(skill: SkillEntry): Safe {
  const uses: Item[] = permissionRows(skill.uses).map((row) => ({
    title: row.text,
    ...(row.note === undefined ? {} : { note: row.note }),
    ...(row.care === true ? { care: true } : {}),
    glyph: "lock" as const,
  }));
  const needs = needsLines({ ...skill, needs: skill.needs.filter((need) => need !== "browser") });
  const sites = needRows(skill, HUB_LINES).find((row) => row.chips !== undefined);
  const lines: SafeLine[] = [
    {
      key: "use",
      label: HUB_LINES.canUse,
      text: listOf(
        uses.map((item) => item.title),
        3,
      ),
    },
  ];
  if (skill.sites.length > 0) lines.push({ key: "works", label: HUB_LINES.worksWith, text: listOf(skill.sites, 3) });
  if (needs.length > 0) lines.push({ key: "need", label: HUB_LINES.youNeed, text: listOf(needs, 2) });
  // what holds for every skill, from the Hub spec and the commands spec: the same words for each, so the card says what a skill's page promises
  lines.push({ key: "never", label: HUB_LINES.never, text: "", never: HUB_LINES.skillNever });
  const details: SafeDetail[] = [{ title: HUB_LINES.canUse, items: uses }];
  if (sites?.chips !== undefined) details.push({ title: sites.title, chips: sites.chips, ...(sites.note === undefined ? {} : { note: sites.note }) });
  if (needs.length > 0) details.push({ title: HUB_LINES.youNeed, items: needs.map((title) => ({ title, glyph: "plug" as const })) });
  return shown(lines, details, hashesOf(skill));
}

/**
 * The hashes of what an item is made of, in the order a reviewer reads them: its instructions, each reference file, its picture. A sandboxed tool app's code
 * and tools hashes are rows of this same list: add them here and the page needs no change.
 */
export function hashesOf(entry: HubEntry): HashRow[] {
  const rows: HashRow[] = [];
  if (entry.kind !== "app") rows.push({ label: HUB_LINES.hashInstructions, value: entry.hash });
  if (entry.kind === "skill") for (const file of entry.files) rows.push({ label: file.name, value: file.hash });
  if (entry.kind === "app" && entry.isolate !== undefined) {
    rows.push({ label: HUB_LINES.hashCode, value: entry.isolate.codeHash }, { label: HUB_LINES.hashTools, value: entry.isolate.manifestHash });
    for (const past of entry.isolate.past) {
      rows.push({ label: HUB_LINES.hashCodeOf(past.version), value: past.codeHash }, { label: HUB_LINES.hashToolsOf(past.version), value: past.manifestHash });
    }
  }
  rows.push({ label: HUB_LINES.hashPicture, value: entry.pictureHash });
  return rows;
}

/** The words for where an app runs, by the key the catalogue uses; a place with no words keeps its key. */
const workName = (work: string): string => (work === "phone" ? t`phone` : work === "desktop" ? t`desktop` : work === "web" ? t`web` : work);

/** The places an app runs, as a sentence ("Phone, desktop and web"). */
export function worksOn(works: readonly string[]): string {
  const names = works.map(workName);
  const text = listOf(names, names.length);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** How an entry was reviewed, in the words a person reads (an entry with no `review` was read by a person at Sylo, rule 10). */
export function reviewWords(review: HubEntry["review"]): string {
  return review === "checked" ? HUB_LINES.checkedAutomatically : review === "maintainer" ? HUB_LINES.reviewedByMaintainer : HUB_LINES.reviewedBySylo;
}

/** The facts at the foot of the page, as label and value, in the order they are read. */
export function infoOf(entry: HubEntry): [string, string][] {
  const rows: [string, string][] = [
    [HUB_LINES.madeBy, entry.author ?? HUB_LINES.nameSylo],
    ...(entry.author === undefined ? [] : ([[HUB_LINES.reviewRow, reviewWords(entry.review)]] as [string, string][])),
    [entry.review === "checked" || entry.review === "maintainer" ? HUB_LINES.checkedRow : HUB_LINES.reviewedOn, dateOf(entry.reviewed)],
    [HUB_LINES.version, entry.kind === "app" ? `${entry.version}.0` : String(entry.version)],
  ];
  if (entry.kind === "app") rows.push([HUB_LINES.worksOn, worksOn(entry.works)]);
  if (entry.kind === "app" && entry.isolate !== undefined)
    rows.push([HUB_LINES.size, HUB_LINES.kilobytes(entry.isolate.bytes)], [HUB_LINES.runs, HUB_LINES.sandboxed]);
  return rows;
}

/** The host a source address is on ("github.com"), for the row that links to it. */
export function sourceHost(source: string): string {
  try {
    return new URL(source).host.replace(/^www\./, "");
  } catch {
    return HUB_LINES.sourceFallback;
  }
}
