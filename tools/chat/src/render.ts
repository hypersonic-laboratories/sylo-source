// What the terminal shows: lines for the transcript and events, how your Sylo's messages stream, and the prompt. Your Sylo is "your Sylo" everywhere
// the person reads.

import { styleText } from "node:util";
import {
  type CardFrame,
  type KeptReactionFrame,
  keptNoteOf,
  type ListedNote,
  type MessageFrame,
  type NoteFrame,
  type NoteSubject,
  type PresenceState,
  type SyloReactionFrame,
} from "@sylo/protocol/client/frames";
import type { NotesView, RemovedNotes } from "@sylo/protocol/client/notes";
import type { PageRead, PagesView } from "@sylo/protocol/client/pages";
import type { ChatEvent, ChatSession, InputProblem, KeepingSetResult, NoteOpResult, Run } from "@sylo/protocol/client/session";
import { autonomyResultLines, confirmLines } from "./autonomy.ts";
import type { ConnectionStatus } from "./connection.ts";
import type { StreamStyle } from "./screen.ts";

export type Style = "bold" | "dim" | "red" | "yellow" | "cyan";
export type Paint = (style: Style, text: string) => string;

export const plain: Paint = (_style, text) => text;
// styleText leaves the text plain when stdout isn't a terminal or NO_COLOR is set.
export const colour: Paint = (style, text) => styleText(style, text);

/** Starts each line of a message after its first. */
const INDENT = "   ";
// Control characters other than line breaks and tabs: they could move the cursor or restyle the terminal.
const CONTROL = /[^\P{Cc}\n\t]/gu;

/** Text as the terminal should print it, whoever wrote it: nothing in it moves the cursor or restyles the terminal. */
export function printable(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CONTROL, "");
}

const PRESENCE: { readonly [State in PresenceState]: string } = {
  "needs-you": "your Sylo needs you",
  thinking: "your Sylo is thinking",
  making: "your Sylo is making something",
  working: "your Sylo is working on something",
  sleeping: "your Sylo is asleep",
  idle: "your Sylo is free",
};

const PROBLEMS: { readonly [Problem in InputProblem]: string } = {
  empty: "there's nothing to send",
  too_long: "that's too long: a message is up to 16000 characters",
  malformed: "that text has a broken character in it",
  no_run: "there's no run by that id going",
  no_card: "there's no open card to answer",
  bad_choice: "pick from the card's numbers: one, unless the card takes several",
  card_changed: "that card changed while it was open, so nothing is signed for it",
  topic_empty: "a topic to leave out needs a word in it",
  topic_too_long: "a topic to leave out is up to 32 characters",
  topic_characters: "a topic to leave out holds letters, digits, spaces, hyphens and apostrophes, and starts with a letter or a digit",
  too_many: "your Sylo leaves out eight topics at most: /keeping allow <topic> makes room",
  topic_twice: "that topic is already left out",
  too_long_together: "the topics left out are too long together: /keeping allow <topic> makes room",
  no_attachments: "this Sylo doesn't take pictures and files yet",
};

const OUTCOMES: { readonly [Outcome in "done" | "failed" | "stopped"]: string } = {
  done: "done",
  failed: "couldn't finish",
  stopped: "stopped",
};

export interface RenderOptions {
  readonly paint: Paint;
  /** Print each acknowledgement: scripts want them, while the chat shows the message itself moving into the thread. */
  readonly shouldShowAcks: boolean;
  /** Whether a confirm card came again changed while it was open (client protocol, rule 228): its yes is no longer offered. */
  readonly changedConfirm?: (cardId: string) => boolean;
}

/**
 * The events worth a line: a sync repeats each reaction your Sylo keeps, the person's and its own (the client protocol, rules 71 and 123),
 * which is no news, so it says none.
 */
export function newsOf(events: readonly ChatEvent[], isSyncing: boolean): readonly ChatEvent[] {
  return isSyncing ? events.filter((event) => event.kind !== "reaction" && event.kind !== "sylo_reaction") : events;
}

// The app a task is making (rule 172, `run_app`), as the chat's card says it.
function appText(app: NonNullable<Run["app"]>): string {
  const named = app.id === undefined ? "" : ` ${app.id}`;
  return `app${named}: ${app.state}${app.why === undefined ? "" : ` (${printable(app.why)})`}`;
}

// A run that changed: its title, what it is doing, how far along it is and its latest step (rules 277 and 280).
function runUpdateText(run: Run): string {
  const latest = run.steps?.at(-1);
  const parts = [
    run.state === "waiting" ? "waiting for you" : "going",
    run.label,
    run.progress === undefined ? undefined : `${run.progress}%`,
    latest === undefined ? undefined : `${latest.label} (${latest.state})`,
    run.question === undefined ? undefined : `asks: ${run.question}`,
    run.app === undefined ? undefined : appText(run.app),
  ];
  return `${run.title}: ${parts.filter((part) => part !== undefined).join(" · ")}`;
}

