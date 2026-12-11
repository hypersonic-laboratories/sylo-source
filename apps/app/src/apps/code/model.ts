/**
 * Remote's pure part: what a session is, how its state reads, how the host's lines become the rows of a thread, and the words for each. Nothing here
 * touches the screen or the network, so the order and the words are tested (model.test.ts).
 *
 * A session is a coding run your Sylo started on a host (a `run`, `r` and 16 hex digits) or one you started yourself at the computer (a `session`, a
 * UUID); the wire says which (client protocol, rule 844). The host's lines are its own short words (device-host spec, rule 45); `foldLines` reads them
 * with the session's harness and groups the tool calls into the quiet "N steps" row Sylo RS draws, so a thread is the words, not the work.
 */
import { plural, t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { ATTACHED_ALONE, withoutSenderTag } from "@sylo/protocol/client/remote-said";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { type PictureGallery, TRANSCRIPT_ID } from "@/features/chat/attachments/picture-source";
import { NEEDS_YOU, OFFLINE, READY } from "@/features/chat/name-pill";
import { WORKING_ON_IT } from "@/features/chat/turn-status";

import { type HarnessId, harnessOf, type Model, type Piece } from "./harness";
import { type Elsewhere, type ElsewhereProgram, elsewhereOf, type HostRemote, programWords } from "./readiness";
import type { RowState, RowTo } from "./send-row";

type SessionsFrame = Extract<ServerFrame, { type: "remote_sessions" }>;
type WireSession = SessionsFrame["sessions"][number];

/** How a coding session stands (client protocol, rule 844). */
export type CodeState = WireSession["state"];

/** A session as Remote holds it: the wire's entry, plus the harness that runs it (Claude Code until the host says otherwise). */
export interface Session {
  /** The run's id or the session's UUID: the one name a route and a read use. */
  readonly key: string;
  readonly hostId: string;
  /** Set for a run your Sylo started; absent for a session you started yourself. */
  readonly run: string | undefined;
  readonly session: string | undefined;
  /** The session of yours that this run carries on: its earlier conversation is what the run's own lines continue (client protocol, rule 844). */
  readonly resumes?: string | undefined;
  /** `false` for a session of yours that the computer lists and does not read: Remote is off there, or its folder is one the computer does not share (client protocol, rule 844). */
  readonly readable?: false | undefined;
  /** With `readable: false`: the place macOS guards that the session's folder is in, which Sylo on that computer may not read without Full Disk Access. */
  readonly access?: Access | undefined;
  /** Another program on that computer is writing this session now (capability `remote_elsewhere`): its thread is read-only here until that run ends. */
  readonly elsewhere?: Elsewhere | undefined;
  /** The records of one session id that this row stands for, owner first (`recordKey`): set only where more than one computer lists the session. Never from the wire. */
  readonly records?: readonly string[];
  /** Words may be sent though another program writes it (capability `remote_deliver`): the computer hands them to that program. Read-only here is `elsewhere` without this. */
  readonly deliver?: true | undefined;
  /** The program that owns it takes a release (capability `remote_move`): a move here is offered for it, and a copy for one that does not. */
  readonly release?: true | undefined;
  /** A copy of a session another program on the computer is still running (or the pending row of one, ./copies.ts): where it was continued from, for its subtitle. Set by the store, never by the wire. */
  readonly continued?: Continued | undefined;
  readonly folder: string;
  readonly title: string;
  readonly state: CodeState;
  /** When it last did anything (ms). */
  readonly at: number;
  readonly harness: HarnessId;
}

/** What a copy of a live session says of its original: the program it runs in and the computer's name. */
export interface Continued {
  readonly program: ElsewhereProgram | undefined;
  readonly computer: string;
}

/** The places macOS guards that a session's folder can be in (device-host spec: `folder_access`). */
export const ACCESS_PLACES = ["desktop", "documents", "downloads", "icloud"] as const;
export type Access = (typeof ACCESS_PLACES)[number];

/** The place a wire member names, or none: read from the decoded frame as it stands (a connection without `remote_machine` never carries it). */
export function accessOf(value: unknown): Access | undefined {
  return ACCESS_PLACES.find((place) => place === value);
}

export function sessionOf(wire: WireSession, harness: HarnessId = "claude"): Session {
  // `access` is the wire's optional member of a session that is not readable (remote_machine); read defensively until the protocol types carry it
  const access = wire.readable === false ? accessOf((wire as { readonly access?: unknown }).access) : undefined;
  // `elsewhere` is the wire's optional member of a session another program is writing (remote_elsewhere); read defensively until the protocol types carry it
  const elsewhere = elsewhereOf((wire as { readonly elsewhere?: unknown }).elsewhere);
  return {
    key: wire.run ?? wire.session ?? "",
    hostId: wire.hostId,
    run: wire.run,
    session: wire.session,
    resumes: wire.resumes,
    ...(wire.readable === false ? { readable: false as const } : {}),
    ...(access === undefined ? {} : { access }),
    ...(elsewhere === undefined ? {} : { elsewhere }),
    ...(wire.deliver === true ? { deliver: true as const } : {}),
    ...(wire.release === true ? { release: true as const } : {}),
    folder: wire.folder,
    title: wire.title,
    state: wire.state,
    at: wire.at,
    harness,
  };
}

/** A computer that runs sessions: a linked Mac and how it stands. */
export interface Host {
  readonly id: string;
  readonly label: string;
  /** `label` is the fallback word ("Your Mac"), not a name the computer gave: it is never kept as one (./listKept.ts). */
  readonly unnamed?: true | undefined;
  readonly online: boolean;
  /** The programs it has. Whether one can run is `readinessOf`'s to say (./readiness.ts), never read from here. */
  readonly harnesses: readonly { readonly id: HarnessId }[];
  /** The computer lists the session-first start (capability `code_session_first`): absent, it is an older Sylo and the app says to update it. */
  readonly first?: true | undefined;
  /** The id the computer's Mac keeps for itself (client protocol rule 825): how this window knows a listed computer is the Mac it runs on. */
  readonly machine?: string | undefined;
  /** Linked and up, and the last list could not hear from it (your Sylo's `away`): its sessions stay, marked, until it answers (./presence.ts). Never set for an offline computer: `online` says that. */
  readonly away?: "no_answer" | undefined;
  /** Drawn from the kept list before the first hosts frame: whether it is on is not known yet, so nothing says it is off (./presence.ts). */
  readonly unheard?: true | undefined;
  /** Offline with its own word that it is going to sleep (hosts frame `away: "asleep"`, capability `remote_readiness`). Only read for an offline computer. */
  readonly asleep?: true | undefined;
  /** When it was last heard from (ms), for an offline computer. */
  readonly since?: number | undefined;
  /** How the computer says it stands (hosts frame `remote`, capability `remote_readiness`); absent from an older Sylo. Only `readinessOf` reads it. */
  readonly remote?: HostRemote | undefined;
}

/** How long a computer that was up and whose link dropped still takes a new session's first message: it waits in the outbox and goes when the computer is back. */
export const START_HELD_MS = 5 * 60_000;

/**
 * Whether a new session may be started on a computer now: it is up, or its link dropped a short while ago (not asleep, not gone): the first message is kept on this
 * device and goes when the link is back, so a busy or redialing computer never closes the composer or empties the folder list.
 */
export function takesStart(host: Pick<Host, "online" | "unheard" | "asleep" | "since">, now: number): boolean {
  if (host.online || host.unheard === true) return true;
  return host.asleep !== true && host.since !== undefined && now - host.since < START_HELD_MS;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The list

/** Whether a session waits on the person: a question before a tool, or a question only the computer can answer. */
export function needsYou(state: CodeState): boolean {
  return state === "asking" || state === "needs_computer";
}

/**
 * What the list shows: a session that a run carries on is that run now, so the ended session is folded into it instead of standing beside it as a
 * second copy of one conversation. A session another program still runs is never folded: its copy is made while it goes on, and it stays in the list, read only.
 */
export function folded(sessions: readonly Session[]): Session[] {
  const carried = new Set(sessions.flatMap((s) => (s.resumes === undefined ? [] : [s.resumes])));
  return oneRowEach(sessions.filter((s) => s.session === undefined || !carried.has(s.session) || s.elsewhere !== undefined));
}

/** What identifies one host's record of a session or run: `Session.key` is the route's id and names no host, so two computers listing one session id share it. */
export const recordKey = (s: Pick<Session, "hostId" | "run" | "session" | "key">): string => `${s.hostId}:${s.run ?? s.session ?? s.key}`;

/** How near a record is to the program that owns the session: the run that carries it, then the one another program of Sylo writes, then a readable one, then the rest. */
export const ownerRank = (s: Session): number => (s.run !== undefined ? 0 : s.elsewhere !== undefined ? 1 : s.readable !== false ? 2 : 3);

/**
 * One session never draws two rows in one list: records of one session id on different computers are one row, the owner's first, which names every record it stands for
 * (`records`). Where one id is listed once the list is returned as it came.
 */
function oneRowEach(sessions: Session[]): Session[] {
  const groups = new Map<string, Session[]>();
  for (const s of sessions) {
    if (s.session !== undefined) groups.set(s.session, [...(groups.get(s.session) ?? []), s]);
  }
  const owners = new Map<Session, Session>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const owner = group.reduce((best, s) => (ownerRank(s) < ownerRank(best) ? s : best));
    owners.set(owner, { ...owner, records: [owner, ...group.filter((s) => s !== owner)].map(recordKey) });
  }
  if (owners.size === 0) return sessions;
  return sessions.flatMap((s) => {
    const group = s.session === undefined ? undefined : groups.get(s.session);
    if (group === undefined || group.length < 2) return [s];
    return owners.has(s) ? [owners.get(s) as Session] : [];
  });
}

/**
 * When a session last did anything, as the list reads it. A session that is working is active this moment: the computer's `at` for it is when its status
 * last changed, which for one that has worked for hours is long ago (and its row read "Yesterday" under the ones that finished an hour ago).
 */
export function activeAt(session: Pick<Session, "state" | "at">, now: number): number {
  return session.state === "working" ? Math.max(session.at, now) : session.at;
}

/**
 * Newest first, as Sylo RS lists them: only a session that waits on the person (a question holds a program up) stands above the rest. Working is no rank,
 * since a working session's time moves with every tool call and its row would bubble up and fall back under the pointer.
 */
export function inOrder(sessions: readonly Session[]): Session[] {
  const rank = (s: Session) => (needsYou(s.state) ? 1 : 0);
  return [...sessions].sort((a, b) => rank(b) - rank(a) || b.at - a.at);
}

export interface Section {
  readonly hostId: string;
  /** "On Bison · last 7 days", or "Bison is idle". */
  readonly title: string;
  readonly offline: boolean;
  readonly sessions: readonly Session[];
}

/** One section a host: its label, or a plain "Your Mac" when it has none. Hosts with sessions only, but a host that is online with none is kept so the empty line has a place. */
export function sectionsOf(sessions: readonly Session[], hosts: readonly Host[]): Section[] {
  const out: Section[] = [];
  const shown = folded(sessions);
  for (const host of hosts) {
    const mine = inOrder(shown.filter((s) => s.hostId === host.id));
    if (mine.length === 0) continue;
    const label = host.label;
    out.push({ hostId: host.id, title: host.online ? t`On ${label} · last 7 days` : t`${label} is idle`, offline: !host.online, sessions: mine });
  }
  return out;
}

/**
 * The sessions the person put away (by key, with when), split from the rest. A session that waits on the person stays in the list however it was put
 * away: archiving hides what is finished with, never a question that is holding a program up.
 */
export function partitionArchived(
  sessions: readonly Session[],
  archived: Readonly<Record<string, number>>,
): { readonly listed: Session[]; readonly archived: Session[] } {
  const listed: Session[] = [];
  const away: Session[] = [];
  for (const session of sessions) (archived[session.key] !== undefined && !needsYou(session.state) ? away : listed).push(session);
  return { listed, archived: away.sort((a, b) => b.at - a.at) };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Remote on a computer

/**
 * Remote is one switch for a whole computer, set on that computer (device-host spec: `remote`). A computer where it is off lists its sessions and reads
 * none, and lists no folders. This is the line for it, wherever it is said: the top of Remote, the picker and a session that is opened.
 */
export function codeOffParts(host: string, here = false): { readonly title: string; readonly line: string } {
  return {
    title: t`Code is off on ${host}`,
    // on the Mac itself the switch is on the screen: it is not sent to a Mac it is already on
    line: here
      ? t`To turn it on, use the switch below. You do this once on each computer.`
      : t`To turn it on, open Sylo on ${host} and turn on Code. You do this once on each computer.`,
  };
}

export function codeOffWords(host: string): string {
  const { title, line } = codeOffParts(host);
  return t`${title}. ${line}`;
}

/** The short form of the same, for a row's own line and a header. */
export function codeOffStatus(host: string): string {
  return t`On ${host}`;
}

/** The place word for a guarded place. */
export function accessPlace(place: Access): string {
  switch (place) {
    case "desktop":
      return t`Desktop`;
    case "documents":
      return t`Documents`;
    case "downloads":
      return t`Downloads`;
    case "icloud":
      return t`iCloud Drive`;
  }
}

/** What to do when a session's folder is in a place macOS guards: Sylo on that computer needs Full Disk Access to read there, which only that computer can give. */
export function accessWords(place: Access, host: string): string {
  const where = accessPlace(place);
  return t`Sessions in ${where} need Full Disk Access for Sylo on ${host}: System Settings > Privacy & Security > Full Disk Access.`;
}

/** A session the computer lists and does not read, with no reason it gives: its folder is not one that computer shares with Remote. */
export function notSharedWords(host: string): string {
  return t`${host} doesn’t share this session with Code.`;
}

/** The picker's line for a computer that is on and has no folder to offer yet. */
export function noFoldersWords(host: string): string {
  return t`No folders on ${host} yet. Type a folder in your home folder, like ~/Developer/app.`;
}

/** The computers once each: two entries that carry the same machine id are one Mac (listed twice, as by an old link of it), and only the first is kept. */
export function distinctHosts<T extends Host>(hosts: readonly T[]): T[] {
  const seen = new Set<string>();
  return hosts.filter((h) => {
    if (h.machine === undefined) return true;
    if (seen.has(h.machine)) return false;
    seen.add(h.machine);
    return true;
  });
}

/** The picker's line for a computer that is on and has not answered in a few seconds. */
export function didntAnswerWords(host: string): string {
  return t`${host} didn't answer yet.`;
}

/**
 * Whether a computer has Remote off, from what Remote knows of it: its own word when it said so (`off`), and for a computer that cannot say it (an older
 * Sylo on the connection) the shape an off computer has, which is a list of sessions that none can be read and no folder to start in.
 */
export function isOff(
  known: { readonly off?: boolean; readonly from: "host" | "recent"; readonly folders: readonly unknown[] } | "loading" | undefined,
  sessions: readonly Pick<Session, "hostId" | "readable" | "access">[],
  hostId: string,
): boolean {
  if (known === undefined || known === "loading") return false;
  if (known.off === true) return true;
  if (known.from !== "host" || known.folders.length > 0) return false;
  const mine = sessions.filter((s) => s.hostId === hostId);
  return mine.length > 0 && mine.every((s) => s.readable === false && s.access === undefined);
}

/** What a row says in place of its state for a session the computer lists and does not read. */
export function unreadableStatus(session: Pick<Session, "access">, off: boolean, host: string): string {
  if (off) return codeOffStatus(host);
  return session.access === undefined ? t`Not shared` : t`Needs access`;
}

/** What a session that is not read says on its screen: the title and the line (the same line, wherever it is). */
export function unreadableWords(session: Pick<Session, "access">, off: boolean, host: string, here = false): { readonly title: string; readonly line: string } {
  if (off) return codeOffParts(host, here);
  if (session.access !== undefined) return { title: t`Needs Full Disk Access`, line: accessWords(session.access, host) };
  return { title: t`Not shared`, line: notSharedWords(host) };
}

/** The words a row says about its state, and whether the line is the amber one. */
export function stateWords(state: CodeState): { readonly line: string; readonly tone: "work" | "needs" | "quiet" | "plain" } {
  switch (state) {
    case "working":
      return { line: t`Working`, tone: "work" };
    case "waiting":
      return { line: t`Done`, tone: "quiet" };
    case "asking":
      return { line: t`Needs you`, tone: "needs" };
    case "needs_computer":
      return { line: t`Needs you at your Mac`, tone: "needs" };
    case "ended":
      return { line: t`Done`, tone: "quiet" };
    case "offline":
      return { line: t`Mac idle`, tone: "quiet" };
  }
}

/** How long ago, in the short form a list row uses: "now", "3m", "2h", "Yesterday", "Mon". */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return t`now`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t`${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t`${hours}h`;
  const days = Math.round(hours / 24);
  if (days === 1) return t`Yesterday`;
  if (days < 7) return t`${days}d`;
  const weeks = Math.round(days / 7);
  return t`${weeks}w`;
}

/** The folder's last segment, for a title: "~/Developer/sylo-cloud" is "sylo-cloud". */
export function folderName(folder: string): string {
  if (folder === "~") return t`Home`;
  return folder.split("/").pop() ?? folder;
}

/** Whether a session's reply is new to the person: it finished a turn after they last opened it. */
export function unread(session: Pick<Session, "state" | "at" | "key" | "readable">, seenAt: number | undefined, open: boolean): boolean {
  // a reply in a session that cannot be opened is not one to come back for
  if (open || session.state !== "waiting" || session.readable === false) return false;
  return seenAt === undefined ? false : session.at > seenAt;
}

/** How far a list's time for a session may run past its last activity: your Sylo says a session's time to the minute (a run's is exact). */
export const LIST_TIME_SLACK_MS = 60_000;

/** The time `unread` compares a session's with, from when it was read (./readState.ts): a time said to the minute gets that minute, so a session read to its end is not unread again for the minute the next list rounds up. */
export function readUpTo(session: Pick<Session, "run">, readAt: number | undefined): number | undefined {
  return readAt === undefined ? undefined : readAt + (session.run === undefined ? LIST_TIME_SLACK_MS : 0);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The thread

export interface Step {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly status: "running" | "done" | "failed";
  /** What the tool gave back, cut by the host. */
  readonly result: string;
  /** The pictures it gave back (a tool result that held an image): tiles of the turn, asked of the Mac one by one as they come on screen. */
  readonly pictures?: readonly AttachmentRef[];
  /** The files a `SendUserFile` call handed over: one gallery for each call, its pictures in the tile grid of the turn with the call's caption under them. */
  readonly galleries?: readonly PictureGallery[];
}

/** The mark on words your Sylo sent: the work that asked for them, when the edge says it (client protocol, rule 844 `bySylo`). */
export interface SyloSaid {
  readonly from?: WorkSource;
}

/**
 * When a line of the thread was said, as the computer's own records give it (client protocol, rule 844 `times`, capability `remote_line_times`): `line` is its place
 * in the count a row is keyed by (the thread's `top` plus its index in `lines`; for the conversation a run carries on, `earlierTop` plus its index), `at` the time in
 * ms since 1970. A line whose record says none has no entry.
 */
export interface LineAt {
  readonly line: number;
  readonly at: number;
}

/** The entries of a read's `times` (0: none) for the lines that start at `from` in the count a row is keyed by. */
export function atsOf(times: readonly number[] | undefined, from: number): LineAt[] {
  return (times ?? []).flatMap((at, index) => (at > 0 ? [{ line: from + index, at }] : []));
}

/** A line of the thread that your Sylo sent: `line` is its place in the count a row is keyed by (the thread's `top` plus its index in `lines`). */
export interface SyloMark extends SyloSaid {
  readonly line: number;
}

/**
 * A line of the thread that took words sent from this device (the program wrote them into the transcript when it took them): the line's place in the same
 * count (`line` and the `block` of it), and the send it answers. That row stays the send's own, with its key and its pictures, so the bubble the person saw
 * is the bubble that stays: it does not go and come back, and its picture does not disappear with it.
 */
export interface SentMark {
  readonly line: number;
  readonly block: number;
  readonly id: string;
  readonly attachments?: readonly AttachmentRef[] | undefined;
}

export type ThreadRow =
  | {
      readonly kind: "you";
      readonly key: string;
      readonly text: string;
      readonly delivery: "sent" | "sending" | "failed";
      /** The words went somewhere and what became of them is not known: being checked with the computer (`checking`), or the person is asked to look first (`manual`). Only with `delivery` `sending` or `failed`. */
      readonly doubt?: "checking" | "manual" | "late";
      /** When the words under doubt first went (ms; the state's own `at`, kept with the row): the wait for "Not sent" is counted from it, across reloads. */
      readonly doubtSince?: number;
      /** When the words last went (ms), only with `delivery` `sending` and no doubt: "Still sending." counts from the latest try, not from the first (a Retry starts it again). */
      readonly since?: number;
      /** The pictures and files that went with the words (capability `remote_attach`), as the chat's bubble draws them. */
      readonly attachments?: readonly AttachmentRef[];
      /** Your Sylo sent these words (capability `remote_by_sylo`), and the work that asked when the Sylo says it. Never on words sent from this device. */
      readonly bySylo?: SyloSaid;
      /** The session wrote these words into its transcript: it has taken them into a turn. Not on words still waiting for their line (`Sent`). */
      readonly taken?: true;
      /** The program that owns the session has not taken these words yet (queued behind its turn, or held for the person): no "Delivered" is said under them until its line stands. */
      readonly owner?: "queued" | "held";
      /** The host says what these words are when they are not the person's: the summary a session carries on with (`compaction`) or the takeover prompt of a moved session (`moved`). Never read out of `text`. */
      readonly mark?: "compaction" | "moved";
    }
  | { readonly kind: "says"; readonly key: string; readonly text: string; readonly streaming: boolean }
  | { readonly kind: "steps"; readonly key: string; readonly steps: readonly Step[] }
  | {
      readonly kind: "note";
      readonly key: string;
      readonly text: string;
      readonly tone: "plain" | "danger";
      /** The host says what the note is: a compaction (`compaction`) or a turn the person ended (`ended`). Never read out of `text`. */
      readonly mark?: "compaction" | "ended";
    }
  | { readonly kind: "done"; readonly key: string; readonly ok: boolean; readonly text: string };

/** Words the person sent from this device. The host does not echo a run's words back, so each sits where the transcript stood when it went (`after`). */
export interface Sent {
  readonly id: string;
  readonly text: string;
  /** How many of the host's lines the thread held when it was sent. */
  readonly after: number;
  /** Where these words are going and what became of them (./send-row.ts): the one record of their delivery. */
  readonly to: RowTo;
  readonly state: RowState;
  /** When it was sent (ms), for the time the chat's row keeps. */
  readonly at?: number;
  /** The host's record number of the last line the thread held when these words went (its cursor): a line settles the row only when it is known to come after. 0 or absent: any line. */
  readonly seen?: number;
  /** The model these words went with, kept so that a try again sends the same: the words never go with less than the person picked. */
  readonly change?: { readonly model?: Model };
  /** The pictures and files that went with these words (capability `remote_attach`): their ids are what a try again sends, and the bubble draws them. At most four. */
  readonly attachments?: readonly AttachmentRef[];
}

/** How a row's state reads in the thread: delivered, on its way (a check is on its way too), or not sent; with the doubt when the words may have gone. */
export function shown(state: RowState): { readonly delivery: "sent" | "sending" | "failed"; readonly doubt?: "checking" | "manual" | "late" } {
  switch (state.kind) {
    case "delivered":
      return { delivery: "sent" };
    case "not_sent":
      return { delivery: "failed" };
    case "manual":
      return { delivery: "failed", doubt: state.late === true ? "late" : "manual" };
    case "unknown":
    case "checking":
      return { delivery: "sending", doubt: "checking" };
    case "sending":
    case "queued":
      return { delivery: "sending" };
  }
}

/** A note the thread keeps of something the person did, at the same place (a turn they ended). */
export interface Marker {
  readonly id: string;
  readonly text: string;
  readonly after: number;
  /** What the app itself says it is, where it matters to the thread: a turn the person ended. */
  readonly mark?: "ended";
}

export function splitBlocks(line: string): string[] {
  // a host line is one block, or several joined by a line feed; a block never holds one itself (the host writes the program's own line breaks in its words as
  // U+2028, which only `parseHostBlock` turns back, inside a says or you said text)
  return line.split("\n").filter((block) => block.trim() !== "");
}

/** What a bubble of pictures or files sent alone says when its pictures are no longer to be shown (a session read again): never empty, never the lead the computer was given. */
export function attachmentsWords(files: number): string {
  return files <= 1 ? t`Attachment` : t`${files} attachments`;
}

/** The id a picture of a session's transcript has (features/chat/attachments/picture-source.ts): its line and place in the line, `e` before the line for the conversation a run carries on. */
export function pictureId(line: number, n: number, earlier: boolean): string {
  return `${TRANSCRIPT_ID}${earlier ? "e" : ""}${line}:${n}`;
}

/** The line and place a picture id names, and whether it is of the conversation a run carries on; none for any other id. */
export function pictureOfId(id: string): { readonly line: number; readonly n: number; readonly earlier: boolean } | undefined {
  const found = /^tp:(e?)(\d+):(\d+)$/.exec(id);
  return found === null ? undefined : { earlier: found[1] === "e", line: Number(found[2]), n: Number(found[3]) };
}

type PicturePiece = Extract<Piece, { kind: "picture" }>;

/** A picture of the transcript as the chat's attachment: no size (the Mac has not been asked), the name the host gave. */
function pictureRef(piece: PicturePiece, earlier: boolean): AttachmentRef {
  return { kind: "image", id: pictureId(piece.line, piece.n, earlier), name: piece.name, mime: piece.mime, size: 0 };
}

/** The `[picture]` words the host leaves in a turn that carried pictures, one for each tile: only those at the start, among the host's other markers. */
const MARKER = /^\s*(?:\[(?:picture|PDF|file)(?:: [^\]\n]*)?\]\s*)*/;
function withoutPictureMarkers(text: string, count: number): string {
  const head = MARKER.exec(text)?.[0] ?? "";
  let left = count;
  const kept = head.replace(/\[picture\]\s*/g, (marker) => (left-- > 0 ? "" : marker));
  return (kept + text.slice(head.length)).trim();
}

/**
 * What a host record's blocks hold between them. The edge gives each block of a record its own entry (rule 45), and a record's `picture:` blocks stand after its
 * own: so what the blocks before them opened is kept here, and a picture belongs to that row. It starts afresh at each block that is not a picture.
 */
interface Carry {
  /** How many `picture:` blocks follow this block directly (the pictures of its record). */
  pictures: number;
  /** The files the person's note named, when the row's words are the placeholder for them. */
  files?: number;
  /** The person's row this record opened. */
  you?: number;
  /** The step this record's last tool result closed. */
  closed?: { readonly row: number; readonly step: number };
  /** Set on the carry a page starts with: no block of its own record came before it (the page began between a record's blocks), so a picture here has nothing to belong to. */
  orphan?: true;
  /** The `SendUserFile` calls of this record that the host named before its pictures (`sent:`): the pictures in each range are one gallery. */
  sent?: readonly { readonly n: number; readonly count: number; readonly caption: string }[];
}

/** A line your Sylo sent without the `[From <name>]` the edge opens its words with (a lab Sylo's): the bubble says who sent it. */
function sylosWords(text: string, bySylo: SyloSaid | undefined): string {
  return bySylo === undefined ? text : withoutSenderTag(text);
}

function fold(rows: ThreadRow[], piece: Piece, key: string, harness: HarnessId, carry: Carry, earlier: boolean, bySylo?: SyloSaid, took?: SentMark): void {
  const last = rows[rows.length - 1];
  switch (piece.kind) {
    case "started":
    case "now":
      return;
    case "you": {
      // the lead the edge gives a send with no words, with the pictures that follow it in the record: no one's words (the host takes its own note off the line it gives
      // back, so the lead alone is all there is of it). The same line with nothing after it is a person who typed those words, and they are drawn as typed.
      const bare = piece.files === undefined && piece.text === ATTACHED_ALONE && carry.pictures > 0;
      const files = bare ? carry.pictures : piece.files;
      const shown = took?.attachments !== undefined && took.attachments.length > 0;
      if (files !== undefined && !shown) carry.files = files;
      rows.push({
        kind: "you",
        // words this device sent keep the key (and the pictures) of the send they answer
        key: took === undefined ? key : `sent-${took.id}`,
        // a line of no words (pictures sent alone): the bubble the person saw has its picture and no words; read again later there is no picture to show (the host
        // deletes the files it kept after a day), so it says what it was
        text: files === undefined ? sylosWords(piece.text, bySylo) : shown ? (bare ? "" : piece.text) : attachmentsWords(files),
        delivery: "sent",
        taken: true,
        ...(took?.attachments === undefined || took.attachments.length === 0 ? {} : { attachments: took.attachments }),
        ...(bySylo === undefined ? {} : { bySylo }),
      });
      carry.you = rows.length - 1;
      return;
    }
    case "sent": {
      if (carry.orphan !== true) carry.sent = [...(carry.sent ?? []), piece];
      return;
    }
    case "picture": {
      // the first blocks of a page can be a record's pictures with its own blocks on the page before: they belong to nothing here
      if (carry.orphan === true) return;
      const ref = pictureRef(piece, earlier);
      // the person's words of this line: the picture is one of the pictures they handed over, drawn in their bubble (not when this device sent them: it draws its own copy)
      const you = carry.you;
      if (carry.closed === undefined && you !== undefined) {
        const row = rows[you];
        if (row?.kind !== "you" || (row.key.startsWith("sent-") && row.attachments !== undefined && row.attachments.length > 0)) return;
        // the words the person did not write come off: the placeholder for files that were all pictures, and one `[picture]` marker for this tile
        const placeholder = carry.files !== undefined && row.text === attachmentsWords(carry.files);
        const held = placeholder ? (carry.files !== undefined && carry.files > carry.pictures ? row.text : "") : withoutPictureMarkers(row.text, 1);
        rows[you] = { ...row, text: held, attachments: [...(row.attachments ?? []), ref] };
        return;
      }
      // a tool's result: the step that result closed, else the newest step of the turn, else a step of its own (the call is above the lines read)
      let at = carry.closed;
      if (at === undefined) {
        const steps = rows.findLastIndex((row) => row.kind === "steps");
        const row = rows[steps];
        if (row?.kind === "steps" && row.steps.length > 0) at = { row: steps, step: row.steps.length - 1 };
        else {
          rows.push({ kind: "steps", key, steps: [{ id: key, name: t`Result`, detail: "", status: "done", result: "" }] });
          at = { row: rows.length - 1, step: 0 };
        }
      }
      const row = rows[at.row];
      if (row?.kind !== "steps") return;
      // a file a `SendUserFile` call handed over is in that call's gallery, and the rest are the tool's own pictures
      const call = carry.sent?.find((each) => piece.n >= each.n && piece.n < each.n + each.count);
      const add = (step: Step): Step => {
        if (call === undefined) return { ...step, pictures: [...(step.pictures ?? []), ref] };
        const key = pictureId(piece.line, call.n, earlier);
        const galleries = step.galleries ?? [];
        const own = galleries.find((g) => g.key === key);
        const next: PictureGallery = { key, caption: call.caption, pictures: [...(own?.pictures ?? []), ref] };
        return { ...step, galleries: own === undefined ? [...galleries, next] : galleries.map((g) => (g === own ? next : g)) };
      };
      rows[at.row] = { ...row, steps: row.steps.map((s, j) => (j === at.step ? add(s) : s)) };
      carry.closed = at;
      return;
    }
    case "says":
      rows.push({ kind: "says", key, text: piece.text, streaming: false });
      return;
    case "tool": {
      const step: Step = { id: key, name: piece.name, detail: piece.detail, status: "running", result: "" };
      if (last?.kind === "steps") rows[rows.length - 1] = { ...last, steps: [...last.steps, step] };
      else rows.push({ kind: "steps", key, steps: [step] });
      return;
    }
    case "result": {
      // the host's result names no tool: it answers the oldest call still running
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        if (row?.kind !== "steps") continue;
        const at = row.steps.findIndex((s) => s.status === "running");
        if (at < 0) continue;
        const steps = row.steps.map((s, j) => (j === at ? { ...s, status: piece.failed ? ("failed" as const) : ("done" as const), result: piece.text } : s));
        rows[i] = { ...row, steps };
        carry.closed = { row: i, step: at };
        return;
      }
      return;
    }
    case "finished": {
      const { turns, seconds } = piece;
      const parts = [piece.ok ? t`Finished` : t`Stopped early`, plural(turns, { one: "# turn", other: "# turns" }), t`${seconds}s`];
      rows.push({ kind: "done", key, ok: piece.ok, text: parts.join(" · ") });
      return;
    }
    case "stopped":
      rows.push({ kind: "note", key, tone: "danger", text: stoppedWords(piece.text) });
  }
}

/** The host's own reasons a run was ended, in words for the person. */
function stoppedWords(text: string): string {
  if (/first message/.test(text)) return t`This session couldn’t start: its first message didn’t go through.`;
  return t`This session was ended.`;
}

/**
 * The thread's rows from the host's lines and the words sent from here. `working` says the newest words are still being written (a fade-in and the
 * dots), `after` places each sent message and marker among the lines.
 */
export function foldLines(
  lines: readonly string[],
  opts: {
    harness: HarnessId;
    working: boolean;
    busy?: boolean;
    first?: string | undefined;
    sent?: readonly Sent[];
    markers?: readonly Marker[];
    /**
     * Where `lines[0]` is in the count a row is keyed by (the thread's `top`: 0 at open, lower by the lines of each page read in above). A row is keyed by its
     * place in that count, so lines read in above the first never change the key of a row that is already shown: what is on screen stays where it is.
     */
    from?: number;
    /** What a session this run carries on said before it: the thread's first rows, read from that session's own transcript. */
    earlier?: readonly string[];
    /** Where `earlier[0]` is in the count its rows are keyed by (the thread's `earlierTop`), as `from` is for the lines. */
    earlierFrom?: number;
    /** The lines your Sylo sent, by their place in the count `from` starts (capability `remote_by_sylo`): the `you` row of such a line is marked. */
    bySylo?: readonly SyloMark[];
    /** The lines that took words sent from here, by the same count: the `you` row of such a line is that send's row (`SentMark`). */
    taken?: readonly SentMark[];
  },
): ThreadRow[] {
  const rows: ThreadRow[] = [];
  const harness = harnessOf(opts.harness);
  const sent = opts.sent ?? [];
  const markers = opts.markers ?? [];
  const from = opts.from ?? 0;
  const syloLines = new Map((opts.bySylo ?? []).map((mark) => [mark.line, mark]));
  const takenAt = new Map((opts.taken ?? []).map((mark) => [`${mark.line}:${mark.block}`, mark]));
  const placeAt = (count: number) => {
    for (const s of sent)
      if (s.after === count)
        rows.push({
          kind: "you",
          key: `sent-${s.id}`,
          text: s.text,
          ...shown(s.state),
          ...(s.state.kind === "sending" ? { since: s.state.at } : {}),
          ...(s.state.kind === "unknown" || s.state.kind === "checking" ? { doubtSince: s.state.at } : {}),
          ...(s.state.kind === "delivered" && s.state.owner !== undefined ? { owner: s.state.owner } : {}),
          ...(s.attachments === undefined || s.attachments.length === 0 ? {} : { attachments: s.attachments }),
        });
    for (const m of markers)
      if (m.after === count) rows.push({ kind: "note", key: `mark-${m.id}`, text: m.text, tone: "plain", ...(m.mark === undefined ? {} : { mark: m.mark }) });
  };
  // a record's blocks come one to an entry (rule 45) and its `picture:` blocks stand after its own: read them all first, so a block knows how many pictures follow it
  const parsedOf = (all: readonly string[]) => {
    const parsed = all.map((text) => splitBlocks(text).map((block) => harness.parse(block)));
    const ahead: number[][] = parsed.map((blocks) => blocks.map(() => 0));
    let following = 0;
    for (let i = parsed.length - 1; i >= 0; i -= 1) {
      for (let j = (parsed[i]?.length ?? 0) - 1; j >= 0; j -= 1) {
        const piece = parsed[i]?.[j];
        (ahead[i] as number[])[j] = following;
        if (piece?.kind === "picture") following += 1;
        // a `sent:` block stands among the pictures of its record, and the count goes on through it
        else if (piece !== undefined && piece.kind !== "sent") following = 0;
      }
    }
    return { parsed, ahead };
  };
  {
    const { parsed, ahead } = parsedOf(opts.earlier ?? []);
    let carry: Carry = { pictures: 0, orphan: true };
    parsed.forEach((blocks, index) =>
      blocks.forEach((piece, j) => {
        if (!piece) return;
        if (piece.kind !== "picture" && piece.kind !== "sent") carry = { pictures: ahead[index]?.[j] ?? 0 };
        fold(rows, piece, `e${(opts.earlierFrom ?? 0) + index}-${j}`, opts.harness, carry, true);
      }),
    );
  }
  // a run your Sylo started: the host's lines are the program's words only, so your first message (the session's title) opens the thread
  const opens = lines[0] !== undefined && harness.parse(splitBlocks(lines[0])[0] ?? "")?.kind === "you";
  if (opts.first && !opens) rows.push({ kind: "you", key: "first", text: opts.first, delivery: "sent" });
  placeAt(0);
  const { parsed, ahead } = parsedOf(lines);
  let carry: Carry = { pictures: 0, orphan: true };
  parsed.forEach((blocks, index) => {
    const mark = syloLines.get(from + index);
    const said: SyloSaid | undefined = mark === undefined ? undefined : { ...(mark.from === undefined ? {} : { from: mark.from }) };
    blocks.forEach((piece, j) => {
      if (!piece) return;
      if (piece.kind !== "picture" && piece.kind !== "sent") carry = { pictures: ahead[index]?.[j] ?? 0 };
      fold(rows, piece, `${from + index}-${j}`, opts.harness, carry, false, said, piece.kind === "you" ? takenAt.get(`${from + index}:${j}`) : undefined);
    });
    placeAt(index + 1);
  });
  // a tool that never answered, in a session that is no longer at work (a turn the person ended, a Mac that went away), is not still running
  if (!(opts.busy ?? opts.working)) {
    rows.forEach((row, i) => {
      if (row.kind === "steps" && row.steps.some((st) => st.status === "running")) {
        rows[i] = { ...row, steps: row.steps.map((st) => (st.status === "running" ? { ...st, status: "done" as const } : st)) };
      }
    });
  }
  // the newest words are streaming while the program works and nothing else has come after them
  const last = rows[rows.length - 1];
  if (opts.working && last?.kind === "says") rows[rows.length - 1] = { ...last, streaming: true };
  return rows;
}

/** A step's one-line summary, as the folded row says it: the running tool, or how many steps and how many failed. */
export function stepsSummary(steps: readonly Step[]): string {
  const running = steps.find((s) => s.status === "running");
  if (running) return running.detail ? `${running.name} · ${running.detail}` : running.name;
  const failed = steps.filter((s) => s.status === "failed").length;
  const total = steps.length;
  const count = plural(total, { one: "# step", other: "# steps" });
  return failed > 0 ? t`${count} · ${failed} failed` : count;
}

/**
 * Whether the typing dots wait at the bottom: the program works and is not in the middle of a tool or a fresh sentence. With the tool calls hidden
 * (`tools` false) a tool is no row of the thread, so the dots wait through it: the conversation alone says the program is at work.
 */
export function showsDots(state: CodeState, rows: readonly ThreadRow[], tools = true): boolean {
  if (state !== "working") return false;
  const last = rows[rows.length - 1];
  if (last === undefined) return true;
  if (last.kind === "steps") return !tools || !last.steps.some((s) => s.status === "running");
  return last.kind === "you";
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The header, the composer and the cards

/** The line under the thread's name (the chat's home line): the program and the computer it runs on. */
export function placeLine(session: Pick<Session, "harness">, host: string): string {
  const program = harnessOf(session.harness).label;
  return t`${program} on ${host}`;
}

/** "Continued here from Terminal on Bison": the subtitle of a copy of a session another program still runs. */
export function continuedWords(from: Continued): string {
  const program = programWords(from.program);
  const computer = from.computer;
  return t`Continued here from ${program} on ${computer}`;
}

/** The header's `home` for a session: `placeLine` on the name pill's status line at rest, and the same words for a screen reader. */
export function placeHeader(session: Pick<Session, "harness">, host: string): { word: string; said: string } {
  const line = placeLine(session, host);
  return { word: line, said: line };
}

/** What the header's name pill says for a session, in the chat's own words: at work, waiting on you, the Mac idle, or the name alone. */
export function pillStatus(state: CodeState): string {
  switch (state) {
    case "working":
      return WORKING_ON_IT();
    case "asking":
    case "needs_computer":
      return NEEDS_YOU();
    case "offline":
      return OFFLINE();
    default:
      return READY();
  }
}

/** The line under a session's name in its header: the program on its computer, then how it stands when that is news ("Codex on MacBook · Needs you"); at rest, the place alone. */
export function headerLine(session: Pick<Session, "harness" | "state"> & { readonly continued?: Continued | undefined }, host: string): string {
  const stands = pillStatus(session.state);
  const place = session.continued ? continuedWords(session.continued) : placeLine(session, host);
  return stands === READY() ? place : t`${place} · ${stands}`;
}

/** Whether the person can send words now. Only a session whose program is running takes them; a finished one is read only. */
export function takesWords(state: CodeState): boolean {
  return state === "working" || state === "waiting" || state === "asking";
}

/**
 * Whether words to this session carry it on once it has ended: a session of Claude Code that Sylo's own computer started goes on as the same session and the
 * same row, in the mode and model it ran in (the client protocol, rule 844); one you started yourself at the computer goes on as a copy with its conversation
 * above it. A run of the other program is not carried on.
 */
export function canResume(
  session: Pick<Session, "state" | "session"> & { readonly run?: string | undefined; readonly harness?: HarnessId | undefined },
): boolean {
  if (session.state !== "ended") return false;
  return session.run === undefined ? session.session !== undefined : (session.harness ?? "claude") === "claude";
}

/** Whether Interrupt is offered: the program is in the middle of a turn. */
export function canInterrupt(state: CodeState, run: string | undefined): boolean {
  return run !== undefined && (state === "working" || state === "asking");
}

export interface QuestionOption {
  readonly label: string;
  readonly description: string;
}

export interface Question {
  readonly header: string;
  readonly question: string;
  readonly multi: boolean;
  readonly options: readonly QuestionOption[];
}

/** The questions a request asks, when its tool is the program's own way of asking one (`AskUserQuestion`); undefined for any other tool. */
export function questionsOf(tool: string, input: string): Question[] | undefined {
  if (tool !== "AskUserQuestion") return undefined;
  try {
    const value = JSON.parse(input) as { questions?: unknown };
    if (!Array.isArray(value.questions)) return undefined;
    const out: Question[] = [];
    for (const raw of value.questions as Record<string, unknown>[]) {
      const options = Array.isArray(raw.options)
        ? (raw.options as Record<string, unknown>[])
            .map((o) => ({ label: String(o.label ?? ""), description: String(o.description ?? "") }))
            .filter((o) => o.label !== "")
        : [];
      if (typeof raw.question !== "string" || options.length === 0) continue;
      out.push({ header: typeof raw.header === "string" ? raw.header : "", question: raw.question, multi: raw.multiSelect === true, options });
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** The words that go back to the program for the options chosen: one line a question, "header: choice, choice". */
export function answerText(questions: readonly Question[], chosen: readonly (readonly number[])[]): string {
  return questions
    .map(
      (q, i) =>
        `${q.header || q.question}: ${(chosen[i] ?? [])
          .map((n) => q.options[n]?.label ?? "")
          .filter(Boolean)
          .join(", ")}`,
    )
    .join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Starting and refusing

/** A folder in `~/` form, as the wire takes it (client protocol, rule 844): `~`, or `~/` and segments, none empty, `.` or `..`. */
export function isHomeFolder(folder: string): boolean {
  return /^~(?:\/(?:(?!\.\.?(?:\/|$))[^/\n]+))*$/.test(folder) && folder.length <= 1024;
}

/** What a person typed for a folder, made into the `~/` form when it plainly is one ("Developer/app", "/Users/maya/app" is left for the check to refuse). */
export function folderFrom(typed: string): string {
  const text = typed.trim().replace(/\/+$/, "");
  if (text === "" || text.startsWith("~")) return text;
  if (text.startsWith("/")) return text;
  return `~/${text}`;
}

/**
 * What is typed in the folder picker, as a row to start in when it is a folder in the home folder (`~/…`), or none yet. With more than one computer on, the
 * row names the one it starts on (`on`): "Start in ~/Developer/app on Bison".
 */
export function typedFolder(typed: string, on?: string): { readonly id: string; readonly label: string } | undefined {
  const path = folderFrom(typed);
  return path !== "~" && isHomeFolder(path) ? { id: path, label: on === undefined ? t`Start in ${path}` : t`Start in ${path} on ${on}` } : undefined;
}

/** Folders worth offering again: the ones sessions are in, most used first, then most recent. */
export function recentFolders(sessions: readonly Pick<Session, "folder" | "at">[], limit = 5): string[] {
  const seen = new Map<string, { n: number; at: number }>();
  for (const s of sessions) {
    const there = seen.get(s.folder);
    seen.set(s.folder, { n: (there?.n ?? 0) + 1, at: Math.max(there?.at ?? 0, s.at) });
  }
  return [...seen.entries()]
    .sort((a, b) => b[1].n - a[1].n || b[1].at - a[1].at)
    .slice(0, limit)
    .map(([folder]) => folder);
}

/**
 * The words for a thread that can't be read, by the wire's `code` (the same ones a send is refused with) and the computer's name: a title and a line for the
 * thread that has no line to show, and one line for a thread that has some and keeps them.
 */
export function readRefusalWords(
  code: string,
  detail: string | undefined,
  host: string,
): { readonly title: string; readonly line: string; readonly note: string } {
  if (code === "offline")
    return { title: t`${host} is idle`, line: t`This session shows when it’s back.`, note: t`${host} is idle. New lines show when it’s back.` };
  if (code === "not_found")
    return {
      title: t`That session isn’t here`,
      line: t`${host} doesn’t have it any more. It may be older than 7 days.`,
      note: t`${host} doesn’t have this session any more.`,
    };
  if (code === "outside_folders")
    return {
      title: t`This session isn’t shared`,
      line: t`${host} doesn’t share its folder with Code.`,
      note: t`${host} doesn’t share this session’s folder with Code.`,
    };
  if (code === "folder_access") {
    const place = accessOf(detail);
    const line = place === undefined ? t`${host} needs Full Disk Access for Sylo to open this session’s folder.` : accessWords(place, host);
    return { title: t`Sylo needs access`, line, note: line };
  }
  if (code === "unsupported") {
    const line = t`Sylo on ${host} needs an update to show this session. Open Sylo on that Mac and update it.`;
    return { title: t`Sylo needs an update`, line, note: line };
  }
  // what trying again cannot change says so without promising it
  if (code === "denied" || code === "invalid_args")
    return { title: t`Couldn’t read this session`, line: t`${host} didn’t answer just now.`, note: t`Couldn’t read this session.` };
  return { title: t`Couldn’t read this session`, line: t`${host} didn’t answer just now.`, note: t`Couldn’t read this session just now. Trying again.` };
}

/** What the owner of a session did with the person's last words when it has not taken them yet: queued behind its turn, or held until they approve there. */
export function deliverNote(owner: "queued" | "held", program: ElsewhereProgram | undefined, host: string): string {
  const where = programWords(program);
  return owner === "held"
    ? t`${where} on ${host} is holding your message until you approve it there.`
    : t`Queued: ${where} on ${host} takes your message when it finishes what it’s doing.`;
}

/** What a refusal may need besides its code: the session's `elsewhere` for a send refused as running elsewhere, and the computer's state words for a bare `needs_permission`. */
export interface RefusalContext {
  readonly elsewhere?: Elsewhere | undefined;
  /** The session takes words through its owner (`Session.deliver`): a refusal as running elsewhere is then the owner's, not a read-only thread. */
  readonly deliver?: boolean | undefined;
  readonly state?: string | undefined;
}

/** The words for a start or a send the host or your Sylo would not take: the wire's `code` and t`detail`, in sentences. */
export function refusalWords(code: string, detail: string | undefined, host: string, program: string, context: RefusalContext = {}): string {
  if (code === "offline") return t`${host} is idle. Try again when it’s back.`;
  if (code === "unavailable" || code === "no_answer") return t`Your Sylo couldn’t be reached. Try again in a moment.`;
  if (code === "needs_permission" && detail === "claude_login")
    return t`${program} can’t run on ${host} yet. Sign in to it there, or set up its API key or gateway.`;
  if (code === "needs_permission" && context.state) return context.state;
  if (code === "needs_permission") return t`${host} needs your say-so first. Open Sylo there and allow it.`;
  if (code === "outside_folders") return t`${host} doesn’t share that folder with Code. Pick a folder in your home folder.`;
  if (code === "folder_access") {
    const place = accessOf(detail);
    return place === undefined ? t`${host} needs Full Disk Access for Sylo to open that folder.` : accessWords(place, host);
  }
  // more pictures and files than one end takes: the computer's Sylo (t`unsupported`, detail t`attach_count`) or the connection's (t`attach_count`, refused here before anything went)
  // a picture or file sent to a session another program owns: the words go through that program and the file cannot
  if (code === "unsupported" && detail === "attach")
    return t`Pictures and files can’t go to a session that another program on ${host} runs. Send the words alone. Nothing was sent.`;
  if (code === "unsupported" && detail === "attach_count")
    return t`Sylo on ${host} needs an update to take more than 4 pictures and files at once. Send 4 or fewer, or open Sylo on that Mac and update it. Nothing was sent.`;
  if (code === "attach_count") return t`Your Sylo takes up to 4 pictures and files to a coding session until it is updated. Send 4 or fewer. Nothing was sent.`;
  if (code === "unsupported") return t`Sylo on ${host} needs an update to do that. Open Sylo on that Mac and update it.`;
  // words that went with pictures or files (capability t`remote_attach`): the sentences say what to do about the pictures, and that the words did not go either
  if (code === "too_large") return t`That picture or file is too big to send. Try a smaller one, or fewer. Nothing was sent.`;
  // `not_found` is also a folder that isn't there, a session the computer no longer has, and a picture or file that went missing: the words don't say which unless the call did
  if (code === "not_found" && detail === "attached") return t`A picture or file you added is no longer there. Add it again. Nothing was sent.`;
  if (code === "not_found" && detail === "folder") return t`That folder isn’t on ${host} any more. Pick another. Nothing was sent.`;
  if (code === "not_found") return t`${host} couldn’t find that. The folder or session may be gone. Nothing was sent.`;
  if (code === "app_missing") return t`${program} isn’t installed on ${host}.`;
  if (code === "invalid_args")
    return t`Sylo on ${host} needs an update to start a session that way. Open Sylo on that Mac and update it, or pick another choice.`;
  if (code === "not_allowed" && detail === "model_declined")
    return t`${program} on ${host} didn’t take that model, so nothing was sent. Pick another and send again.`;
  if (code === "not_allowed" && detail === "ended") return t`That session has finished.`;
  if (code === "not_allowed" && detail === "closed")
    return t`That session isn’t taking words from here: it was started in ${program} on ${host} without Code. Start a new one here.`;
  if (code === "not_allowed" && detail === "moved")
    return t`That session now works in a different folder than ${host} shares for it, so nothing was sent. Open it again from the list, then send again.`;
  // the program that owns the session, or the person at it, said no: nothing went in
  if (code === "not_allowed" && detail === "declined") {
    const where = context.elsewhere === undefined ? undefined : programWords(context.elsewhere.program);
    return where === undefined ? t`It was declined on ${host}. Nothing was sent.` : t`${where} on ${host} declined your message. Nothing was sent.`;
  }
  if (code === "not_allowed" && detail === "no_approval_place") {
    const where = programWords(context.elsewhere?.program);
    return t`${where} on ${host} holds messages for approval but has nowhere to approve them, so nothing was sent.`;
  }
  if (code === "not_allowed" && detail === "running_elsewhere" && context.deliver === true) {
    const where = programWords(context.elsewhere?.program);
    return t`${where} on ${host} can’t take your message right now. Try again in a moment. Nothing was sent.`;
  }
  if (code === "not_allowed" && detail === "running_elsewhere") {
    const named = context.elsewhere?.program;
    if (named === undefined) return t`That session is running in another program on ${host}. Stop it there to carry on here. Nothing was sent.`;
    const where = programWords(named);
    return t`Running in ${where} on ${host}. Stop it there to carry on here.`;
  }
  if (code === "not_allowed" && detail === "open") return t`That session is open in ${program} on ${host}. Close it there, then send again.`;
  if (code === "not_allowed" && detail === "unguarded") return t`It uses a folder Sylo can’t change on ${host}, so it can’t be copied while it runs.`;
  // a move (capability `remote_move`): the program is not one Sylo runs, it is busy, or the computer holds nothing to restart it from
  if (code === "not_allowed" && detail === "not_ours") return t`Sylo didn’t start that one, so it can’t move it. Copy it to a new session instead.`;
  if (code === "not_allowed" && detail === "busy") return t`It’s still working there. Move it when it finishes.`;
  if (code === "not_allowed" && detail === "no_manifest")
    return t`The list of what was running there is gone, so it can’t be restarted here. Try the move again.`;
  if (code === "device_required") return t`Open this on your own phone or computer to do that.`;
  return t`That didn’t go through. Try again.`;
}

/** What a thread says under the original when a copy of it did not start: why, in the words of a refusal. */
export function continueFailedWords(code: string, detail: string | undefined, host: string, program: string, context: RefusalContext = {}): string {
  const why = refusalWords(code, detail, host, program, context);
  return t`Couldn’t continue here: ${why}`;
}

/** What to run on a Mac whose program can't run yet: the program itself, which says how to sign in or set up a key or a gateway; Codex has its login. The host never reads the result. */
export const SIGN_IN_COMMAND: Readonly<Record<HarnessId, string>> = { claude: "claude", codex: "codex login" };
