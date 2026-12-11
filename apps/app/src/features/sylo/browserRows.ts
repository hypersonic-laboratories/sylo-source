/**
 * The Computer tab's rows: the browser tasks as a list, open ones first. Two sources become one list, each task once:
 *
 *   - the chat's browser rows (what this device watched, live and in this session), which know what a task is doing now;
 *   - the Sylo's record of tasks that ended (browserRecords.ts), which is what brings a finished task back after a reload or a relaunch.
 *
 * A task in both reads from the chat row (it has the live words), so a task never shows twice. Pure, so the words are tested (browserRows.test.ts).
 */
import { t } from "@lingui/core/macro";
import type { AssistantItem, ChatItem } from "@/features/chat/store";

// relative: the app's tests run these rows without the bundler's `@/` paths
import { heldElsewhereWord, holderOfHold } from "../../core/browser/holder";
import { standingOf } from "../chat/cards/browser/standing";
import { taskTitle } from "../things/run-title";
import type { BrowserRecord } from "./browserRecords";

/** A chat row that carries a browser. */
type BrowserTurn = AssistantItem & { browser: NonNullable<AssistantItem["browser"]> };

/** Where a task stands, as the row says it. */
export type TaskState = "live" | "waiting" | "yours" | "done" | "stopped" | "failed";

export type TaskRow = {
  /** The chat row it opens live (`/browser?turn=`), or its run when only the Sylo's record holds it. */
  id: string;
  /** The run, which the task's record is read by. */
  runId: string;
  title: string;
  /** The task came with a title of its own; when it did not, `title` is only the place it went, which every task there shares. */
  named: boolean;
  /** The site it is on now or last was; "" for a browser open on a blank tab. */
  site: string;
  /** Each site it reached, in order, once each. */
  sites: readonly string[];
  state: TaskState;
  /** The line under the title: what it is doing, or how it ended and where. */
  line: string;
  at: number;
  /** When it ended; undefined while it is open. */
  endedAt?: number;
  /** Whether the chat holds it (so it can open live or in its live record), or only the Sylo's record does. */
  inChat: boolean;
  /** The host the task runs on when it is the person's own Chrome; absent for a task in the cloud's browser. */
  hostId?: string;
  /** The browser the task is in (client protocol, rule 766), as its updates said it; absent while they have not. */
  place?: "cloud" | "chrome";
  /**
   * The task has handed the person its browser, or is waiting for them to sign in on it (an open hand-over or sign-in): the box takes no still of a page
   * they may be typing on (client protocol, rule 870), so none will come while it waits.
   */
  handedOver?: true;
  /** The person holds it (`state` is `yours`) from another of their screens: the run names that screen (core/browser/holder.ts), and this one says so. */
  elsewhere?: true;
  /** The person's own words that started it, when the chat holds them: never the brief your Sylo wrote for the task. */
  asked?: string;
};

/** The most of the person's words the record repeats. */
const MAX_ASKED = 280;

/**
 * What the person asked in the message a chat row answers: the last message of theirs before it, in their own words. A task's row stands
 * where it last asked for them, so only messages from before it started count.
 */
function askedBefore(items: readonly ChatItem[], index: number, startedAt: number): string | undefined {
  for (let at = index - 1; at >= 0; at -= 1) {
    const before = items[at];
    if (before?.kind !== "user" || before.at > startedAt) continue;
    const words = before.text.replace(/\s+/g, " ").trim();
    if (words === "") return undefined;
    return words.length <= MAX_ASKED ? words : `${words.slice(0, MAX_ASKED - 1).trimEnd()}…`;
  }
  return undefined;
}

/** The row's title: the task's own, or, when it was opened without one, the place it went (never a generic "Your browser"). */
export function titleOf(title: string | undefined, site: string): string {
  return taskTitle(title, site);
}

/** The most of the person's words a row's title is made of. */
const MAX_TITLE = 60;

/**
 * What an earlier task's row is called so the rows tell apart: its own title, or, when it has none and only the place it ran stands for one, the first words of what
 * the person asked, as they put it. A task the chat no longer holds has no such words and keeps its title.
 */