// A run that ended: its title, how it ended and the one line it found, when it said one (rule 636).
function runEndText(event: Extract<ChatEvent, { kind: "run_end" }>): string {
  const found = event.summary === undefined ? "" : ` · ${printable(event.summary)}`;
  const app = event.run.app === undefined ? "" : ` · ${appText(event.run.app)}`;
  return `${printable(event.run.title)}: ${OUTCOMES[event.outcome]}${found}${app}`;
}

/** What came of this device's edit of an email's card (rule 748). */
function reviseLine(event: Extract<ChatEvent, { kind: "revise_result" }>): string {
  if (event.revised === undefined) {
    return `the edit of card ${event.cardId} was not taken (${event.code ?? "refused"})`;
  }
  return `card ${event.cardId} was edited: card ${event.revised} takes its place and needs its own approval`;
}

/** What came of this device's ask to write the pages again (rule 970). */
function rebuildLine(event: Extract<ChatEvent, { kind: "pages_rebuild" }>): string {
  if (event.outcome === "started") {
    return `writing the pages again (${event.pages ?? 0} pages)`;
  }
  if (event.outcome === "offline") {
    return "the rebuild of the pages was not sent: not connected";
  }
  return `the pages were not written again (${event.why ?? "unavailable"})`;
}

/** What came of this device's answer to a card of the nightly tidy (rule 1021). */
function dreamLine(event: Extract<ChatEvent, { kind: "dream_answer" }>): string {
  if (event.outcome === "offline") {
    return "the answer to a card was not sent: not connected";
  }
  return event.outcome === "gone" ? "the card was no longer open" : `the card was ${event.outcome}`;
}

/** The events of the route between two people's Sylos (capabilities `contacts` and `requests`, rules 1112 to 1115 and 1170 to 1174). */
type RouteEvent = Extract<ChatEvent, { kind: "contacts" | "contacts_page" | "contacts_result" | "peer_result" | "peer_item" | "peer_items" | "requests" }>;
const ROUTE_KINDS: ReadonlySet<ChatEvent["kind"]> = new Set([
  "contacts",
  "contacts_page",
  "contacts_result",
  "peer_result",
  "peer_item",
  "peer_items",
  "requests",
]);

function isRouteEvent(event: ChatEvent): event is RouteEvent {
  return ROUTE_KINDS.has(event.kind);
}

/**
 * The lines an event shows. The route between two people's Sylos is the app's: this client keeps no lists, sends no `hello` and asks for no
 * items, so the lists' sizes in a sync and anything else of the route are not shown. They are left out before the switch, which holds as many
 * cases as Biome's types follow.
 */
export function eventLines(event: ChatEvent, options: RenderOptions): string[] {
  return isRouteEvent(event) ? [] : kindLines(event, options);
}

