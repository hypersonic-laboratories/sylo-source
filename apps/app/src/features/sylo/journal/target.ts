/**
 * Where a Journal row leads: every row opens the thing it is about.
 *
 *   targetOf(entry, look)   // { kind: "href", href } | { kind: "message", seq } | { kind: "chat" }
 *
 * A task opens the task detail, a to-do its page in Tasks, a routine its sheet. A fact the app holds opens its own sheet where the person is (the
 * Journal stays under it, as Mepedia's Just learned does); one it doesn't hold (forgotten, or older than the list read) opens its page in Mepedia
 * (the page that holds the note, else the subject's page), and several facts gathered into one row open the subject's page when they share
 * one, else Mepedia. An approval or what a connector did opens the chat at the message nearest the card; a connection opens Connectors.
 * What the app can look up (pages, the chat's messages) is passed in, so this stays plain data and is tested without a screen.
 */
import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";

import { taskHref } from "../../background/task";
import { pageHref } from "../../search/href";

import type { JournalEntry } from "./types";

export type Target =
  | { readonly kind: "href"; readonly href: Href }
  | { readonly kind: "message"; readonly seq: number }
  | { readonly kind: "chat" }
  /** The fact's sheet, over the Journal: `note` is the fact's id as Mepedia's list holds it. */
  | { readonly kind: "fact"; readonly note: string }
  /** The facts a gathered row stands for, listed in a sheet over the Journal, each opening its own sheet. */
  | { readonly kind: "facts"; readonly notes: readonly string[] };

export type Lookups = {
  /** The id of the Mepedia page that holds fact `note`. */
  pageOfNote: (note: number) => string | undefined;
  /** Whether Mepedia's list of facts holds fact `note` now, so its sheet can open here. */
  held: (note: number) => boolean;
  /** The ids of up to `n` facts the list holds that were learned just before `at`, the nearest first, about `subject` where one is named. */
  near: (at: number, n: number, subject?: string) => string[];
  /** The id of the Mepedia page named `subject`. */
  pageNamed: (subject: string) => string | undefined;
  /** The seq of the chat message nearest before `at`, where the chat on screen holds one. */
  messageBefore: (at: number) => number | undefined;
};

const href = (to: string): Target => ({ kind: "href", href: to as Href });

export function targetOf(e: JournalEntry, look: Lookups): Target | null {
  const { ref } = e;
  switch (e.kind) {
    case "memory.recalled":
    case "memory.missed":
      return null;
    case "memory.added":
    case "memory.edited":
    case "memory.deleted": {
      if (e.kind !== "memory.deleted" && ref?.note !== undefined && look.held(ref.note)) return { kind: "fact", note: String(ref.note) };
      // a row of several facts names none of them (the edge writes one entry for facts kept together, and a run of single ones is gathered with
      // ./group): the facts it holds that the list still has are shown, whatever the others became; an entry that names none shows those learned then
      const several = e.notes !== undefined || (e.kind === "memory.added" && (e.p?.n ?? 0) > 1);
      if (e.kind !== "memory.deleted" && several) {
        const held = e.notes !== undefined ? e.notes.filter((note) => look.held(note)).map(String) : look.near(e.at, e.p?.n ?? 0, e.p?.subject);
        if (held.length > 1) return { kind: "facts", notes: held };
        if (held[0] !== undefined) return { kind: "fact", note: held[0] };
      }
      const byNote = ref?.note === undefined ? undefined : look.pageOfNote(ref.note);
      if (byNote !== undefined && ref?.note !== undefined) return { kind: "href", href: pageHref(byNote, String(ref.note)) };
      const byName = e.p?.subject === undefined ? undefined : look.pageNamed(e.p.subject);
      return byName === undefined ? href("/mepedia") : { kind: "href", href: pageHref(byName) };
    }
    case "task.created":
    case "task.completed":
      return ref?.todo === undefined ? href("/things") : href(`/things/${encodeURIComponent(ref.todo)}`);
    case "task.started":
    case "task.finished":
    case "task.failed":
    case "task.stopped":
      return ref?.run === undefined ? href("/things") : { kind: "href", href: taskHref(ref.run) };
    case "routine.fired":
    case "routine.skipped":
      return ref?.routine === undefined ? null : href(`/routine/${encodeURIComponent(ref.routine)}`);
    case "connector.connected":
    case "connector.disconnected":
      return href("/settings/connectors");
    case "connector.sent":
    case "connector.event":
    case "connector.purchase":
    case "connector.deleted":
    case "connector.shared":
    case "approval.given":
    case "approval.declined":
    case "approval.expired": {
      const seq = look.messageBefore(e.at);
      return seq === undefined ? { kind: "chat" } : { kind: "message", seq };
    }
  }
}

/** What a row says to a screen reader about where it leads. */
export function hintOf(e: JournalEntry): string {
  switch (e.kind) {
    case "memory.added":
    case "memory.edited":
    case "memory.deleted":
      return e.kind !== "memory.deleted" && ((e.notes?.length ?? 0) > 1 || (e.kind === "memory.added" && (e.p?.n ?? 0) > 1))
        ? t`Lists these facts`
        : t`Opens it in Mepedia`;
    case "task.created":
    case "task.completed":
      return t`Opens it in Tasks`;
    case "task.started":
    case "task.finished":
    case "task.failed":
    case "task.stopped":
      return t`Opens the task`;
    case "routine.fired":
    case "routine.skipped":
      return t`Opens the routine`;
    case "connector.connected":
    case "connector.disconnected":
      return t`Opens Connectors`;
    default:
      return t`Opens the chat`;
  }
}