export function earlierTitle(row: Pick<TaskRow, "title" | "asked" | "named">): string {
  const asked = row.asked?.trim() ?? "";
  if (asked === "" || row.named) return row.title;
  if (asked.length <= MAX_TITLE) return asked;
  const cut = asked.slice(0, MAX_TITLE);
  const at = cut.lastIndexOf(" ");
  return `${(at > 20 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/** The sites a task reached, in order, once each. */
function sitesOf(turn: BrowserTurn): string[] {
  const seen: string[] = [];
  for (const entry of turn.browser.log ?? []) {
    const site = entry.url ?? "";
    if (site && !seen.includes(site)) seen.push(site);
  }
  const own = turn.browser.session.site.domain;
  if (own && !seen.includes(own)) seen.push(own);
  return seen;
}

/** "tap.pt", "tap.pt and aircanada.com", "tap.pt, aircanada.com and 2 more". */
export function sitesLine(sites: readonly string[]): string {
  if (sites.length <= 1) return sites[0] ?? "";
  const first = sites[0] ?? "";
  const second = sites[1] ?? "";
  if (sites.length === 2) return t`${first} and ${second}`;
  const rest = sites.length - 2;
  return t`${first}, ${second} and ${rest} more`;
}

/** How a task that ended reads, with the sites it reached: "Done · tap.pt and aircanada.com". */
export function endedLine(state: "done" | "stopped" | "failed", sites: readonly string[]): string {
  const how = state === "stopped" ? t`Stopped` : state === "failed" ? t`Couldn’t finish` : t`Done`;
  return [how, sitesLine(sites)].filter(Boolean).join(" · ");
}

/** The row of a task the chat holds. */
function rowOfTurn(turn: BrowserTurn, asked: string | undefined): TaskRow {
  const b = turn.browser;
  const sites = sitesOf(turn);
  const site = sites.at(-1) ?? "";
  let state: TaskState;
  let line: string;
  let other = false;
  if (b.closedAt === undefined) {
    // the same word the chat's card says (standing.ts): an open ask (a sign-in, a question, an approval, a hand-over) or the task itself saying it
    // waits (`runState`, which a plain question in the chat sets with no card at all), never a task that merely waits in line for a browser
    const standing = standingOf(turn);
    other = standing === "yours" && holderOfHold(b.control) === "other";
    state = standing === "yours" ? "yours" : standing === "needs" ? "waiting" : "live";
    const yours = other ? heldElsewhereWord() : t`You have control`;
    line =
      standing === "yours"
        ? site
          ? t`${yours} on ${site}`
          : yours
        : standing === "needs"
          ? site
            ? t`Waiting for you on ${site}`
            : t`Waiting for you`
          : b.action
            ? `${b.action}${site ? ` · ${site}` : ""}`
            : site
              ? t`Working on ${site}`
              : t`Starting`;
  } else {
    state = turn.phase === "stopped" ? "stopped" : b.failed ? "failed" : "done";
    line = b.closedNote ?? endedLine(state, sites);
  }
  return {
    id: turn.id,
    runId: b.run ?? turn.id,
    title: titleOf(b.session.title, site),
    named: (b.session.title ?? "").trim() !== "",
    site,
    sites,
    state,
    line,
    at: b.at,
    ...(b.closedAt === undefined ? {} : { endedAt: b.closedAt }),
    inChat: true,
    ...(b.hostId === undefined ? {} : { hostId: b.hostId }),
    ...(b.place === undefined ? {} : { place: b.place }),
    ...(other ? { elsewhere: true as const } : {}),
    ...(b.closedAt === undefined && (turn.requests ?? []).some((r) => !r.answer && (r.request.kind === "handoff" || r.request.kind === "signin"))
      ? { handedOver: true as const }
      : {}),
    ...(asked === undefined ? {} : { asked }),
  };
}

/** The row of a task only the Sylo's record holds: it ended, so it is never live. */
function rowOfRecord(record: BrowserRecord): TaskRow {
  const state: TaskState = record.outcome === "stopped" ? "stopped" : record.outcome === "failed" ? "failed" : "done";
  const site = record.sites.at(-1) ?? "";
  return {
    id: record.runId,
    runId: record.runId,
    title: titleOf(record.title, site),
    named: (record.title ?? "").trim() !== "",
    site,
    sites: record.sites,
    state,
    line: endedLine(state, record.sites),
    at: record.startedAt,
    endedAt: record.endedAt,
    inChat: false,
  };
}

export const isOpen = (r: Pick<TaskRow, "state">) => r.state === "live" || r.state === "waiting" || r.state === "yours";

/** The most rows the tab lists: the chat keeps twenty, the record twenty, and a task is in both while it is fresh. */
export const MAX_ROWS = 30;

/** The browser tasks, as the list shows them: the open ones first, then the closed, each newest first. */
export function taskRows(items: readonly ChatItem[], records: readonly BrowserRecord[] = []): TaskRow[] {
  const rows: TaskRow[] = [];
  const ended = new Map(records.map((record) => [record.runId, record]));
  items.forEach((it, index) => {
    if (it.kind !== "assistant" || !it.browser) return;
    const row = rowOfTurn(it as BrowserTurn, askedBefore(items, index, it.browser.at));
    // A device that was away may not have heard a task end: the Sylo's record of it ending is the later word, so the row never reads open
    const record = ended.get(row.runId);
    rows.push(
      isOpen(row) && record !== undefined && record.endedAt >= row.at
        ? { ...rowOfRecord(record), id: row.id, inChat: true, ...(row.asked === undefined ? {} : { asked: row.asked }) }
        : row,
    );
  });
  const held = new Set(rows.map((row) => row.runId));
  for (const record of records) {
    if (!held.has(record.runId)) rows.push(rowOfRecord(record));
  }
  return rows.sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.at - a.at).slice(0, MAX_ROWS);
}