function kindLines(event: Exclude<ChatEvent, RouteEvent>, options: RenderOptions): string[] {
  const { paint } = options;
  const note = (text: string): string[] => [paint("dim", `· ${text}`)];
  switch (event.kind) {
    case "welcome":
      return event.isReset ? note("your Sylo's thread was reset, so it starts again from the top") : [];
    case "music":
      return [];
    case "home_move":
      return note(`a move to your computer: ${event.frame.state}`);
    case "gap":
      return note(`up to ${event.missing} earlier ${event.missing === 1 ? "message isn't" : "messages aren't"} shown`);
    case "message":
      return messageLines(event.message, paint);
    case "acked":
      return options.shouldShowAcks ? note(`delivered as #${event.seq}`) : [];
    case "presence":
      return note(printable([PRESENCE[event.presence.state], event.presence.label].filter((part) => part !== undefined).join(" · ")));
    case "step":
      return stepLines(event.step.state, printable(event.step.label), note, event.step.code);
    case "run_start":
      return note(`started: ${printable(event.run.title)} ${paint("dim", `(run ${event.run.runId})`)}`);
    case "run_update":
      return note(printable(runUpdateText(event.run)));
    case "run_end":
      return note(runEndText(event));
    case "run_detail":
      return runDetailLines(event.detail, note);
    case "run_dropped":
      return note(`no longer followed here, though it may still be going: ${printable(event.run.title)} ${paint("dim", `(run ${event.run.runId})`)}`);
    case "card":
      return cardLines(event.card, paint);
    case "refused":
      return [
        paint(
          "red",
          event.pending === undefined ? `! your Sylo refused a frame (${event.code})` : `! not sent (${event.code}): ${printable(event.pending.text)}`,
        ),
      ];
    case "unreadable":
      return [paint("red", `! couldn't read a frame from your Sylo (${event.code})`)];
    case "outdated":
      return [paint("red", "! your Sylo speaks a newer version of the protocol: update sylo-chat (git pull) and start it again")];
    case "steered_as_message":
      return note("no run is going, so that goes as a message");
    case "stop_sent":
      return note(event.run === undefined ? "asked your Sylo to stop" : `asked your Sylo to stop: ${event.run.title}`);
    case "stop_not_sent":
      return [paint("yellow", "! not connected, so stop wasn't sent (it's never sent late)")];
    case "host_not_sent":
      return [paint("yellow", "! not sent: not connected, or your Sylo takes no devices yet (it's never sent late)")];
    case "not_sent":
      return [paint("yellow", `! ${PROBLEMS[event.problem]}`)];
    case "remote":
    case "remote_not_sent":
      return [];
    case "profile":
      return note(`your Sylo goes by ${printable(event.profile.name)} now`);
    case "erased":
      return note(`side thread ${event.thread} was erased; its messages above are gone from your Sylo`);
    case "message_deleted":
      return note(`message #${event.message} was deleted; it is gone from your Sylo`);
    case "history":
      return note(
        event.lagging
          ? "your Sylo can't reach where it keeps your history: it holds on to what you write, and history read elsewhere may lag until it can"
          : "your Sylo's history is caught up",
      );
    case "reaction":
      return note(reactionLine(event.reaction));
    case "sylo_reaction":
      return note(syloReactionLine(event.reaction));
    case "message_state":
      // the terminal client keeps no words under a message: the state is in the session's data, not on the screen (client protocol, rule 1013)
      return [];
    case "approval":
    case "approval_refused":
      return approvalLines(event, paint);
    case "revise_result":
      return note(reviseLine(event));
    case "approval_changed":
    case "routine_card_changed":
      return [paint("yellow", `! card ${event.cardId} changed while it was open: no device signs for it now, and it can still be declined in the app`)];
    case "routine_card":
    case "routine_refused":
    case "routines":
      return routineLines(event, paint);
    case "task_key":
      return note(`a task's own key: ${event.key.state}`);
    case "note":
      return noteLines(event.note, paint);
    case "note_result":
      return noteResultLines(event, paint);
    case "keeping_result":
      return keepingResultLines(event, paint);
    case "pages_rebuild":
      return note(rebuildLine(event));
    case "dream_answer":
      return note(dreamLine(event));
    case "autonomy_result":
      return painted(autonomyResultLines(event), paint);
    case "confirm_card":
      return painted(confirmLines(event.card, options.changedConfirm?.(event.card.cardId) === true), paint);
    // The list prints when the person asks for it (/notes), not each time it moves; what a removal for good took is said as it happens.
    case "notes":
      return [
        ...removedLines(event.removed, paint),
        ...(event.forgotten === undefined ? [] : [paint("dim", "· a source was forgotten, and the facts that cited it alone")]),
      ];
    // The setting prints when the person asks for it (/keeping), and after a change of theirs was answered.
    case "keeping":
    // The level prints when the person asks for it (/autonomy), and after a change of theirs was answered.
    case "autonomy":
    case "synced":
    case "disconnected":
    case "delta":
    case "hosts":
    case "thread":
    case "chat":
    case "chats_page":
    // This client sets no model of its own (rules 904 and 905), asks for no run now (client protocol, rule 132; it does not say `routine_run_end` either), for no page of your Sylo's record (rule 167), for no messages around one
    // (rule 388), for no search (rule 509) and for no greeting (rule 219), so no answer to any of them comes.
    case "model_settings":
    case "model_op":
    case "model_link":
    case "routine_run":
    case "routine_run_end":
    case "routine_set":
    case "diagnostics":
    case "messages_around":
    case "search":
    case "sparks":
    case "picture":
    case "pictures":
    // nor does it open a temporary chat (rule 1127), so no reply or loss of one comes
    case "ghost_reply":
    case "ghost_lost":
    case "greeting":
    case "bundles":
    case "bundle_data":
    case "app_result":
    case "app_grants":
    case "pod_logins":
    case "app_secrets":
    case "pod_login_copy":
    case "app_routines":
    case "builtin_skills":
    case "uncensored":
    case "app_activity":
    // Nor does it record: it sends no take and asks for no clip, and a take or a clip it never sent has no answer to tell.
    case "voice_not_sent":
    case "voice_refused":
    case "voice_text":
    case "voice_clip":
    case "voice_clip_missing":
    // Nor does it speak the minor of the guided start (rules 284 to 296), whose cards a terminal can't tap: no marker and no answer come.
    case "onboarding":
    case "onboarding_answer":
    // Connected accounts need a device's own keys and a browser: this client speaks no minor that carries them.
    case "intent_request":
    case "account_consent":
    case "account_result":
    case "account_not_sent":
    case "permissions_result":
    case "permissions_not_sent":
    case "connectors":
    case "connections_held":
    // The person's files are the app's (rules 767 to 780): this client lists, keeps and deletes none, so none is answered or read here.
    case "files_page":
    case "file":
    case "file_gone":
    case "folder":
    case "folder_gone":
    case "files_result":
    case "file_put_ack":
    case "usage":
    case "file_body":
    // The person's pages print when they ask for them (/pages, /page), not as they move.
    case "pages":
    case "page":
    // The same for the sources facts cite (rules 359 to 379): this client sends neither a list nor a read of them.
    case "sources":
    case "source":
    case "source_view":
    case "page_article":
    case "page_shown":
    case "page_result":
    // A receipt is the app's to draw under the reply; here the page shows in /pages.
    case "page_receipt":
    // The same cards, told again in a sync (rules 860 to 866).
    case "receipt":
    // The sticker book is the app's to show and celebrate (client protocol, rules 238 to 249): this client sends neither of its ops.
    case "stickers":
    case "sticker_result":
    // This client pastes nothing as a source (rules 447 to 469), so no part of one is answered here.
    case "source_import_result":
    // The to-do list is the app's to draw (client protocol, rules 347 to 358): this client sends no op of it.
    case "todos":
    case "reminders":
    // A still of a browser task is the app's to draw (client protocol, rules 867 to 872): this client sends no `thumbs` and opens none.
    case "thumb":
    case "still":
    case "still_none":
    case "todo_result":
    // The feed is the app's to draw (client protocol, rules 326 to 336): this client sends no op of it.
    case "feed":
    case "feed_result":
    case "feed_media":
    case "ideas":
    case "idea_result":
    // Your Sylo's journal is the app's to draw (client protocol, rules 312 to 325): this client reads none of it.
    case "journal":
    case "journal_entry":
    case "journal_summary":
    case "journal_page":
    case "journal_items":
    case "journal_period":
    case "journal_changed":
    case "journal_result":
    case "browser_tasks":
    case "activity_page":
    case "client_log_page":
    // The documents your Sylo writes are the app's to draw (client protocol, rules 427 to 446): this client reads none of them.
    case "artifact":
    case "artifact_gone":
    case "artifacts_page":
    case "artifact_body":
    case "artifact_result":
    // Pictures and files are the app's (rules 546 to 575): this client brings none in, so none is answered or read here.
    case "attach_result":
    case "attach_body":
    // Watching a browser task is the app's (rules 337 to 346): this client asks for no view, so none is offered or ends here.
    case "view":
    case "view_end":
    // Signing in from a device is the app's (rules 591 to 600): this client holds no vault, so it seals and answers nothing.
    case "signin":
    case "signin_gone":
    case "signin_sent":
    case "signin_mail":
    case "signin_mail_sent":
    case "signin_released":
    // Paying from the card store is a phone's (rules 655 to 664): this client holds no card, so it approves and sends nothing.
    case "pay":
    case "pay_gone":
    case "pay_request":
    case "pay_refused":
    case "pay_stop":
    case "pay_sent":
    case "pay_waiting":
    case "pay_waiting_gone":
    // Phone calls are the app's (rules 697 to 724): this client shows a call from your Sylo's messages about it.
    case "call":
    case "call_gone":
    case "call_op":
    case "call_listen":
    case "call_listen_end":
    case "calls_page":
    case "call_record":
    case "call_settings":
    case "voice_clone":
    case "envelope":
    case "call_kept_op":
    // What your Sylo learned about working with the person is read and forgotten on the app (rules 815 to 818).
    case "know_how":
    // The person's apps, saved skills and soul are arranged on the app (rules 836 to 842).
    case "apps":
    // The person's display preferences are shown by the app (rule 1000); this client draws none.
    case "prefs":
    // The person's details are read and changed in the app's Settings (rules 827 to 835).
    case "details":
    // A pre-approval is set, renewed and dismissed on a phone (rules 801 to 805); this client only says what goes out under one.
    case "preapproval_result":
    case "preapprovals":
    case "preapproval_not_sent":
    // Your Sylo's requests to change the vault or the level are answered on a phone, after its own check (rules 819 to 824).
    case "vault_request":
      return [];
    case "held":
      return note(heldText(event.held.state));
    // This client is a device, never a browser's companion (rules 250 to 255), and names no device it lists (rule 256).
    case "challenge":
    case "companion_refused":
    case "companion_end":
    case "devices":
      return [];
    case "device_removed":
      return [paint("yellow", "! another of your devices removed this one from your account: it connects no more")];
    // Locked is a device's own: the terminal client has no check to open it with, so these are not shown.
    case "locked_page":
    case "lock_pw_result":
    case "lock_open_request":
    case "lock_put_request":
      return [];
    // The Hub is read by the app, never the terminal client (rule 1110): these answers are not shown.
    case "hub_state":
    case "hub_data":
      return [];
    // Adding an MCP server is a device's tap (rules 1148 to 1151): the terminal client never asks, so it is never answered.
    case "custom_proposed":
    case "custom_consent":
      return [];
    // A recipe for the picture behind the app is the app's own ask (rule 1116): the terminal client never asks, so it is never answered one.
    case "look_recipe":
      return [];
    // The terminal client is pinned to no server of a person's own, so it opens no proven connection and is never told one wasn't proven (rule 1169).
    case "server_unproven":
      return [];
  }
}

