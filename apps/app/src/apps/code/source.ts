/**
 * What Remote reads from and asks of the person's hosts, as one interface, so the screens are the same whether the words come from a Mac over your
 * Sylo (./live.ts, the client protocol's `remote_*` frames, rules 843 to 849) or from a scripted host (./fixture.ts, for renders and tests). Every
 * method is one the wire has: list, read, send, start, interrupt, and the answer to a question before a tool (which is an approval card the person's
 * device signs, rule 845, so `answer` decides that card).
 */
import type { RemoteSetupState } from "@sylo/protocol/client/remote-setup";
import type { WorkSource } from "@sylo/protocol/client/work-source";

import type { AttachEvent, AttachPart } from "@/core/chat/store";

import type { HarnessId, Model } from "./harness";
import type { CodeState, Host, Marker, Session } from "./model";
import type { CameBack } from "./send-row";

/** A question before a tool, open on a run (client protocol, rule 845): the tool and its input whole, as the program gave them. */
export interface Ask {
  /** The approval card that carries it. */
  readonly cardId: string;
  readonly run: string;
  readonly request: string;
  readonly tool: string;
  readonly input: string;
  /** When it lapses (ms): the host denies it then. */
  readonly expiresAt: number;
}

export interface Snapshot {
  readonly hosts: readonly Host[];
  readonly sessions: readonly Session[];
  readonly asks: readonly Ask[];
  /** The first list has come. */
  readonly loaded: boolean;
  /** Your Sylo can't be reached for Remote (no connection yet, or an older Sylo): the screens say so. */
  readonly unavailable: boolean;
}

/** A background task of a session or a run (client protocol, rule 844): a sub-agent or a command the program started, as the program's own records say. */
export interface CodeTask {
  /** What the program calls it; it names the task for `readTask`. */
  readonly id: string;
  readonly kind: "agent" | "shell";
  readonly state: "running" | "finished" | "failed" | "stopped";
  /** What the program called it: a sub-agent's description, or a command. */
  readonly text: string;
  /** What it cost and when, as the Mac's records add it up (capability `remote_task_facts`); absent from an older Sylo or Mac. */
  readonly facts?: CodeTaskFacts;
}

/** A task's own figures: the model that served a sub-agent, when it started and ended (ms since 1970, the Mac's clock), and the tokens and tool uses it spent. */
export interface CodeTaskFacts {
  readonly model?: string;
  readonly startedMs?: number;
  readonly endedMs?: number;
  readonly tokens: number;
  readonly uses: number;
}

export interface ReadResult {
  /** The host's lines after the cursor asked for. */
  readonly lines: readonly string[];
  /** Where to read on from. */
  readonly cursor: number;
  readonly state: CodeState;
  readonly more: boolean;
  /** A read from a session's end or above a line: the line the page above ends before (its `before`), and whether anything is above it. */
  readonly first?: number;
  readonly earlier?: boolean;
  /** The lines of this page your Sylo sent (capability `remote_by_sylo`), by their index in `lines`; absent where the connection does not say. */
  readonly bySylo?: readonly { readonly at: number; readonly from?: WorkSource }[];
  /** When each of `lines` was said (ms since 1970; 0: its record says none), from the computer's own records (capability `remote_line_times`); absent where the connection or the computer does not say. */
  readonly times?: readonly number[];
  /** The session's or the run's background tasks as they stand (newest first, running ones before the rest), when the Mac and the connection say them. */
  readonly tasks?: readonly CodeTask[];
  /** The edge and the computer took the read's `follow` (capability `remote_follow`): a `remote_moved` will say when the session grows. */
  readonly follows?: true;
  /** The model the session's last answer came from, as the computer's records name it (capability `remote_model`): what a session started at the computer is set to. */
  readonly model?: string;
}

/** A session the computer told has grown (capability `remote_follow`, client protocol rule 844): which one, and nothing of it. The caller reads. */
export interface Moved {
  readonly hostId: string;
  readonly session: string;
}

/** A read that came to nothing: the refusal the edge or the host gave (the wire's `remote_result`), or `no_answer` when none came in time or the frame could not be sent. */
export interface ReadRefused {
  readonly ok: false;
  readonly code: string;
  readonly detail?: string | undefined;
}

/** What a read of a session gives: its lines, or why not. */
export type ReadAnswer = ReadResult | ReadRefused;

