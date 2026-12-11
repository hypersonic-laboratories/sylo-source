/**
 * A task's title as the app writes it. A browser opened with no title of its own arrives called "Your browser" (or "Browser"): a name every such
 * task shares, which says nothing about which one it is. Wherever a title is drawn it is the task's own, or, when it has none, the place it went
 * ("Browsing shop.example.com"), and with no place yet "Browsing the web". Pure.
 */

import { t } from "@lingui/core/macro";

import { plainLine } from "../../fx/markdown";
import { titleWords, washedTitle } from "../../fx/plain-title";

/** The titles a task has when its Sylo gave none. */
const GENERIC_TITLES = new Set(["", "your browser", "browser", "browsing"]);

/** Whether `title` is one of those: no title of the task's own. */
export function isGenericTitle(title: string | undefined): boolean {
  return GENERIC_TITLES.has((title ?? "").trim().toLowerCase());
}

/** The task's own title, or, when it was opened without one, the place it went. `site`: the host its page is on, when known. */
export function runTitle(title: string | undefined, site: string | undefined): string {
  // no title of a task shows an emoji or a mark: the model writes them, the surfaces never draw them
  const own = washedTitle(title ?? "");
  if (!isGenericTitle(own)) return own;
  return site ? t`Browsing ${site}` : t`Browsing the web`;
}

/** A line starts with a capital and has no closing full stop or ellipsis. */
export function sentence(s: string): string {
  const line = plainLine(s)
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.…]+$/, "");
  return line === "" ? line : line[0].toUpperCase() + line.slice(1);
}

/**
 * A task's title as every surface of it writes it: the chat's card, the task's row, its sheet and the full view's header. One function, so the
 * same words are never cased or trimmed two ways between them.
 */
export function taskTitle(title: string | undefined, site: string | undefined): string {
  return sentence(runTitle(title, site));
}

/**
 * The title a row, a page, a menu or a label says for a thing: a run's title washed (the model wrote it, so no emoji, mark or stray symbol shows), and a
 * to-do's own, which the person may have written or renamed with an emoji of their own. The one way a thing's title is drawn.
 */
export function thingTitle(thing: { readonly title: string; readonly todo?: unknown }): string {
  return thing.todo === undefined ? titleWords(thing.title) : thing.title;
}