/** What an action held under a pre-approval is doing (rule 806). */
function heldText(state: "holding" | "cancelled" | "sent" | "stopped"): string {
  switch (state) {
    case "holding":
      return "an action your pre-approval covers goes out in 20 s; cancel it on your phone";
    case "sent":
      return "pre-approved: it went out";
    case "cancelled":
      return "cancelled: nothing was sent";
    case "stopped":
      return "stopped: nothing was sent";
  }
}

/** Lines that start with `!` in yellow, the rest dim. */
function painted(lines: readonly string[], paint: Paint): string[] {
  return lines.map((line) => paint(line.startsWith("!") ? "yellow" : "dim", line));
}

/** The terminal client shows approval cards it can't answer: an approval is signed in the app, from the card's own words. */
function approvalLines(event: Extract<ChatEvent, { readonly kind: "approval" | "approval_refused" }>, paint: Paint): string[] {
  if (event.kind === "approval_refused") {
    return [paint("yellow", `! your Sylo refused an approval of card ${event.cardId} (${event.code})`)];
  }
  const { card } = event;
  const line =
    card.state === "open"
      ? `your Sylo asks for an approval (card ${card.cardId}): answer it in the app`
      : `card ${card.cardId}: ${card.state}${card.outcome === undefined ? "" : `, ${card.outcome}`}`;
  return [paint("dim", `· ${line}`)];
}