export function isRefused(answer: ReadAnswer | undefined): answer is ReadRefused {
  return answer !== undefined && "ok" in answer && answer.ok === false;
}

/** Where a session is read from other than after a line (client protocol, rule 844): its newest lines, or the lines that end just before a line. */
export type ReadPlace = { readonly last: true } | { readonly before: number };

/** What came of a send, a start, an interrupt or an answer: the wire's `remote_result`. */
export type Outcome =
  /** `delivery` (capability `remote_deliver`): what the program that owns the session did with the words: took them, queued them behind its turn, or holds them for the person. */
  | { readonly ok: true; readonly key?: string; readonly runId?: string; readonly delivery?: "taken" | "queued" | "held" }
  /** `refused`: the edge or the host turned it down before doing anything, so a retry is a try of its own. */
  | { readonly ok: false; readonly code: string; readonly detail?: string; readonly refused?: true };

/** One part of a file of a session's folders (client protocol, rule 1045): the bytes as the host cut and masked them, or how the call ended. */
export type FilePart =
  | { readonly ok: true; readonly name: string; readonly size: number; readonly part: number; readonly parts: number; readonly data: string }
  | { readonly ok: false; readonly code: string; readonly detail?: string };

/** One entry of a folder of a session's folders (client protocol, rule 1101): a link is named and never followed, a guarded place named and never looked at. */
export interface ListedEntry {
  readonly name: string;
  readonly kind: "folder" | "file" | "link" | "guarded";
  readonly size?: number;
  /** When it last changed, in seconds since 1970. */
  readonly mtime?: number;
}

/** What a folder of a session's folders holds, as the host lists it (folders first), or how the call ended. `more` counts the entries it left out. */
export type Listing =
  | { readonly ok: true; readonly name: string; readonly entries: readonly ListedEntry[]; readonly more: number; readonly truncated: boolean }
  | { readonly ok: false; readonly code: string; readonly detail?: string };

/** The files a bare file name is under a session's folders, newest first, as the host finds and judges them, or how the call ended. `more` counts the matches it left out. */
export type Found =
  | { readonly ok: true; readonly paths: readonly string[]; readonly more: number }
  | { readonly ok: false; readonly code: string; readonly detail?: string };