/** The terminal client shows routine cards it can't sign: a routine is signed in the app, from the card's schedule and scopes. */
function routineLines(event: Extract<ChatEvent, { readonly kind: "routine_card" | "routine_refused" | "routines" }>, paint: Paint): string[] {
  if (event.kind === "routine_refused") {
    return [paint("yellow", `! your Sylo refused a routine intent (${event.code})`)];
  }
  if (event.kind === "routines") {
    const count = event.routines.routines.length;
    return [paint("dim", `· your Sylo keeps ${count} ${count === 1 ? "routine" : "routines"}`)];
  }
  const { card } = event;
  const line =
    card.state === "open" ? `your Sylo asks you to sign a routine (card ${card.cardId}): answer it in the app` : `card ${card.cardId}: ${card.state}`;
  return [paint("dim", `· ${line}`)];
}

// The person's notes (the client protocol, rules 137 to 153): enough to list, add, correct, remove and put back one without the app. What
// these print is the person's own content, on their own terminal.

/** Why a list isn't shown, for each place it can stand without one. */
const WAITING: { readonly [Status in Exclude<NotesView["status"], "ready" | "stale">]: string } = {
  idle: "no notes are listed: /notes lists them",
  offline: "not connected, so no notes are listed",
  unavailable: "this Sylo is an older one that lists no notes here",
  locked: "your Sylo is asleep: the notes come once a device wakes it",
  busy: "your Sylo is busy with notes just now: /notes asks again",
  loading: "the notes are on their way",
};

const AUTHORS: { readonly [Author in ListedNote["by"]]: string } = { sylo: "your Sylo", you: "you", import: "imported" };

/** `#<id> v<version> · <who> · <topic> · about <subjects>: <text>`, a note of several lines indented after its first. */
function noteLine(note: ListedNote, paint: Paint): string {
  const subjects = note.about === undefined ? [] : [`about ${subjectsText(note.about)}`];
  const about = [`v${note.version}`, AUTHORS[note.by], ...(note.topic === undefined ? [] : [printable(note.topic)]), ...subjects].join(" · ");
  return `${paint("bold", `#${note.note}`)} ${paint("dim", about)}: ${printable(note.text).replace(/\n/g, "\n   ")}`;
}

/** Who or what a note is about, the main one first, each with its kind: `Ana (person), Lisbon (place)` (the client protocol, rule 179). */
function subjectsText(about: readonly NoteSubject[]): string {
  return about.map((subject) => `${printable(subject.name)} (${subject.kind})`).join(", ");
}

/** The notes held, newest first, with how many your Sylo keeps and whether older ones are left to list. */
export function notesLines(view: NotesView, paint: Paint): string[] {
  if (view.status !== "ready" && view.status !== "stale") {
    return [paint("dim", `· ${WAITING[view.status]}`)];
  }
  const kept = view.count === undefined ? "" : ` of ${view.count}`;
  const head = view.notes.length === 0 ? "your Sylo keeps no notes" : `${view.notes.length}${kept} notes, newest first`;
  const tail = view.more ? [paint("dim", "· /notes more lists older ones")] : [];
  return [paint("dim", `· ${head}`), ...view.notes.map((note) => noteLine(note, paint)), ...tail];
}

// The person's Mepedia pages (the client protocol, rules 186 to 195): enough to list them and read one's article without the app. What
// these print is the person's own content, on their own terminal; nothing here works anything out of an article.

const PAGES_WAITING: { readonly [Status in Exclude<PagesView["status"], "ready" | "stale">]: string } = {
  idle: "no pages are listed: /pages lists them",
  offline: "not connected, so no pages are listed",
  unavailable: "this Sylo is an older one that lists no pages here",
  locked: "your Sylo is asleep: the pages come once a device wakes it",
  busy: "your Sylo is busy just now: /pages asks again",
  loading: "the pages are on their way",
};

/** The pages held, most recently changed first: `<address> v<version> · <who> · <bytes> · <title>`, each with its id to read it by. */
export function pagesLines(view: PagesView, paint: Paint): string[] {
  if (view.status !== "ready" && view.status !== "stale") {
    return [paint("dim", `· ${PAGES_WAITING[view.status]}`)];
  }
  const kept = view.count === undefined ? "" : ` of ${view.count}`;
  const head = view.pages.length === 0 ? "your Sylo keeps no pages" : `${view.pages.length}${kept} pages, most recently changed first`;
  const tail = view.more ? [paint("dim", "· /pages more lists the ones after these")] : [];
  const lines = view.pages.map(
    (page) =>
      `${paint("bold", page.address)} ${paint("dim", `v${page.version} · ${AUTHORS[page.by]} · ${bytesText(page.size)} · ${page.page}`)}: ${printable(page.title)}`,
  );
  return [paint("dim", `· ${head}`), ...lines, ...tail];
}

/** One page's article, whole, as your Sylo keeps it: a line saying which page it is, then the article as written, indented. */
export function articleLines(read: PageRead, paint: Paint): string[] {
  const counts = [
    `v${read.version}`,
    AUTHORS[read.by],
    ...(read.pins === 0 ? [] : [`${read.pins} pinned`]),
    ...(read.conflicts === 0 ? [] : [`${read.conflicts} held`]),
  ];
  const head = `${paint("bold", read.address)} ${paint("dim", counts.join(" · "))}: ${printable(read.title)}`;
  const body =
    read.article === ""
      ? [paint("dim", `${INDENT}(no article)`)]
      : printable(read.article)
          .split("\n")
          .map((line) => `${INDENT}${line}`);
  return [head, ...body];
}

/** Why a page asked for wasn't printed. */
export function articleRefusedLines(outcome: "refused" | "offline" | "unavailable", code: string | undefined, paint: Paint): string[] {
  if (outcome === "offline") {
    return [paint("yellow", "! not connected, so the page wasn't read")];
  }
  if (outcome === "unavailable") {
    return [paint("yellow", "! this Sylo is an older one that has no pages")];
  }
  return [paint("yellow", code === "gone" ? "! your Sylo keeps no such page" : `! your Sylo didn't read the page (${code ?? "refused"})`)];
}

function bytesText(size: number): string {
  return size < 1024 ? `${size} B` : `${Math.round(size / 102.4) / 10} KiB`;
}

const CAUSES = {
  device: "a device",
  turn: "your Sylo",
  run: "your Sylo, in the background",
  import: "your Sylo, reading a paste",
  sweep: "your Sylo, noticing in passing",
} as const;

/** What a removal for good took (the client protocol, rules 145 and 175): an import's notes, or every note up to an id; nothing for any other change. */
function removedLines(removed: RemovedNotes | undefined, paint: Paint): string[] {
  if (removed === undefined) {
    return [];
  }
  const took = "batch" in removed ? `the notes of import ${removed.batch} were` : `every note up to #${removed.through} was`;
  return [paint("dim", `· ${took} removed for good`)];
}

/** Who made a change, with the turn it was made in where your Sylo names it: the turn its reply names too (rule 172). */
function madeBy(frame: NoteFrame): string | undefined {
  if (frame.cause === undefined) {
    return undefined;
  }
  return frame.turn === undefined ? CAUSES[frame.cause] : `${CAUSES[frame.cause]}, in turn ${frame.turn}`;
}

/** A change as it happened: who made it, and the note as it is now. The words before your Sylo's own change are shown once, here. */
export function noteLines(frame: NoteFrame, paint: Paint): string[] {
  const kept = keptNoteOf(frame);
  const who = madeBy(frame);
  const was =
    frame.was === undefined
      ? []
      : [
          paint("dim", `   it said: ${printable(frame.was.text).replace(/\n/g, "\n   ")}`),
          ...(frame.was.about === undefined ? [] : [paint("dim", `   it was about: ${subjectsText(frame.was.about)}`)]),
        ];
  if (kept === undefined) {
    return [paint("dim", `· note #${frame.note} was removed by ${who ?? "your Sylo"}; /note restore ${frame.note} puts it back for ten minutes`), ...was];
  }
  const head = who === undefined ? `note #${kept.note} as it is now` : `note #${kept.note}, from ${who}`;
  return [paint("dim", `· ${head}`), noteLine(kept, paint), ...was];
}

const REFUSALS: Readonly<Record<string, string>> = {
  changed: "the note changed meanwhile: it is shown above as it is now",
  gone: "the note is removed, or can no longer be put back",
  full: "your Sylo keeps as many notes as it can",
  empty: "there are no words in it",
  busy: "your Sylo is busy with notes just now: try again in a minute",
  stale: "that note is of a list your Sylo no longer has: /notes lists again",
};