/** One model a computer's program offers (client protocol, rule 1044): what a start names, what the person reads, and a line under it. */
export interface ModelChoice {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

export interface StartArgs {
  readonly hostId: string;
  readonly harness: HarnessId;
  /** In `~/` form. */
  readonly folder: string;
  readonly text: string;
  /** A model name the computer's program lists (client protocol, rule 1044), or `opus`, `sonnet` or `haiku`; never `default`: no model is none given. */
  readonly model?: string;
  /** The ids of pictures and files your Sylo already holds that go with the first words (capability `remote_session_attach`). */
  readonly attachments?: readonly string[];
  /** The id the device made for the session (a lowercase UUID, capability `code_session_first`): the computer starts it under that id and the answer names no run. */
  readonly session?: string;
  /**
   * One tap of Start, kept for as long as its arguments stand: it is the request's id, which the host keys the run on, so a start that is tried again
   * (no answer came, the person taps once more) is the run it started, never a second one.
   */
  readonly key?: string;
}

/**
 * How ready a Mac is to follow its Claude Code sessions with Sylo (device-host spec, rules 106 to 111): Sylo adds its own tool to Claude Code there, once,
 * and takes it away again when Remote is turned off.
 *
 * The host's own states, whole (client protocol, rule 1053): `readinessOf` words them.
 */
export type SetupState = RemoteSetupState;

/** What turning Remote on or off does on the Macs. It is the source's own seam: a source without one leaves everything as it is. */
export interface SetupPort {
  /** How the Mac stands now, without changing it. `undefined`: it could not be asked. */
  status(hostId: string): Promise<SetupState | undefined>;
  /** Sets the Mac up (it can take tens of seconds) and says how it stands. */
  enable(hostId: string): Promise<SetupState | undefined>;
  /** Takes Sylo's tool out of Claude Code on that Mac. */
  disable(hostId: string): Promise<boolean>;
  /** Opens Claude Code's own sign-in on that Mac, so the person signs in there; Sylo never sees the login. */
  signIn(hostId: string): Promise<boolean>;
}

/** A folder a session can start in on one computer: `~/` form, newest session first, then the projects inside the folders the person chose there. */
export interface Folder {
  readonly path: string;
  readonly name: string;
  /** When its newest session did anything (ms), for a folder that holds one. */
  readonly at?: number;
  readonly kind: "session" | "project";
}

/** What a computer said of its folders: the list, and `off` when it said Remote is off there (then the list is empty). */
export interface FolderAnswer {
  readonly folders: readonly Folder[];
  readonly off?: true;
  /** The computer was asked and no answer came (the call failed, ran out of time or was refused, or the computer is paused): `folders` is empty and means nothing. */
  readonly unanswered?: true;
}

/** What the next words change about the session they go to: the model it runs on from there. */
export interface Change {
  readonly model?: Model;
}

export interface CodeSource {
  /** Turning Remote on or off, and the fix for a Mac that is not ready. Absent where the source has none (the wire's frames for it are the host's). */
  readonly setup?: SetupPort;
  /** `live` reads your Sylo; `sample` is the scripted host. */
  readonly kind: "live" | "sample";
  /** The session a dev launch opens on (`/code/focus`): the scripted host's one worth looking at. */
  readonly focus?: string | undefined;
  snapshot(): Snapshot;
  /** Called with each change; returns the way to stop. */
  subscribe(listener: () => void): () => void;
  /** Asks for the list again. */
  refresh(): Promise<void>;
  /** `follow`: the read also asks to be told when the session grows (a session of the person's own only, and only where `takesFollow` says so). */
  read(session: Session, after: number, follow?: true): Promise<ReadAnswer>;
  /**
   * A session of the person's read from its end, or the page above a line: a long transcript opens on its newest lines in one call and its earlier lines
   * come a page at a time. `undefined` when it can't be asked (an older Sylo or Mac, or not a session of the person's own): the caller reads after a line as
   * before. A read that was asked and came to nothing is its refusal. The result says where the page above begins (`first`) and whether anything is above
   * it (`earlier`) only when the Mac read it from the end.
   */
  readTail?(session: Session, place: ReadPlace, follow?: true): Promise<ReadAnswer | undefined>;
  /** A read may ask to follow its session on this connection (capability `remote_follow`). Absent: it cannot. */
  takesFollow?(): boolean;
  /** Called with each session the computer tells has grown; returns the way to stop. Absent where nothing is told. */
  moved?(listener: (moved: Moved) => void): () => void;
  /** Called when a computer came back online or the link to your Sylo came back (./send-row.ts `CameBack`); returns the way to stop. Absent where nothing is told. */
  cameBack?(listener: (came: CameBack) => void): () => void;
  /**
   * One background task's own lines (client protocol, rule 844): a sub-agent's transcript, or what a command has printed so far; the newest page, the page above
   * a line (`before`), or after a line. `undefined` when it can't be read (no answer, an older Sylo or Mac, a task the program does not name).
   */
  readTask?(session: Session, task: string, place: ReadPlace | { readonly after: number }): Promise<ReadResult | undefined>;
  /**
   * `attachments`: the ids of pictures and files your Sylo already holds (client protocol, rule 548) that go with the words, to a run or a session.
   * `key`: the request id of an earlier try of these words that may have been taken (the answer did not come); the computer answers an id once, so a try under it is no second delivery.
   * `again`: with a key, this asks the computer again for those words (`send`: it gives them once, or says they already went) or only whether they went (`check`: it never writes).
   * Where the connection does not take it (capability `remote_send_once`) it is refused as `unsupported` before anything leaves, and the words are not claimed unsent.
   */
  send(session: Session, text: string, change?: Change, attachments?: readonly string[], key?: string, again?: "send" | "check"): Promise<Outcome>;
  /**
   * A source with no chat connection under it (the scripted host) takes the parts of an attachment itself and tells what became of each through `hear`, as the
   * connection's `attach_result` events do. Absent on the live source: its chips go up the chat's signed-in connection.
   */
  readonly putAttachment?: (part: AttachPart, hear: (event: AttachEvent) => void) => void;
  /** A picked file may be handed to the computer at once for a session here (capability `remote_attach_stage`). Absent or false: it goes with the send. */
  takesAttachStage?(): boolean;
  /** Hands the computer the kept attachment `attach` for `session` (or, with `drop`, tells it to forget it: a removed chip). Nothing is written there until a send names it. */
  stageAttachment?(session: Session, attach: string, drop?: true): Promise<Outcome>;
  /** Words to a run may carry pictures and files here (capability `remote_attach`); where it is absent or false, nothing offers a way to attach. */
  takesAttachments?(): boolean;
  /** Words to a session of the person's own, and the first words of a new session, may carry pictures and files here (capability `remote_session_attach`). */
  takesSessionAttachments?(): boolean;
  /** Pictures and files may be sent with no words here (capability `remote_attach_alone`): the person's Send is offered with a picture alone. Absent or false: words are needed. */
  takesAttachmentsAlone?(): boolean;
  /** A model picked on a live session of the person's own carries it on as a new session here (capability `remote_fork_live`); absent or false: that model is shown, never picked. */
  takesFork?(): boolean;
  /** Lets a computer's Claude accept messages from other sessions (the person's passkey confirmation came first: the frame is sent only after it). */
  allowPeers?(hostId: string): Promise<Outcome>;
  /** A running session of another program of Sylo can be moved here (capability `remote_move`); absent or false: nothing offers a move. */
  takesMove?(): boolean;
  /**
   * Moves the session here under its own id (capability `remote_move`): `now` ends what runs there and the computer restarts it here (the answer's run is the session now),
   * `when_idle` queues the move for when it lists idle, `cancel` lets a queued one go. Absent: no move.
   */
  move?(session: Session, mode: "now" | "when_idle" | "cancel"): Promise<Outcome>;
  /** The link to Sylo is open and welcomed now: false while this device is offline. Absent: not known, taken as up. A check asked while it is false never leaves the device. */
  welcomed?(): boolean;
  /**
   * The most pictures and files one send holds, to a session on `hostId` when given: what the connection takes (8 where it spoke `attach_eight`, else 4), and 4 for a
   * computer that answered a send of more `unsupported`, detail `attach_count` (its Sylo predates `code_attach_eight`). Absent: the build's ceiling.
   */
  attachMax?(hostId?: string): number;
  /** The folders a session can start in on a computer, or none when that computer cannot say (an older Sylo there): the picker then offers the folders of its recent sessions. */
  folders?(hostId: string): Promise<FolderAnswer | undefined>;
  start(args: StartArgs): Promise<Outcome>;
  /**
   * The models the program on `hostId` offers, or undefined when it can't say (an older Sylo or Mac, a program that isn't signed in, no answer): the
   * screens then offer the fixed three. Kept per computer, so a second ask inside ten minutes costs nothing.
   */
  models(hostId: string): Promise<readonly ModelChoice[] | undefined>;
  interrupt(session: Session): Promise<Outcome>;
  answer(ask: Ask, answer: "allow" | "deny"): Promise<Outcome>;
  /** Part `part` of the file at `path` (`~/` or absolute) among the folders `session` works in; the host confines and masks it. `data` is base64url. */
  file(session: Session, path: string, part: number): Promise<FilePart>;
  /**
   * The entries of the folder at `path` (`~/` or absolute) among the folders `session` works in (client protocol, `remote_folder_open`). Settles at once as `unsupported`
   * where the connection does not speak `remote_folder_list`. Absent: the source has none.
   */
  listing?(session: Session, path: string): Promise<Listing>;
  /**
   * The files named `name` (a bare file name) under the folders `session` works in, newest first (client protocol, `remote_file_find`). Settles at once as `unsupported` where the
   * connection does not speak `remote_file_find`. Absent: the source has none.
   */
  find?(session: Session, name: string): Promise<Found>;
  /**
   * Part `part` of picture `n` of line `line` of a session's transcript (client protocol, `remote_picture`): the picture as the host cut and masked it, the answer shaped like
   * a file's part. Settles at once as `unsupported` where the connection does not speak `remote_transcript_pictures` (no ask is sent, none is waited for). Absent: the source has none.
   */
  picture?(hostId: string, session: string, line: number, n: number, part: number): Promise<FilePart>;
  /** What a session already holds that its lines do not (the scripted host's way to open on a turn the person ended). */
  seed?(key: string): { readonly markers?: readonly Marker[] };
  /** Stops anything the source runs on its own (timers). */
  dispose(): void;
}

export const EMPTY: Snapshot = { hosts: [], sessions: [], asks: [], loaded: false, unavailable: false };