/** What became of an op this client made. */
export function noteResultLines(result: NoteOpResult, paint: Paint): string[] {
  switch (result.outcome) {
    case "done": {
      const named = result.notes === undefined ? `${result.count ?? 0} removed` : result.notes.map((id) => `#${id}`).join(", ") || "nothing to do";
      const skipped = result.same === undefined || result.same === 0 ? "" : `, ${result.same} already there`;
      return [paint("dim", `· done: ${named}${skipped}`)];
    }
    case "refused":
      return [paint("yellow", `! not done: ${REFUSALS[result.code ?? ""] ?? `your Sylo refused it (${result.code})`}`)];
    case "offline":
      return [paint("yellow", "! not sent: not connected to a Sylo that takes notes, or no notes are listed yet (/notes)")];
    case "unknown":
      return [paint("yellow", "! no answer came, so the change may or may not have been made: /notes shows")];
  }
}

const KEEPING_REFUSALS: Readonly<Record<string, string>> = {
  changed: "the setting changed meanwhile: /keeping shows it as it is now",
  stale: "the setting was read again from where your Sylo keeps it apart, so this change no longer names it: /keeping shows it as it is now",
  busy: "your Sylo is busy with the setting just now: try again in a minute",
};

/** What became of a change of the setting this client made. */
export function keepingResultLines(result: KeepingSetResult, paint: Paint): string[] {
  switch (result.outcome) {
    case "done":
      return [paint("dim", "· done: the setting is as you asked, on every device; /keeping shows it")];
    case "refused":
      return [paint("yellow", `! not done: ${KEEPING_REFUSALS[result.code ?? ""] ?? `your Sylo refused it (${result.code})`}`)];
    case "offline":
      return [paint("yellow", "! not sent: not connected to a Sylo that takes the setting")];
    case "unknown":
      return [paint("yellow", "! no answer came, so the setting may or may not have changed: /keeping shows")];
  }
}

export function messageLines(message: MessageFrame, paint: Paint): string[] {
  const [first = "", ...rest] = printable(message.text).split("\n");
  const head = `${paint("dim", `#${message.seq}${turnOf(message)}`)} ${paint("bold", speaker(message))}`;
  const attached =
    message.from === "person"
      ? (message.attachments ?? []).map((each) => `${INDENT}${paint("dim", `[${each.kind === "image" ? "photo" : "file"}: ${printable(each.name)}]`)}`)
      : [];
  return [`${head} ${first}`, ...rest.map((line) => `${INDENT}${line}`), ...attached];
}

/** The turn that wrote one of your Sylo's messages, where it says: what a line about a note it changed names too (rule 172). */
function turnOf(message: MessageFrame): string {
  return message.from === "sylo" && message.turn !== undefined ? ` · turn ${message.turn}` : "";
}

/** How your Sylo's messages stream: laid out as `messageLines` lays out a committed one, whose seq comes at the end instead. */
export function streamStyle(paint: Paint): StreamStyle {
  const head = paint("bold", "your Sylo:");
  return { head: `${head} `, continued: `${head} ${paint("dim", "…")}`, indent: INDENT };
}

/** What ends a message once it streamed in full and was committed: its seq, and the run it reports on. */
export function streamTail(message: MessageFrame, paint: Paint): string {
  return ` ${paint("dim", `#${message.seq}${message.runId === undefined ? "" : ` · run ${message.runId}`}${turnOf(message)}`)}`;
}

function speaker(message: MessageFrame): string {
  if (message.from === "sylo") {
    return message.runId === undefined ? "your Sylo:" : `your Sylo (run ${message.runId}):`;
  }
  if (message.cardId !== undefined) {
    return "you (card):";
  }
  return message.runId === undefined ? "you:" : `you (to run ${message.runId}):`;
}

export function cardLines(card: CardFrame, paint: Paint): string[] {
  if (card.state === "answered") {
    const chosen = card.options.filter((option) => card.chosen?.includes(option.id)).map((option) => option.label);
    return [paint("dim", printable(`· answered: ${card.title} · ${chosen.join(", ")}`))];
  }
  if (card.state === "closed") {
    return [paint("dim", printable(`· no longer asked: ${card.title}`))];
  }
  const how = card.multiple ? "/card <numbers> picks one or more" : "/card <number> picks one";
  return [
    `${paint("cyan", "?")} ${paint("bold", printable(card.title))} ${paint("dim", `(card ${card.cardId})`)}`,
    ...(card.note === undefined ? [] : [`  ${printable(card.note)}`]),
    ...card.options.map((option, index) => `  ${index + 1}. ${printable(option.label)}`),
    paint("dim", `  ${how}`),
  ];
}

/**
 * The prompt shows your Sylo's presence, which is `sleeping` without a connection (rule 25), and how many of the person's messages wait for an ack:
 * each shows in the thread once it's committed.
 */
export function promptText(session: ChatSession, paint: Paint): string {
  const state = session.isOpen ? (session.presence?.state ?? "idle") : "sleeping";
  const waiting = session.pending.length;
  const pending = waiting === 0 ? "" : paint("dim", ` · ${waiting} ${session.isOpen ? "sending" : "to send"}`);
  return `${paint(state === "needs-you" ? "yellow" : "dim", state)}${pending} › `;
}

export interface Target {
  readonly host: string;
  readonly user: string;
  /** Where the token came from: a file and a user id, or the environment variable. Never the token. */
  readonly tokenSource: string;
}

export function statusLines(status: ConnectionStatus, target: Target, paint: Paint): string[] {
  switch (status.kind) {
    case "connecting":
      return status.attempt === 1 ? [paint("dim", `· connecting to ${target.host} as ${target.user}`)] : [];
    case "retrying":
      return [paint("dim", `· ${closeReason(status, target.host)}; trying again in ${(status.delayMs / 1000).toFixed(1)}s`)];
    case "refused":
      return [
        paint(
          "red",
          status.httpStatus === 401
            ? `! ${target.host} refused ${target.tokenSource} (HTTP 401)`
            : `! ${target.host} refused the connection (HTTP ${status.httpStatus})`,
        ),
      ];
    case "wrong_protocol":
      return [paint("red", `! ${target.host} isn't your Sylo's edge: it didn't answer with the sylo protocol`)];
  }
}

function closeReason(status: Extract<ConnectionStatus, { kind: "retrying" }>, host: string): string {
  if (!status.wasOpened) {
    if (status.httpStatus === undefined) {
      return `couldn't reach ${host}`;
    }
    return status.httpStatus === 101 ? "the connection failed" : `${host} answered HTTP ${status.httpStatus}`;
  }
  switch (status.closeCode) {
    case 1000:
      return "the connection closed";
    case 1001:
      return "your Sylo restarted";
    case 1002:
      return "your Sylo refused a frame and closed the connection";
    case 1008:
      return "your Sylo closed the connection (a limit, or an expired session)";
    case 1006:
      return "the connection dropped";
    default:
      return `the connection closed (${status.closeCode})`;
  }
}

export const HELP_LINES: readonly string[] = [
  "Type to send, any time, even while your Sylo replies.",
  "  /stop [run]          stop the reply, or one run",
  "  /steer [run] <text>  steer a run (the latest without a run id)",
  "  /card [card] <n...>  answer a card with its option numbers",
  "  /notes [more]        list your Sylo's notes about you, newest first",
  "  /note add <text>     add a note; also: edit <id> <text>, topic <id> [topic], remove <id...>, restore <id>",
  "  /keeping             show what your Sylo keeps; also: remember on|off, say on|off, leave <topic>, allow <topic>",
  "  /pages [more]        list your Mepedia pages, most recently changed first",
  "  /page <id|address>   print one page's article, as your Sylo keeps it",
  "  /autonomy [level]    show your Sylo's autonomy level, or set it: conservative, proactive or transcendence",
  "  /confirm <card> yes|no  answer a confirm card your Sylo asks before it acts",
  "  /quit                leave (Ctrl+C or Ctrl+D too)",
  "  //text               send text that starts with /",
];

/** The person's reaction as your Sylo keeps it, whichever of their devices set it. */
function reactionLine(reaction: KeptReactionFrame): string {
  return reaction.emoji === undefined ? `your reaction on #${reaction.seq} was taken back` : `you reacted ${printable(reaction.emoji)} to #${reaction.seq}`;
}

/** Your Sylo's own reaction to one of the person's messages, never said as theirs. */
function syloReactionLine(reaction: SyloReactionFrame): string {
  return reaction.emoji === undefined
    ? `your Sylo took its reaction to #${reaction.seq} back`
    : `your Sylo reacted ${printable(reaction.emoji)} to #${reaction.seq}`;
}

/** The most code points of a step's call or result a replay prints. */
const DETAIL_POINTS = 160;

/** What an ended run did, step by step: each step's label and state, and the call and the masked result a task's step kept (rules 322 and 849). */
function runDetailLines(detail: Extract<ChatEvent, { kind: "run_detail" }>["detail"], note: (text: string) => string[]): string[] {
  const cut = (text: string): string => printable(Array.from(text).slice(0, DETAIL_POINTS).join(""));
  const lines = detail.steps.flatMap((step) => [
    `  ${step.state}: ${printable(step.label)}`,
    ...(step.call === undefined ? [] : [`    call: ${cut(step.call)}`]),
    ...(step.result === undefined ? [] : [`    result: ${cut(step.result)}`]),
  ]);
  return [`steps of ${printable(detail.title)}${detail.earlier === true ? " (the latest)" : ""}`, ...lines].flatMap(note);
}

/** A step as it starts, and again only if it failed: a finished step is said by the reply it led to. */
function stepLines(state: "running" | "done" | "failed", label: string, note: (text: string) => string[], code?: string): string[] {
  if (state === "running") {
    return note(label);
  }
  return state === "failed" ? note(`${label}: that didn't work${code === undefined ? "" : ` (${printable(code)})`}`) : [];
}
