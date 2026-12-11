// Remote in your Sylo's Durable Object (client protocol, rules 843 to 848): the person's coding runs and sessions on their hosts. A device lists
// them, reads them, gives them words, starts a run and ends its turn (`remote_*`); a host reports a run's state and the questions it asks before a
// tool (`host_code`). Everything is carried out as the device-host spec's `code_*` ops, as the person's own calls (origin `turn`, while keys are
// held), on the one host the frame names. What a session said stays on its host and is read when asked; this keeps only the runs it started
// (folder and first line, sealed), their state, and the questions open, which are in memory alone.

import type { CodingHit, CodingHost, CodingQuery, CodingResume, CodingStart, CodingWords, HostAnswer, HostArg, HostCall, WordsTarget } from "@sylo/cli/context";
import { ATTACH_WINDOW, type Hosts, hostName, MAY_HAVE_RUN, type Work } from "@sylo/loop/hosts";
import { maskPaymentNumbers } from "@sylo/loop/keep";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Cap } from "@sylo/protocol/client/caps";
import {
  type HostCodeFrame,
  type ListedHost,
  MAX_REMOTE_FOLDER_ENTRIES,
  MAX_REMOTE_FOLDERS,
  MAX_REMOTE_FOUND,
  MAX_REMOTE_TASK_MS,
  MAX_REMOTE_TASK_TEXT,
  MAX_REMOTE_TASK_TOKENS,
  MAX_REMOTE_TASK_USES,
  MAX_REMOTE_TASKS,
  type RemoteAttachStageFrame,
  type RemoteAway,
  type RemoteElsewhereProgram,
  type RemoteFileFindFrame,
  type RemoteFileFoundFrame,
  type RemoteFileFrame,
  type RemoteFilePartFrame,
  type RemoteFolder,
  type RemoteFolderAccess,
  type RemoteFolderFrame,
  type RemoteFolderOpenFrame,
  type RemoteFoldersFrame,
  type RemoteInterruptFrame,
  type RemoteListFrame,
  type RemoteMarkFrame,
  type RemoteModelsFrame,
  type RemoteMoveFrame,
  type RemotePeerAllowFrame,
  type RemotePictureFrame,
  type RemoteReadFrame,
  type RemoteSendFrame,
  type RemoteSetupFrame,
  type RemoteSetupState,
  type RemoteStartFrame,
  remoteElsewherePrograms,
  remoteFileFoundFrameSchema,
  remoteFilePartFrameSchema,
  remoteFolderAccessPlaces,
  remoteFolderFrameSchema,
  remoteFolderSchema,
  remoteSetupFixOf,
  remoteSetupStates,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { REMOTE_ASK_WAIT_MS, REMOTE_CALL_MS, REMOTE_LINE_WAIT_MS } from "@sylo/protocol/client/remote-budget";
import { MAX_MODEL_DESCRIPTION, MAX_MODEL_NAME, MAX_MODEL_VALUE, MAX_REMOTE_MODELS, MODEL_VALUE } from "@sylo/protocol/client/remote-models";
import { ATTACHED_ALONE } from "@sylo/protocol/client/remote-said";
import { remoteSource, type WorkSource } from "@sylo/protocol/client/work-source";
import {
  ATTACH_KIND_BYTES,
  CODE_HOST_LABEL,
  FILE_PART_BYTES,
  fitText,
  MAX_ATTACH_MESSAGE_BYTES,
  MAX_ATTACHED,
  MAX_ATTACHED_BEFORE_EIGHT,
  type Origin,
} from "@sylo/protocol/host/ops";
import { MAX_OP_ROWS, MAX_OP_TARGET, MAX_OP_TEXT, type OpRow, opLedgerSchema, opWords } from "@sylo/protocol/work-ledger";
import { maskCredentials } from "./credential-mask.ts";
import { type Log, logEvent } from "./log.ts";
import { NO_JOURNAL, type RemoteJournalReport, type RemoteJournalSink } from "./remote-journal.ts";
import type { RemoteLaneSink } from "./remote-lanes.ts";
import type { MarkLookup } from "./remote-marks.ts";
import { SaidLedger, type SaidMarks } from "./remote-said.ts";
import type { PutOpen, PutOutcome } from "./remote-stream.ts";
import { type RecordContext, SealedStoreLocked, type Sealer } from "./sealed-store.ts";
import type { ControlStep, ControlTarget } from "./session-control.ts";

/** Where the runs are kept, sealed, in the object's key-value storage. */
const KEY = "remote.runs";
/**
 * When the box last went, and its host's id: content-free, so it holds until the kept runs can be read and the ones it took are ended. Kept, as
 * taking it again ends nothing more: a run heard of since is newer than it.
 */
const BOX_ENDED_KEY = "remote.boxEnded";
const recordContext = (): RecordContext => ({ use: "record", scope: "core", kind: "remote-runs", id: "state", version: 1 });

/** The most runs kept (ended ones go first), starts remembered, and sessions a host listed that reports may name. */
export const MAX_RUNS = 100;
export const MAX_STARTS = 200;
const MAX_SESSIONS = 200;
/** The most of Sylo's words a command gives its model: a `done` result's text (the device-host spec, rule 12). */
const MAX_ANSWER = 20_000;
/** A run that ended is forgotten after this long. */
export const RUN_KEPT_MS = 7 * 24 * 60 * 60_000;
const MAX_SPENT = 64;
/** The minor of a host that takes `key` on `code_run` (device host version 1.4, rule 73). A host from before it refuses a member it doesn't know. */
const HOST_KEY_MINOR = 91;
/** A start's key (device-host spec, rule 73): 8 to 64 characters of `A-Za-z0-9_-`, the request's id when that is one. */
const START_KEY = /^[A-Za-z0-9_-]{8,64}$/u;
const RUN_ID = /^r[0-9a-f]{16}$/u;
/** The id a run that carries an ended session on is started under, apart from a `remote_start`'s own request ids. */
const carryId = (requestId: string): string => `resume:${requestId}`;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** What a command reads when its call could not be made at all, or names a run or a question this object doesn't hold. */
const FAILED: HostAnswer = Object.freeze({ outcome: "refused", code: "failed" });
/** Words for a tainted run that the host did not confirm asks before every change (`code_ask`) are not sent. */
const ASKS_REFUSED: Refusal = Object.freeze({ outcome: "refused", code: "not_allowed", detail: "asks" });
/** Some of the messages a call carries reached its target while it waited: it sends none of them. */
const STALE: Refusal = Object.freeze({ outcome: "refused", code: "not_allowed", detail: "stale" });
/** More pictures and files than a computer takes (device-host change `host-attach-eight`): it needs an update, or fewer are sent. */
const ATTACH_COUNT_REFUSED: Refusal = Object.freeze({ outcome: "refused", code: "unsupported", detail: "attach_count" });
const NOT_FOUND: HostAnswer = Object.freeze({ outcome: "refused", code: "not_found" });
/** Words may have gone and the edge was not told whether they did (the call left and nothing came back, or the computer could not say): the person is told it is unconfirmed. */
/**
 * The words a file was read as, with the file's own end back when that is all the reading took off: reading drops a text file's last line break, which ran the file's last word into the
 * words that follow it on the computer, and made its size one byte short of the file's. A file the reading changed in any other way goes as read.
 */
export function wordsAsKept(words: string, main: Uint8Array): string {
  // not UTF-8 when decoding and encoding again does not give the bytes back
  const raw = new TextDecoder().decode(main);
  if (new TextEncoder().encode(raw).length !== main.length) {
    return words;
  }
  return raw !== words && raw.trimEnd() === words && /^\s*$/.test(raw.slice(words.length)) ? raw : words;
}

/** The `attached` argument of words that follow files: the ids of those handed over, else those named (a check names them and hands nothing over). */
function attachedOf(handing: readonly { readonly id: string }[] | undefined, named: readonly string[] | undefined): { attached?: string } {
  const ids = handing === undefined ? named : handing.map((each) => each.id);
  return ids === undefined ? {} : { attached: ids.join(",") };
}

/**
 * What a words call's answer is told as. No answer, or one that says the call may have run (its computer connected again and it did not come back on the connection it went on;
 * rule 81), is `unconfirmed` once the call left; a time that ran out after it left is too; a keyed check that found no words written is `not_sent`.
 */
function wordsAnswer(answer: HostAnswer | undefined, keyed: boolean, wentOut: boolean): HostAnswer | undefined {
  if (answer === MAY_HAVE_RUN) {
    return UNCONFIRMED;
  }
  if (answer === undefined) {
    return wentOut ? UNCONFIRMED : undefined;
  }
  // The call left and its time ran out before the computer answered: the words may have gone. (A budget that ran out before the call left is the budget's own answer.)
  if (answer === OVER) {
    return keyed || wentOut ? UNCONFIRMED : answer;
  }
  return nothingWritten(answer, keyed) ?? answer;
}

/**
 * A computer past its commit point answers every refusal as `failed`. Two of them say that nothing was written, so they are refusals whichever outcome came: a keyed check that
 * found no words (a send behind a start asks first, and goes only on this), and words a session holds for the person's approval (the app then offers Allow).
 */
function nothingWritten(answer: HostAnswer, keyed: boolean): HostAnswer | undefined {
  if (answer.outcome !== "refused" && answer.outcome !== "failed") {
    return undefined;
  }
  if (keyed && answer.code === "not_found" && answer.detail === "not_sent") {
    return { outcome: "refused", code: "not_sent" };
  }
  const held = answer.code === "not_allowed" && (answer.detail === "held" || answer.detail === "held_inbound");
  return held ? { outcome: "refused", code: "not_allowed", detail: answer.detail } : undefined;
}

/** The part of a send frame that says it is one of an earlier try's: the id it is kept under, and whether it asks again or only checks. */
function onceOf(frame: RemoteSendFrame): { readonly requestId: string; readonly again?: "send" | "check" } {
  return { requestId: frame.requestId, ...(frame.again === undefined ? {} : { again: frame.again }) };
}

/**
 * The answer to words asked again whose files are no longer kept here (`not_found`): the first try may have written them with the files, and this one cannot
 * hand the files over, so it says it cannot tell and sends nothing, never the words without their files.
 */
function gone(refusal: Refusal, options: CallOptions): Refusal | HostAnswer {
  return options.once?.again === "send" && refusal.code === "not_found" ? UNCONFIRMED : refusal;
}

/** What a check answers when only a start could have made the words' run and none is kept: it cannot tell. */
const UNCONFIRMED_RESULT: Result = Object.freeze({ outcome: "failed", code: "failed", detail: "unconfirmed" });
/** The `folder` a call carries to a computer that speaks first when this object has not heard the session's: a hint the computer ignores, as it finds the session by its id. */
const FIRST_FOLDER = "~";
/** How long a staged attachment counts as held: a little under the computer's own 10 minutes, so a part it let go of is handed over again. */
const STAGED_TTL_MS = 9 * 60_000;
/** The key a staged attachment is kept under: it is bound to its computer, session and folder. */
const stagedKey = (hostId: string, session: string, folder: string, attach: string): string => `${hostId}\u0000${session}\u0000${folder}\u0000${attach}`;
const UNCONFIRMED: HostAnswer = Object.freeze({ outcome: "failed", code: "failed", detail: "unconfirmed" });
// The marks that make text read other than it runs or show nothing: every control character but the tab and the line breaks, every format character (explicit
// bidi controls, the direction marks, zero-width and word-joining marks, the soft hyphen, tags), joiners and variation selectors, the blank braille cell, fillers,
// every space but the plain one (a no-break or wide space draws as a space, yet a shell reads it as a letter, so a `#` after one is no comment), and a long run of
// combining marks (stacked, they draw over the lines around them). A joiner (ZWJ) and the emoji variation selector (VS16) pass only inside an emoji
// sequence, where they are what makes the picture; anywhere else they sit invisibly in a word.
const HIDDEN_MARKS =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: the class lists the marks that show nothing, variation selectors included, because they are refused
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u3164\uFFA0\u{1bca0}-\u{1bca3}\u{e0100}-\u{e01ef}]|\u034F|(?!\u0020)\p{Zs}|[\p{Mn}\p{Me}]{5}/u;
/** Whether text holds a mark that shows nothing or changes how it reads, outside an emoji sequence (`emoji` false: nowhere). */
export function hasHiddenMark(text: string, emoji = true): boolean {
  // The joiner and the picture selector where they belong: a joiner between two pictures (a skin tone or the selector may follow the first), and the selector
  // after a picture or a keycap's digit.
  const shown = (
    emoji
      ? text.replace(
          /(?<=\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?)\u200D(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\uFE0F|(?<=[0-9#*])\uFE0F(?=\u20E3)/gu,
          "",
        )
      : text
  ).replace(/[\t\n\r]/gu, ""); // the controls that are ordinary in a command: the tab and the line breaks
  return HIDDEN_MARKS.test(shown);
}
/**
 * The most commands (calls of the `sylo` tool by a run's model) this object holds at once, finished ones included until the host says they are over, so a
 * report told again after a reconnect never runs one twice (the device-host spec, rule 56, item 5).
 */
const MAX_COMMANDS = 64;
/** A command is given this long, a little under the host's own wait of 120 seconds for the answer. */
const COMMAND_MS = 110_000;
/** What the model reads when the object has nothing to run a command line with yet, and when the run is over. */
const COMMANDS_OFF = "Sylo commands are not available in Code yet, so nothing ran.";
const COMMAND_EMPTY = "(Sylo gave no words.)";
/** At most one notification for a run or a session in this time (rule 847). */
export const NOTIFY_EVERY_MS = 60_000;
const SESSION_LIST = 50;

/**
 * The most a device's list holds, newest first. A run that has not ended always keeps its place, then a session of the person's own that a program still runs
 * (quiet between turns, it is older than the newest that are over), then the most recent of the rest: the list is cut by what is gone, never by what still goes,
 * so a live session never drops out of one list and back into the next as others pass it.
 */
export const cutList = <T extends { readonly run?: string; readonly state: RemoteState; readonly at: number }>(
  listed: readonly T[],
  max = SESSION_LIST,
): T[] => {
  if (listed.length <= max) {
    return [...listed];
  }
  const goes = (each: T): boolean => each.state !== "ended";
  const kept = new Set<T>(listed.filter((each) => each.run !== undefined && goes(each)).slice(0, max));
  for (const each of listed) {
    if (kept.size >= max) {
      break;
    }
    if (goes(each)) {
      kept.add(each);
    }
  }
  for (const each of listed) {
    if (kept.size >= max) {
      break;
    }
    kept.add(each);
  }
  return listed.filter((each) => kept.has(each));
};
/** How long the look at where a session ends, before words are sent to it, waits for the host. */
export const NEWEST_MS = 2000;
/** How long a host's session listing serves the asks that follow it. */
const SESSIONS_CACHE_MS = 5000;
/** A host's last good listing stands in for a fresh one that came back busy or over budget, this long: a slow computer is not an absent one. */
const SESSIONS_STALE_MS = 120_000;
// A call for the person waits for its turn in the computer's line at most `REMOTE_LINE_WAIT_MS` (then `busy`), and once it has gone out `REMOTE_CALL_MS` (then it is
// cancelled and `budget`): the chain of waits is written once, in `remote-budget.ts`.
/** How long a setup waits for the host (`code_setup`'s base budget, device-host rule 114): the program's own commands can take tens of seconds. */
const SETUP_MS = 180_000;
/** The least time between two `sign_in` asks for one host: each opens a Terminal window on the person's computer. */
const SIGN_IN_GAP_MS = 15_000;
/** Reports kept while the keys are away. */
const MAX_HELD = 32;
const FOLDER_POINTS = 256;
const TITLE_POINTS = 80;
/**
 * The most code points of one host line the edge carries: a page's whole size, so the first line of a page always fits and a read never sticks (rule 844). A
 * connection that does not speak `remote_prose` is sent lines of at most 2000 (`withoutRemoteProse`). Masking can lengthen text, so this is the backstop.
 */
export const LINE_POINTS = 12_000;
const LINES_MAX = 60;
export const LINES_POINTS = 12_000;

export type RemoteState = "working" | "waiting" | "asking" | "needs_computer" | "ended";
type ListedState = RemoteState | "offline";

/** A coding run this object started: kept sealed. */
interface RunRecord {
  readonly run: string;
  readonly hostId: string;
  readonly folder: string;
  readonly title: string;
  state: RemoteState;
  at: number;
  cursor: number;
  exit?: number;
  /** The highest `seq` a host report of it held (client protocol 1.91), 0 before any. */
  seq: number;
  /**
   * Sticky: the run was started or fed on a host that limited work wrote (`steeredOnBox`), or it read content from outside itself (`readsOutside`). Its tool
   * requests are denied, never allowed, with no card.
   * A record kept before this field existed is clean.
   */
  tainted?: true;
  /**
   * The host confirmed (`code_ask`) that the run asks before every change, in whatever mode it was started, and keeps it so for the life of the run. A tainted run is let
   * nothing (no outside read allowed, no words sent) until this is set. A record kept before this field existed has none: it is asked again at its next send.
   */
  asks?: true;
  /**
   * The host said, in the answer to the start, that the run's shell is in the program's box (the line `Shell: boxed.`, `SHELL_BOXED`; rule 175): no network of its own, one
   * door out that is a request (`SandboxNetworkAccess`). Only then is a shell command not a read from outside. Absent for an old host, a program too old to box, and a record
   * kept before this field existed: every shell command of such a run is read as outside, which taints it.
   */
  readonly shell?: "boxed";
  /** The session this run carries on (rule 844, client protocol 1.239): set only by a carry-on, absent in records kept before it. */
  readonly resumes?: string;
  /**
   * The session a session-first start (`code_run` with `session`) made under the device's id, kept only for a computer that lists `code_session_first` and not
   * `code_session_runs` (change `host-runs-by-session`): such a computer refuses by id a session its own run writes, so the words and reads of that session go by this run.
   */
  readonly session?: string;
  /** The run was started to ask nothing before a tool (rule 844): only a device's own words go to it, never a command's. */
  readonly unasked?: true;
  /**
   * The chat whose work started it (`chatOfSource`): the side chat's thread, the main chat as `""`. Absent for a run a device started itself, and for one a routine or an
   * app started, so no chat is ever taken to have started it (`liveRunsOf`). A record kept before this field existed has none.
   */
  readonly chat?: string;
  /**
   * The seqs of the person's messages whose words reached this run through a command (a start, a send or a carry-on that gave it their message word for word), the last
   * `HEARD_KEPT`. A message of theirs reaches a run once (`RemoteDesk.heardBy`); the work's own words and a device's own frame never touch it. A record kept before this field
   * existed has none.
   */
  heard?: number[];
}

/** What `RemoteDesk.#claim` decides: the messages all went (`again`), only some did (`stale`: the text no longer matches what is left to send), or the call may go. */
type Claim = { readonly again: string | undefined } | { readonly stale: true } | { readonly hold: Hold | undefined };

/** A start that did not make a run, marked `went` when its call left and nothing said that no run began (it threw, timed out, or its answer was lost). */
function mayHaveBegun(settled: Result, answer: HostAnswer | undefined, wentOut: boolean): Result {
  return settled.outcome !== "ok" && wentOut && (answer === undefined || answer.outcome !== "refused") ? { ...settled, went: true } : settled;
}

/** A reservation of the person's messages on a target for a call under way (`RemoteDesk.#claim`): `end` with the run they reached keeps them there, with none lets them go. */
interface Hold {
  end(run: string | undefined): void;
}

/** The folders of `records` as a reply names them, once each, in the order given: whitespace made single and cut to `TITLE_POINTS`. */
function placesOf(records: readonly { readonly folder: string }[]): string[] {
  return [...new Set(records.map((record) => Array.from(record.folder.replace(/\s+/gu, " ").trim()).slice(0, TITLE_POINTS).join("")))];
}

/** A folder as it is compared: without the slashes that end it. */
function bareFolder(folder: string): string {
  return folder.replace(/\/+$/u, "");
}

/** The most seqs of the person's messages a run keeps as having reached it. */
const HEARD_KEPT = 64;
/** A run on a computer that is away is still taken to be reachable this long after it was last heard from (`RemoteDesk.liveRunsOf`). */
export const RUN_LIVE_MS = 6 * 60 * 60_000;

/**
 * The seqs of the person's own messages a command call carries to a run or a session (`remoteSessions` sets it, and nothing else): the call's text is those messages' words,
 * word for word (`theirWordsText`), which the desk then gives a run once. A call of the work's own words carries none.
 */
export interface Heard {
  readonly seqs: readonly number[];
}

/**
 * The chat a piece of work belongs to, from the source the loop gave it: a turn's or a task's that a turn started is in the thread it answered in (the main chat as `""`).
 * None for work that is no chat's, a routine's or an app's, and for no source.
 */
export function chatOfSource(source: WorkSource | undefined): string | undefined {
  return source?.app === "chat" ? (source.thread ?? "") : undefined;
}

/** The line of the start's answer in which the host says the run's shell is boxed (the device-host spec, rule 43): the whole line, nothing else on it. */
const SHELL_BOXED = /^Shell: boxed\.$/mu;

/** The tool the program names for a host its shell's box would reach: its one way out, answered by the person (the device-host spec, rule 43). */
// biome-ignore lint/security/noSecrets: a tool's name, no secret.
const DOOR_TOOL = "SandboxNetworkAccess";

/**
 * The tools that read nothing from outside the person's computer: files in the run's folder, its own notes and plans (the tool names Claude Code and Codex report). Anything not
 * listed brings in what someone else wrote, or may: a page fetched, a search, an answer from an MCP server, the box's door, a tool this code has not met.
 */
const LOCAL_TOOLS =
  /^(?:Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|LS|TodoWrite|Task|BashOutput|KillShell|KillBash|EnterPlanMode|ExitPlanMode|Agent|AskUserQuestion|TaskCreate|TaskGet|TaskList|TaskUpdate|TaskOutput|TaskStop|codex\.file_change|codex\.question)$/u;

/**
 * Whether a tool request is the run reading from outside by itself (rule 175), and why: `network` for a request to reach a host (the box's door, or a Codex command that asks for
 * the network), `shell` for a shell command of a run whose host did not say the shell is boxed (it may fetch anything), `tool` for any other tool that is not a local one. A `Bash`
 * command of a boxed run is local: the box has no network, and what leaves it is a request of its own. A Codex command is never local, whatever the record says: Codex runs what
 * stays in its sandbox with no request, so a request for a command is one for running it outside the sandbox. No command is parsed; the input is looked at only for a Codex
 * command's `network` member.
 */
function readsOutside(record: Pick<RunRecord, "shell">, tool: string, input: string): "tool" | "network" | "shell" | undefined {
  if (tool === DOOR_TOOL) {
    return "network";
  }
  if (tool === "codex.command") {
    return hasMember(input, "network") ? "network" : "shell";
  }
  if (tool === "Bash") {
    return record.shell === "boxed" ? undefined : "shell";
  }
  return LOCAL_TOOLS.test(tool) ? undefined : "tool";
}

/** The record's `shell` for a start's answer: `boxed` only when the host said so on a line of its own. */
function shellOf(answer: string): { readonly shell?: "boxed" } {
  return SHELL_BOXED.test(answer) ? { shell: "boxed" } : {};
}

/** Whether the JSON text `input` is an object with the member `name`; text that is not is taken not to have it. */
function hasMember(input: string, name: string): boolean {
  try {
    const parsed: unknown = JSON.parse(input);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && name in parsed;
  } catch {
    return false;
  }
}

interface Saved {
  readonly runs: RunRecord[];
  /** `remote_start` request ids and the run each started, so a retried start is the same run. */
  readonly starts: [string, string][];
  /** The messages of the person's a start or carry-on may have given a session (the call left and no answer came back), by the target's key and when: `RemoteDesk.#lost`. */
  readonly lost?: [string, { readonly seqs: number[]; readonly at: number }][];
}

/** A question open on a run, in memory only: its tool and input go to the approval card alone. */
interface OpenRequest {
  readonly request: string;
  readonly bytes: Uint8Array;
  readonly tool: string;
  readonly input: string;
  readonly hash: string;
  readonly waitMs: number;
  readonly openedAt: number;
}

interface SessionKnown {
  readonly hostId: string;
  readonly folder: string;
  readonly title: string;
  /** False for a session the host lists whose folder is not turned on for Coding sessions: the host reads, sends to and carries on no such session (device-host spec, rule 62). */
  readonly readable: boolean;
  at: number;
  state: RemoteState;
  seq: number;
  /** The number of the latest line a read of it found. */
  cursor?: number;
  /** Where it ends was asked of the host before words were sent, and not answered in time: not asked again for this session while this object lives. */
  looked?: true;
  /** The host's last listing that asked for it (`code-sessions-typed-words`) marked it `typed words only`; kept until such a listing says otherwise, so a send to it is refused before the host. */
  unasked?: true;
}

/** A run or a session as both a device's list and `sylo remote` see it: the folder whole, the state as last told, and whether its host is connected. */
export interface Gathered {
  readonly hostId: string;
  readonly run?: string;
  readonly session?: string;
  /** A run's earlier session, when it carries one on (rule 844). */
  readonly resumes?: string;
  readonly folder: string;
  readonly title: string;
  readonly state: RemoteState;
  readonly online: boolean;
  readonly at: number;
  readonly cursor?: number;
  /** `false` for a session of the person's the host lists and does not read (rule 62): only a device's list tells of it, never a command. */
  readonly readable?: false;
  /** The macOS-guarded place that session's folder is in (capability `remote_machine`), only with `readable` false. */
  readonly access?: RemoteFolderAccess;
  /** A run whose tool requests are denied (`RunRecord.tainted`), whoever tainted it: work that read outside content, or its own first web or MCP request. */
  readonly tainted?: true;
  /** A run started to ask nothing before a tool (rule 844). */
  readonly unasked?: true;
  /** Another program is writing that session now (capability `remote_elsewhere`), and which when the host knows. */
  readonly elsewhere?: { readonly program?: RemoteElsewhereProgram };
  /** Words to it go through the program that owns it (capability `remote_deliver`, device-host rule 124). */
  readonly deliver?: true;
  /** The program that owns it takes a release of it (capability `remote_move`): a move here is offered, else a copy. */
  readonly release?: true;
  /** A run's open questions: each request's id and the tool's name, which the model may read; never the input. */
  readonly asking: readonly { readonly request: string; readonly tool: string }[];
}

/** One page of a run's or a session's lines as `sylo remote read` gives it, with the state the read found. */
export interface ReadPage {
  readonly state: RemoteState;
  readonly lines: readonly { readonly number: number; readonly text: string }[];
  readonly cursor: number;
  readonly more: boolean;
  /** The session's background tasks and the model it last answered with, as its host named them (absent when it named none, as an older host). */
  readonly tasks?: readonly RemoteTask[];
  readonly model?: string;
}

/** What a host found for `sylo remote search`: its own line about how much it searched, and the hits as it gave them. */
export interface SearchPage {
  readonly searched: string;
  readonly hits: readonly CodingHit[];
}

/** How a call for the person goes out: its idempotency key, how long it may take, and the work's origin (`turn` for a device's own frames). */
interface CallOptions {
  readonly key?: string;
  readonly signal?: AbortSignal;
  /** The person's own answer to a host, which goes ahead of the calls waiting in its line (`Hosts.callOn`). */
  readonly first?: boolean;
  /** A later part of a file or picture whose first part the host counted: not counted in the host's minute again (`CallOnOptions.continues`). */
  readonly continues?: true;
  readonly origin?: Origin;
  /** The run this call starts, or the one it sends words into, is on a host that limited work wrote (`CommandCall.steered`): it is tainted (`RunRecord.tainted`). */
  readonly steered?: boolean;
  /** The words of the call are your Sylo's own (`BySylo`): kept, so a read can mark their line. */
  readonly bySylo?: BySylo;
  /** The words of a send into a session of theirs are the person's own ask (`CommandCall.asked`): sent with `asked` to a computer that takes it. */
  readonly asked?: true;
  /** Lab only: the words of a send into a session of theirs go as `code_session_type` whoever wrote them (`CommandCall.typesWords`). */
  readonly typesWords?: true;
  /** Lab only: the `code_session_type` call alone goes with origin `turn` (`CommandCall.typedAs`); every other call keeps `origin`. */
  readonly typedAs?: "turn";
  /** Called once when the call has gone out to its host (`HostCallOptions.sent`), so a caller can tell a call that never left from one that may have gone. */
  readonly onSent?: () => void;
  /**
   * The call is a frame the person sent from a full device or a signed-in browser (the codec lets only those through), which `Hosts` requires of an op the table marks person-only (`code_setup`, `code_session_type`).
   * Set by `#setupOn` and by `#sendWords` for a session's words, and nothing else: the commands, the model's tools and the routines reach `#call` without
   * it, and a person-only op is refused them whatever they name.
   */
  readonly person?: true;
  /** A work that outlives this call, which the caller ends: the parts of one file are read on one work (device-host spec, rule 116). */
  readonly work?: Work;
  /**
   * The words of this call are a person's `remote_send` (client protocol, capability `remote_send_once`): the request they are asked under, and what an ask again is
   * (`again`: `send` asks them to go under the same key, `check` only whether they did). `#give` turns it into the computer's key for a computer that lists `code_session_once`.
   */
  readonly once?: { readonly requestId: string; readonly again?: "send" | "check" };
  /** The key the computer writes the words under, once, and whether the call only checks it (device-host change `host-send-once`); set by `#give`, read where the words go. */
  readonly hostKey?: { readonly key: string; readonly check: boolean };
  /** The call ends as one that may have run when its computer next connects, rather than at its budget (`CallOnOptions.untilReconnect`); set by `#words` for a keyed write alone. */
  readonly untilReconnect?: true;
}

/** How long a file read in parts may sit unasked before its work is let go, and the most files one device holds open at a time. */
export const FILE_IDLE_MS = 60_000;
/** Capability `remote_follow` (client protocol, rule 844): a read with `follow` keeps a socket told for this long, the host's own lease; the edge asks the host once in `FOLLOW_CALL_MS`. */
export const FOLLOW_LEASE_MS = 120_000;
export const FOLLOW_CALL_MS = 60_000;
/** The sessions one socket may be told of at once; the oldest is let go for a newer. */
const FOLLOWS_PER_SOCKET = 16;
export const FILES_OPEN = 4;

/** A file being read in parts, and the work the host holds it on. */
interface FileRead {
  readonly work: Work;
  at: number;
}

/** A command's call: the turn's or task's signal, and its origin, which the host's own rules read (the device-host spec, rule 30). */
export interface CommandCall {
  readonly signal: AbortSignal;
  readonly origin: Origin;
  /** The run is on a host whose folder limited work wrote (`steeredOnBox`): a place, not words, so the person's own words do not cure it. The run is tainted. */
  readonly steered: boolean;
  /** Set by the commands' view of the desk alone (`remoteSessions`): the words this call gives a session are your Sylo's own. */
  readonly bySylo?: BySylo;
  /**
   * Set by the commands' view of the desk alone (`remoteSessions`, `sendAskedNow`), on the words of a send into a session of the person's own: the person's own message in a turn
   * that read nothing from outside asked for them (device-host change `host-send-asked`). The computer then does not hold them to the guard of a session that asks nothing before it
   * acts; it holds them to every other refusal. Honoured only for the person's turn, and never for a run of Sylo's.
   */
  readonly asked?: true;
  /**
   * Set by `remoteSessions` alone: the words go as `code_session_type`, so a session that asks nothing takes them (change `lab-sylo-types-words`).
   */
  readonly typesWords?: true;
  /** Lab only, set by `remoteSessions` alone for a task carrying the person's ask: its `code_session_type` call goes as the turn it carries; its listings and reads keep `origin`. */
  readonly typedAs?: "turn";
  /** The person's messages the call's words carry (`Heard`), set by `remoteSessions` alone; a device's own frame carries none, and the ledger is for commands only. */
  readonly heard?: Heard;
}

/**
 * Words that are your Sylo's own, not typed by the person (capability `remote_by_sylo`): `source` is the work that asked, when it is known. Only `remoteSessions`
 * passes it, for `sylo remote send`, `start` and `resume`; a device's `remote_*` frame never does, so the person's own words are never marked as Sylo's.
 */
export interface BySylo {
  readonly source: WorkSource | undefined;
}

/**
 * What the desk took of a message that is plainly a stop or an interrupt (`RemoteDesk.controlFromChat`), kept with the message until its reply is said (`PendingControl`):
 * the run to act on and the steps to make, or, when the chat has two or more live runs, those runs and no step (the desk only asks which).
 */
export interface ControlPlan {
  /** The chat the message was written in: the main chat as `""`. */
  readonly chat: string;
  /** One run to make the steps on, or two or more to ask about. Ids only: the folder and the computer are read from the runs when the reply is built. */
  readonly runs: readonly string[];
  /** The steps, in the order said; none when the desk asks which run. */
  readonly steps: readonly ControlStep[];
  /**
   * Where a loop mode is in effect and the chat had two or more live runs: the other runs of the chat, which keep going, named in the reply. `runs` is then the one run
   * that was most recently active. Absent otherwise, so a plan taken without a mode is as it always was.
   */
  readonly others?: readonly string[];
}

/** What a step of a control came to, from the host's answer alone. */
export type ControlOutcome = "interrupted" | "idle" | "stopped" | "ended" | "unreached";

/** The steps of a taken message that finished, in order, kept as each does so that a restart makes the rest and no step twice (`ChatControl.carryOut`). */
export interface ControlProgress {
  /** What the steps already made came to. */
  readonly did: readonly ControlOutcome[];
  /** Called with all of them each time a step finishes. */
  readonly save: (did: readonly ControlOutcome[]) => void;
}

/** The calls a message of the person's that is plainly a stop or an interrupt makes (`RemoteDesk.controlFromChat`): `carryOut` makes them and answers with the reply they get. */
export interface ChatControl {
  readonly plan: ControlPlan;
  readonly carryOut: (seq: number, progress?: ControlProgress) => Promise<string>;
}

/**
 * The two sentences a host says that the edge reads, in one place for both hosts (`code-host/src/ops.rs` and `hands/exec.rs` write each as `The run <id> <words>.`;
 * `host-words.test.ts` reads both files and fails when either no longer says them). An interrupt of a run that was not in a turn goes nowhere, and a stop of a run that was
 * not running stops nothing: neither is what a line may claim it did.
 */
export const HOST_WORDS = Object.freeze({
  notWorking: Object.freeze({ words: "was not working, so nothing was sent", read: /\bwas not working, so nothing was sent\b/u }),
  notRunning: Object.freeze({ words: "was not running", read: /\bwas not running\b/u }),
});

/** What keeps the runs: the object's sealer, or for a dev user's plaintext Sylo, which keeps everything in its own storage, a pass-through. */
export type RunKeeper = Pick<Sealer, "seal" | "open">;

/** A dev user's plaintext Sylo keeps its runs as it keeps all it holds: in its own storage, unsealed, for test data alone. */
export const PLAIN_KEEPER: RunKeeper = Object.freeze({
  seal: (_ctx: RecordContext, plaintext: Uint8Array) => plaintext,
  open: (_ctx: RecordContext, kept: Uint8Array) => kept,
});

/**
 * Your Sylo's own computer, its box, as Remote reaches the code host in it (the client protocol, rule 889): offered while a box here may start,
 * brought up by a start aimed at it, and held up by each of its runs until the run ends.
 */
export interface BoxCoding {
  /** The box's host's id, linked, while a box here has one to offer; undefined otherwise. */
  hostId(): string | undefined;
  /** The box comes up held for `holder` (a run, or a start until it has one) and its host connects: false when either didn't. */
  hold(holder: string): Promise<boolean>;
  /** `holder`'s hold goes: once nothing holds the box, it parks after its tail. */
  release(holder: string): Promise<void>;
}

/**
 * What runs a command line the model of a coding run wrote with the `sylo` tool (the device-host spec, rule 56, item 5; the commands spec, "Remote"): the main
 * loop's own command line, narrowed to what an outside model may use, with everything it returns made fit for that model. Gives the whole of what the model
 * reads, and never throws one. `signal` aborts when the host says the call is over or the run ended.
 */
export interface RemoteTools {
  run(call: {
    readonly hostId: string;
    readonly run: string;
    readonly call: string;
    readonly command: string;
    /**
     * Where everything this command makes (a task it starts, a to-do or note it keeps, a card it opens) came from: this session, on this computer, by an app's
     * call (client protocol, rule 1029). The desk says it from the host's report, never from the command's words, so the tools set it on the context the command
     * runs in and no flag of the line can name another.
     */
    readonly source: WorkSource;
    readonly signal: AbortSignal;
  }): Promise<string>;
}

/** A command this object holds: running, or answered and kept so a repeat of its report runs nothing; the words when the host didn't take them. */
interface CommandEntry {
  readonly run: string;
  readonly hostId: string;
  readonly abort: AbortController;
  state: "running" | "answered" | "unsent";
  words: string | undefined;
}

/** What the desk reads of a kept attachment: `AttachmentDesk.parts`, which throws `SealedStoreLocked` while the store is sealed and none when the attachment is gone. */
export interface RemoteAttachments {
  parts(id: string): Promise<
    | {
        readonly ref: { readonly kind: "image" | "file"; readonly mime: string; readonly name: string };
        readonly main: Uint8Array;
        readonly words?: string;
      }
    | undefined
  >;
}

export interface RemoteHost {
  readonly hosts: Pick<Hosts, "callOn" | "opsOf" | "listed" | "ended" | "labelOf">;
  /** The box's code host, where this deployment runs one. */
  readonly box?: BoxCoding;
  /** The minor a host speaks; one older than `HOST_KEY_MINOR` takes no `key` on `code_run`. Unknown reads as new. */
  hostMinor?(hostId: string): number | undefined;
  /**
   * Whether a run on `hostId` works where limited work has written (`steeredOnBox`): read at each tool request of a run, so a run that started clean on the box's
   * host is tainted once limited work writes into its folder. Absent: no host is.
   */
  steeredOn?(hostId: string): boolean;
  /** Whether calls may go out (a sealed Sylo's only while it holds keys). */
  keysHeld(): boolean;
  /** The sealing of the object's keys, while the `core` scope is held. */
  sealer(): RunKeeper | undefined;
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  /** What runs a run's model's `sylo` calls; none until the deployment has one, and then each is answered that it isn't there. */
  tools?(): RemoteTools | undefined;
  now(): number;
  sha256(bytes: Uint8Array): Promise<Uint8Array>;
  send(socket: WebSocket, frame: ServerFrame): void;
  /** Whether a device's connection speaks the capability (`speechOf`); absent: it does not. */
  speaks?(socket: WebSocket, cap: Cap): boolean;
  /**
   * The person's devices should be told (rule 847), in the fixed words their notice has: an ask that waits on them, `id` its own (a wait is told
   * once), still waiting while `open()` says so, and `session` the key of the run or session it is about, which a notice carries for devices that read it.
   */
  notify?(why: "waiting" | "asking" | "needs_computer", ask: { readonly id: string; readonly open: () => boolean; readonly session: string }): void;
  /** A device is asked to sign in again, as every feature does when it answers `no_keys` (rule 844). */
  rekey?(): void;
  /** The person's own kept attachments (rule 548), read for a `remote_send` that names some (capability `remote_attach`); none, and such a send is refused `unsupported`. */
  readonly attachments?: RemoteAttachments;
  /** The data-plane kinds a connected host advertised (device-host rule 120), or undefined when it advertised none. */
  dataKinds?(hostId: string): readonly string[] | undefined;
  /** Sends one file to a computer as an `attach_put` channel (change `host-attach-put`): the open, the bytes as one or two binary parts, the computer's answer. Absent: none can. */
  put?(hostId: string, open: PutOpen, bytes: Uint8Array): Promise<PutOutcome>;
  readonly log?: Log;
  /** Where the day's work of each run and session is told, for the journal (`remote-journal.ts`); none until the journal's store is wired. */
  readonly journal?: RemoteJournalSink;
  /** Where the coding sessions that are lanes of the work ledger are told what became of them (the commands spec, rule 241); none where the ledger is not kept. */
  readonly lanes?: RemoteLaneSink;
  /** A run reported something numbered (any event): the Slack gateway reads a Code thread's finished messages after it (`SlackDesk.codeRan`). Ids only. */
  ran?(hostId: string, run: string): void;
  failed(error: unknown): void;
  /** Whether a device's socket is still open (default: its `readyState`); a `remote_moved` is never sent to one that is not. */
  open?(socket: WebSocket): boolean;
}

/** What a report of a host says, beside the frame: the `seq` of client protocol 1.91, which main's frame does not carry yet. */
export interface ReportExtras {
  readonly seq?: number;
  /** When the bridge received it: a question's wait counts from here, not from when the desk got to it. */
  readonly at?: number;
}

const takeoverArg = (start: RunStart): { readonly takeover?: true } => (start.takeover === true ? { takeover: true } : {});
const moveKey = (hostId: string, session: string): string => `${hostId}\u0000${session}`;
/** The words a moved session's resume is given when no takeover prompt goes in their place (change `host-session-move`: `text` is required and then ignored). */
const MOVED_HERE = "Moved here.";
/** How long a move queued for when a session is idle waits (client protocol, capability `remote_move`). */
export const MOVE_WAIT_MS = 2 * 60 * 60_000;
interface QueuedMove {
  readonly requestId: string;
  readonly hostId: string;
  readonly session: string;
  readonly until: number;
  going?: boolean;
}

type Result =
  | { readonly outcome: "ok"; readonly runId?: string; readonly delivery?: "taken" | "queued" | "held"; readonly tainted?: true; readonly again?: true }
  | Refusal;
type Refusal = {
  readonly outcome: "refused" | "failed";
  readonly code: string;
  readonly detail?: string;
  /** A start that failed after its call left with no answer that said nothing began: a run may exist (`RemoteDesk.#ledgered` keeps their messages as reached). */
  readonly went?: true;
};
/** A start, and the session of the person's it carries on when it does (the device-host spec, rule 43): never set by a `remote_start`. */
type RunStart = CodingStart & {
  readonly resume?: string;
  readonly title?: string;
  readonly attachments?: readonly string[];
  /** `resume` is a session of the person's own that the host carries on as a copy with `code_session_fork` (a running one too), not with `code_run`'s `resume`. */
  readonly fork?: true;
  /** `resume` is an ended session of the person's own that the host carries on as itself with `code_session_resume`: the run is that session, not a copy of it. */
  readonly inPlace?: true;
  /** The resume's first input is the takeover prompt of the manifest a `code_session_release` wrote (change `host-session-move`). */
  readonly takeover?: true;
  /** The id the device made for a new session (`remote_start`'s `session`, capability `code_session_first`): `code_run` takes it as `session`, and no run is kept. */
  readonly session?: string;
};
/** The op that starts a run: a copy of the person's own session is `code_session_fork`'s, which names the session `session`; any other is `code_run`'s, which names it `resume`. */
const startOp = (start: RunStart): "code_session_resume" | "code_session_fork" | "code_run" => {
  if (start.inPlace === true) {
    return "code_session_resume";
  }
  return start.fork === true ? "code_session_fork" : "code_run";
};
const resumeArg = (start: RunStart): "session" | "resume" => (start.fork === true || start.inPlace === true ? "session" : "resume");
/** What a picture or file is held for on the computer: a run (`code_attach`), a session of the person's own, or the start of one by its key (`code_session_attach`). */
type AttachFor = { readonly run: string } | { readonly session: string } | { readonly key: string };
/** What the words of a `remote_send` go with (client protocol, rule 844): the mode and model a run is told before them. */
type WordsWith = { readonly mode?: NonNullable<RemoteSendFrame["mode"]>; readonly model?: NonNullable<RemoteSendFrame["model"]> };

/** The kinds the computer's `code_attach` takes, and one attachment as it will be handed over (device-host change `host-attachments`). */
type AttachKind = keyof typeof ATTACH_KIND_BYTES;
interface Handing {
  readonly id: string;
  readonly kind: AttachKind;
  readonly name: string;
  readonly total: number;
}

const followKey = (hostId: string, session: string): string => `${hostId}\u0000${session}`;

const isRefusal = (value: unknown): value is Refusal => typeof value === "object" && value !== null && "outcome" in value && "code" in value;

/** A file's name as one line of at most 120 code points; nothing is left of a name that held only marks. */
function attachLine(name: string, kind: AttachKind): string {
  const kept = fitText(name, 120, "")
    .replace(/[\t\n]+/g, " ")
    .trim();
  return kept === "" ? kind : kept;
}

/** Where the op rows are kept, sealed, in the object's key-value storage: beside the runs, under their own id. */
const opsContext = (): RecordContext => ({ use: "record", scope: "core", kind: "remote-runs", id: "ops", version: 1 });

/** The most bytes of the kept rows once written: the sealed value stays well within what one storage value holds, and the oldest go first. */
const MAX_OP_BYTES = 256 * 1024;

/** Where an op ledger keeps its rows: the object's seals, storage and clock, as the desk has them. */
interface OpHost {
  sealer(): Pick<Sealer, "seal" | "open"> | undefined;
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  now(): number;
  log: Log;
  failed(error: unknown): void;
}

/**
 * What each host op the conversation caused did, sealed (`remote.ops`): one row per call, refused or done, written at the desk's one seam. The row is the fact a
 * reply cites; the newest `MAX_OP_ROWS` are kept. A row holds what a call named and a short line of what came back, and no words of a cause the host never
 * reported.
 */
class OpLedger {
  readonly #host: OpHost;
  #rows: OpRow[] = [];
  #next: number = 1;
  #loaded: boolean = false;
  #dirty: boolean = false;
  #unreadable: boolean = false;
  #unsaved: boolean = false;

  constructor(host: OpHost) {
    this.#host = host;
  }

  /** The rows kept, oldest first. */
  rows(): readonly OpRow[] {
    this.#load();
    return [...this.#rows];
  }

  /** Keeps one row for a host call, numbered here; the oldest go when the cap is passed. */
  keep(row: Omit<OpRow, "id">): OpRow {
    this.#load();
    const kept: OpRow = { id: `w${this.#next}`, ...row };
    this.#next += 1;
    this.#rows.push(kept);
    this.#prune();
    this.#save();
    return kept;
  }

  #prune(): void {
    if (this.#rows.length > MAX_OP_ROWS) {
      this.#rows = this.#rows.slice(this.#rows.length - MAX_OP_ROWS);
    }
    // A budget on what is written, as the said ledger keeps one: the oldest rows go first, and one row always stays.
    let bytes = this.#bytes();
    while (this.#rows.length > 1 && bytes > MAX_OP_BYTES) {
      bytes -= opRowBytes(this.#rows[0] as OpRow);
      this.#rows.shift();
    }
  }

  #bytes(): number {
    return this.#rows.reduce((sum, row) => sum + opRowBytes(row), 64);
  }

  /** Reads what was kept, once the keys allow; what happened in memory meanwhile wins. */
  #load(): void {
    const sealer = this.#host.sealer();
    if (sealer === undefined) {
      return;
    }
    if (!this.#loaded) {
      this.#loaded = this.#read(sealer);
    }
    if (this.#loaded && this.#dirty) {
      this.#prune();
      this.#save();
    }
  }

  #read(sealer: Pick<Sealer, "seal" | "open">): boolean {
    const kept = this.#host.kv.get("remote.ops");
    if (!(kept instanceof Uint8Array || kept instanceof ArrayBuffer)) {
      return true;
    }
    try {
      const saved = opLedgerSchema.parse(JSON.parse(new TextDecoder().decode(sealer.open(opsContext(), new Uint8Array(kept)))));
      // Rows written while the keys were away were numbered from 1, so they follow the saved ones: a saved row keeps its id (a reply may have cited it), and no id names two rows.
      let next = Math.max(saved.next, ...saved.rows.map((each) => Number(each.id.slice(1)) + 1));
      const later = this.#rows.map((each): OpRow => ({ ...each, id: `w${next++}` }));
      this.#rows = [...saved.rows, ...later];
      this.#next = next;
      return true;
    } catch (error) {
      this.#host.log("remote.load", { what: "ops", result: "unreadable" });
      if (!this.#unreadable) {
        this.#unreadable = true;
        this.#host.failed(error);
      }
      return false;
    }
  }

  #save(): void {
    const sealer = this.#host.sealer();
    if (sealer === undefined || !this.#loaded) {
      this.#dirty = true;
      return;
    }
    // A save that fails never fails the call that asked: the host already answered, and the row stays in memory for the next write.
    try {
      const kept = { next: this.#next, rows: this.#rows };
      this.#host.kv.put("remote.ops", sealer.seal(opsContext(), new TextEncoder().encode(JSON.stringify(kept))));
      this.#dirty = false;
      this.#unsaved = false;
    } catch (error) {
      this.#dirty = true;
      this.#host.log("remote.load", { what: "ops", result: "unsaved" });
      if (!this.#unsaved) {
        this.#unsaved = true;
        this.#host.failed(error);
      }
    }
  }
}

/**
 * The plain fact of a refusal code, in one short line that never guesses a cause the host did not report: the one table's words, the same a reply shows.
 */
const opFact = (code: string): string => opWords(code).message;

/** A row's target and text, cut to what a row holds: a long answer line never makes the sealed ledger unreadable on the next load. */
const bounded = (value: string, max: number): string => [...value].slice(0, max).join("");

/** How many bytes one row adds to the sealed value: its JSON and a comma. */
const opRowBytes = (row: OpRow): number => new TextEncoder().encode(JSON.stringify(row)).length + 1;

/**
 * Words of the person's own that the computer shows them as written (a folder's name, a project's path) and that your Sylo then reads (an op row, a folder to name back to
 * them) go through this, the one mask at the edge's boundary to the model: the host no longer masks what only the person looks at.
 */
export const forModel = (text: string): string => maskCredentials(text);

/** The first non-empty line of a done answer, as a row's own line; empty when it said nothing. */
const answerLine = (text: string | undefined): string =>
  (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";

/**
 * What a call was about, for its row: the session, run, folder or file it names, in the order a person would say it, else the op's own name.
 */
function callTarget(call: HostCall): string {
  const args = call.args as { readonly [name: string]: unknown };
  for (const name of ["session", "run", "resume", "path", "folder", "chat", "url", "app", "name", "query", "request"]) {
    const value = args[name];
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return call.op.replace(/^code_/, "").replace(/_/g, " ") || call.op;
}

export class RemoteDesk {
  readonly #host: RemoteHost;
  readonly #ops: OpLedger;
  readonly #log: Log;
  readonly #runs = new Map<string, RunRecord>();
  /**
   * The person's messages a command call has reserved on a target and not finished with, in memory only (the delivery ledger, `#claim`): target key, then each seq with the
   * promise that settles with the run it reached, or none when the call did not get through. Two calls with the same message racing find the first one's reservation.
   */
  readonly #reserved = new Map<string, Map<number, Promise<string | undefined>>>();
  #starts = new Map<string, string>();
  /**
   * The messages of the person's that a start or a carry-on may have given a session without a run to show for it (the call left and its answer was lost), by the target's key,
   * kept for `RUN_LIVE_MS` with the saved runs: a retry of the same messages there is a repeat, not a second session. A restart in the middle of a call forgets its reservation.
   */
  readonly #lost = new Map<string, { readonly seqs: number[]; readonly at: number }>();
  #loaded: boolean = false;
  #dirty: boolean = false;
  readonly #open = new Map<string, Map<string, OpenRequest>>();
  /** Questions that are over, per run, so a held or repeated report of one never opens a card. */
  readonly #spentIds = new Map<string, Map<string, "settled" | "denied">>();
  readonly #stale = new Set<string>();
  /** The `code_ask` of a run that is out (`ensureAsks`), so a second caller waits for it and no run is asked twice at once. */
  readonly #confirming = new Map<string, Promise<boolean>>();
  /** Runs whose `code_ask` failed in this process, which were stopped (`askOrStop`): not asked or stopped again until a restart, so an old host is not sent a stop per report. */
  readonly #unasked = new Set<string>();
  readonly #sessions = new Map<string, SessionKnown>();
  /** Moves queued for when a session is idle (capability `remote_move`), by host and session; in memory alone, so a restart drops them. */
  readonly #moves = new Map<string, QueuedMove>();
  #listedAt: number | undefined;
  /** The words your Sylo gave sessions, sealed (`remote.said`), to claim the `you said:` line of each when a read shows it. */
  readonly #said: SaidLedger;
  readonly #notified = new Map<string, number>();
  /** How many waits were told, so that two in one instant have ids of their own. */
  #asked = 0;
  readonly #starting = new Map<string, Promise<Result>>();
  /** The `remote_send` words being given now, by request id, each until it settles: the same request again while one is out joins it and gives nothing a second time. */
  readonly #giving = new Map<string, { readonly check: boolean; readonly done: Promise<Result> }>();
  /** The attachments staged for a session (`remote_attach_stage`), by `stagedKey`: in memory alone, as the computer holds them; one that is gone is handed over again at the send. */
  readonly #staged = new Map<string, { readonly at: number; readonly since: number | undefined; readonly total: number; readonly done: Promise<Result> }>();
  /** The calls of the `sylo` tool the host holds open, by the host's name for each; in memory alone, and never logged. */
  readonly #commands = new Map<string, CommandEntry>();
  /** The last listing each host answered, kept to stand in for a fresh one that comes back busy or over budget (`SESSIONS_STALE_MS`); dropped with a rename. */
  readonly #lastGood = new Map<string, { readonly at: number; readonly words: boolean; readonly found: FoundSession[] }>();
  /** What `code_sessions` said of each host a moment ago, so devices asking at once make one call. */
  readonly #listings = new Map<string, { readonly at: number; readonly words: boolean; readonly found: Promise<FoundSession[] | undefined> }>();
  /** The name on its way to each session's computer, by computer and session, and the newest asked for meanwhile (`named`). */
  readonly #naming = new Map<string, { want: string }>();
  /** The names already written into a session's own transcript by the catch-up (`catchUpTitles`), by computer, session and name: one write for each while this object lives. */
  readonly #titled = new Set<string>();
  /** The ops of each host connection that refused `words` of `code_sessions` as `invalid_args` (a host from before `code-sessions-typed-words`), so it is not asked again until it reconnects. */
  readonly #noTypedWords = new WeakSet<ReadonlySet<string>>();
  /** The ops of each host connection that refused `asked` of `code_session_send` as `invalid_args` (a host from before `host-send-asked`), so it is not sent it again until it reconnects. */
  readonly #noAsked = new WeakSet<ReadonlySet<string>>();
  /** The ops of each host connection that refused `person` of `code_session_type` as `invalid_args` (a host from before `host-words-by-person`), so it is not sent it again until it reconnects. */
  readonly #noPerson = new WeakSet<ReadonlySet<string>>();
  /** The op sets of hosts that refused `words-key` on `code_run` (a host from before it): the start goes without it, and the words are then drawn as before. */
  readonly #noWordsKey = new WeakSet<ReadonlySet<string>>();
  /** Reports that came while the kept runs couldn't be read (the keys are away): taken again when they come back. */
  #held: { readonly hostId: string; readonly report: HostCodeFrame; readonly extras: ReportExtras; readonly at: number }[] = [];
  #unreadable: boolean = false;
  #worked = 0;
  /** The files devices are reading part by part, by device and file: every part of one file is asked on the one work that holds it. */
  readonly #reading = new Map<string, FileRead>();
  readonly #deviceOf = new WeakMap<WebSocket, number>();
  /**
   * Capability `remote_follow`: the sessions each open socket itself read with `follow` and the host took, by host and session, with when it last did (memory only: a
   * woken object has none, and the client's next read sets them again). The one table a `grew` is told from; nothing else is told of one.
   */
  readonly #followers = new Map<WebSocket, Map<string, number>>();
  /** The host's `code_session_follow`, once for a host and session in `FOLLOW_CALL_MS`: when it was made and whether the host took it. */
  readonly #followCalls = new Map<string, { readonly at: number; readonly took: Promise<boolean> }>();
  #devices = 0;
  /** The hosts a setup is running on, and when each last had its sign-in opened (client protocol, rule 1052). */
  readonly #settingUp = new Set<string>();
  readonly #signedIn = new Map<string, number>();

  constructor(host: RemoteHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#said = new SaidLedger({ sealer: () => host.sealer(), kv: host.kv, now: () => host.now(), log: this.#log, failed: (error) => host.failed(error) });
    this.#ops = new OpLedger({ sealer: () => host.sealer(), kv: host.kv, now: () => host.now(), log: this.#log, failed: (error) => host.failed(error) });
  }

  /**
   * The last path part of the folder of each coding session a host listed in the last `withinMs`, newest first, at most `max`, without repeats: what the object already
   * holds, so no host is asked. The folder and the time are host facts; no title or line of a transcript is read.
   */
  recentFolders(withinMs: number, max: number): readonly string[] {
    const now = this.#host.now();
    const seen = [...this.#sessions.values()].filter((each) => now - each.at <= withinMs).sort((a, b) => b.at - a.at);
    const names = seen.map((each) => each.folder.replace(/\/+$/u, "").split("/").at(-1) ?? "").filter((name) => name !== "");
    return [...new Set(names)].slice(0, max);
  }

  /** When a host last answered a listing of sessions (any origin), or undefined if none has since the object woke: how old what `listedSessions` holds is. */
  listedAt(): number | undefined {
    return this.#listedAt;
  }

  /** The sessions a host listed, newest first, as host facts alone (folder, state, time): what the object already holds, so no host is asked. */
  listedSessions(): readonly { readonly hostId: string; readonly id: string; readonly folder: string; readonly state: RemoteState; readonly at: number }[] {
    return [...this.#sessions.entries()]
      .map(([id, each]) => ({ hostId: each.hostId, id, folder: each.folder, state: each.state, at: each.at }))
      .sort((a, b) => b.at - a.at);
  }

  /** What the host ops of this chat did, oldest first: the rows a reply cites (the op ledger). */
  opRows(): readonly OpRow[] {
    return this.#ops.rows();
  }

  /** A `remote_*` frame of a full device or of a browser's companion on a connection that said `remote_any_client` (the codec has refused it from any other); the account's own hosts and sessions alone. */
  async handle(
    socket: WebSocket,
    frame:
      | RemoteListFrame
      | RemoteReadFrame
      | RemoteSendFrame
      | RemoteStartFrame
      | RemoteInterruptFrame
      | RemoteAttachStageFrame
      | RemoteFileFrame
      | RemotePictureFrame
      | RemoteFolderOpenFrame
      | RemoteFileFindFrame
      | RemoteMoveFrame
      | RemoteModelsFrame
      | RemoteSetupFrame
      | RemotePeerAllowFrame
      | RemoteFoldersFrame,
  ): Promise<void> {
    const { requestId } = frame;
    try {
      switch (frame.type) {
        case "remote_list":
          // A connection that speaks `data_list_whole` has the host's own list on the data plane: a run this object kept for a computer that speaks first is no row of its list (client protocol, change `data_list_whole`).
          return this.#host.send(socket, await this.#list(requestId, this.#host.speaks?.(socket, "data_list_whole") !== true));
        case "remote_read":
          return this.#host.send(socket, await this.#read(socket, frame));
        case "remote_send":
          return this.#host.send(socket, await this.#sendAnswered(frame));
        case "remote_start":
          return this.#host.send(socket, this.#result(requestId, await this.#start(frame)));
        case "remote_interrupt":
          return this.#host.send(socket, this.#result(requestId, await this.#interrupt(frame)));
        case "remote_attach_stage":
          return this.#host.send(socket, this.#result(requestId, await this.#stage(frame)));
        case "remote_file":
        case "remote_picture":
          return this.#host.send(socket, await this.#filePart(socket, frame));
        case "remote_folder_open":
          return this.#host.send(socket, await this.#folderList(frame));
        case "remote_file_find":
          return this.#host.send(socket, await this.#fileFind(frame));
        case "remote_move":
          return this.#host.send(socket, this.#result(requestId, await this.#move(frame)));
        case "remote_models":
          return this.#host.send(socket, await this.#models(frame));
        case "remote_folders":
          return this.#host.send(socket, await this.#folders(frame));
        case "remote_setup":
          return this.#host.send(socket, await this.#setup(frame));
        case "remote_peer_allow":
          return this.#host.send(socket, this.#result(requestId, await this.#peerAllow(frame)));
      }
    } catch (error) {
      this.#host.failed(error);
      this.#host.send(
        socket,
        frame.type === "remote_setup"
          ? { type: "remote_setup_result", requestId, outcome: "failed", code: "failed" }
          : this.#result(requestId, { outcome: "failed", code: "failed" }),
      );
    }
  }

  /**
   * A device's name for a session (`remote_mark` with a `name`, rule 1079) also goes to the session's computer as `code_session_name` (device-host change
   * `host-shared-sessions`), so every program there lists it by that name, and the next list here carries it. Only a session the computer listed, on a computer that
   * lists the op (and, where it lists `code_session_title` too, as that op, which writes the name into the session's own transcript as the program's `/rename` does, so Sylo RS
   * and the program read the same name; a computer without it keeps the name in the shared record alone): any other mark (a run, a name taken away, an older or away computer) stays your Sylo's alone, as before. Nothing is answered to the device.
   */
  async named(frame: RemoteMarkFrame, elsewhere?: (session: string) => { readonly hostId: string; readonly folder: string } | undefined): Promise<void> {
    if (typeof frame.name !== "string") {
      this.#log("remote.name_skip", { why: "no_name" });
      return;
    }
    // The computer lists the live sessions first and at most 50, so an ended session of a person with many live ones is not in its list at all: the session's computer and
    // folder are then the data plane's list (which pages the whole of it), and the device's own `hostId` only the mark's key.
    const heldBefore = this.#sessions.has(frame.key);
    let known: { readonly hostId: string; readonly folder: string } | undefined;
    if (this.#canReach(frame.hostId, "code_session_name") === undefined || this.#canReach(frame.hostId, "code_session_title") === undefined) {
      // A device that lists through the data plane leaves this object's own list empty (and so does a wake): it lists again once, as every send to a session does.
      known = await this.#knownSession(frame.key, frame.hostId, undefined);
    }
    const listed = this.#sessions.get(frame.key);
    const streamed = elsewhere?.(frame.key);
    known ??= listed ?? (streamed !== undefined && cleanFolder(streamed.folder) !== undefined ? streamed : undefined);
    if (known === undefined) {
      const refusal = this.#canReach(frame.hostId, "code_session_title") ?? this.#canReach(frame.hostId, "code_session_name");
      this.#log("remote.name_skip", { why: refusal !== undefined ? refusal.code : "unknown_session", known: heldBefore });
      return;
    }
    const hostId = known.hostId;
    const nameRefusal = this.#canReach(hostId, "code_session_name");
    const titleRefusal = this.#canReach(hostId, "code_session_title");
    if (nameRefusal !== undefined && titleRefusal !== undefined) {
      this.#log("remote.name_skip", { why: nameRefusal.code, known: heldBefore });
      return;
    }
    // One name on its way per session, and the newest after it: names sent side by side could land out of order and leave the computer an older one.
    const slot = `${hostId}:${frame.key}`;
    const naming = this.#naming.get(slot);
    if (naming !== undefined) {
      naming.want = frame.name;
      this.#log("remote.name_skip", { why: "queued", known: heldBefore });
      return;
    }
    this.#log("remote.name_go", { known: heldBefore, name_op: nameRefusal === undefined, title_op: titleRefusal === undefined });
    const entry = { want: frame.name };
    this.#naming.set(slot, entry);
    try {
      for (let sent: string | undefined; sent !== entry.want; ) {
        sent = entry.want;
        await this.#sendName(hostId, frame.key, known.folder, sent);
      }
    } finally {
      this.#naming.delete(slot);
    }
  }

  /**
   * A name the person gave a session before the computer could keep it in the session's own transcript (`code_session_title`) is written there once the computer lists the op: each
   * name of `marks` whose session is known and not already listed under that name. The computer writes nothing for a name the transcript already holds, so a repeat after this object
   * restarts is harmless. Returns how many it sent.
   */
  async catchUpTitles(marks: Pick<MarkLookup, "nameOf">): Promise<number> {
    let sent = 0;
    for (const [key, known] of [...this.#sessions]) {
      const name = marks.nameOf(known.hostId, key);
      const slot = `${known.hostId}\n${key}\n${name}`;
      if (
        name === undefined ||
        name === known.title ||
        this.#titled.has(slot) ||
        this.#naming.has(`${known.hostId}:${key}`) ||
        this.#canReach(known.hostId, "code_session_title") !== undefined
      ) {
        continue;
      }
      this.#titled.add(slot);
      try {
        const answer = await this.#call(known.hostId, { op: "code_session_title", args: { session: key, folder: known.folder, name } }, { person: true });
        this.#log("remote.title_catch_up", { outcome: answer?.outcome ?? "none" });
        if (answer?.outcome === "done") {
          sent += 1;
          this.#listings.delete(known.hostId);
          this.#lastGood.delete(known.hostId);
        } else {
          this.#titled.delete(slot);
        }
      } catch (error) {
        this.#titled.delete(slot);
        this.#host.failed(error);
      }
    }
    return sent;
  }

  async #sendName(hostId: string, session: string, folder: string, name: string): Promise<void> {
    for (const op of ["code_session_name", "code_session_title"]) {
      if (this.#canReach(hostId, op) !== undefined) {
        continue;
      }
      try {
        const answer = await this.#call(hostId, { op, args: { session, folder, name } }, { person: true });
        this.#log("remote.name", { outcome: answer?.outcome ?? "none" });
        if (op === "code_session_title" && answer?.outcome === "done") {
          this.#titled.add(`${hostId}\n${session}\n${name}`);
        }
        if (answer?.outcome === "done") {
          // The listing kept for the asks that follow is older than the name: the next one asks the computer.
          this.#listings.delete(hostId);
          this.#lastGood.delete(hostId);
        }
      } catch (error) {
        this.#host.failed(error);
      }
    }
  }

  // ---- what the person asks ---------------------------------------------------------------------------------------------------------------------

  async #list(requestId: string, withRuns = true): Promise<ServerFrame> {
    if (!this.#host.keysHeld()) {
      this.#host.rekey?.();
      return this.#result(requestId, { outcome: "refused", code: "no_keys" });
    }
    this.#load();
    const { listed, away } = await this.#gather(undefined, "turn", false, withRuns);
    this.#log("remote.list", { count: Math.min(listed.length, SESSION_LIST) });
    return {
      type: "remote_sessions",
      requestId,
      // The computers whose sessions are not here (capability `remote_list_away`, rule 844): a device keeps their sessions and says why they are not listed; lowered away from a
      // connection that lacks it.
      ...(away.length === 0 ? {} : { away }),
      sessions: cutList(listed).map((each) => ({
        hostId: each.hostId,
        ...(each.run === undefined ? {} : { run: each.run, runId: each.run }),
        ...(each.session === undefined ? {} : { session: each.session }),
        ...(each.resumes === undefined ? {} : { resumes: each.resumes }),
        ...unreadMembers(each),
        ...(each.elsewhere === undefined ? {} : { elsewhere: each.elsewhere }),
        ...(each.deliver === true ? { deliver: true as const } : {}),
        ...(each.release === true ? { release: true as const } : {}),
        folder: cutFolder(each.folder),
        title: each.title,
        state: each.run !== undefined && !each.online ? awayState(each.state) : each.state,
        at: each.at,
      })),
    };
  }

  /**
   * The folders a new session can start in on one host (rule 1051): its own `code_folders`, read as the host's words and kept to what a `remote_start` takes.
   * Nothing is kept here; the names are the person's and are never logged, only the count.
   */
  async #folders(frame: RemoteFoldersFrame): Promise<ServerFrame> {
    const refused = this.#reachable(frame.hostId, "code_folders");
    if (refused !== undefined) {
      return this.#result(frame.requestId, refused);
    }
    const answer = await this.#call(frame.hostId, { op: "code_folders", args: {} }, {});
    if (answer?.outcome !== "done") {
      return this.#result(frame.requestId, this.#settle(answer));
    }
    // A computer with Remote off says so and nothing else (`off`, capability `remote_machine`): no frame, op or member of this object can switch it on.
    const off = foldersOff(answer.text);
    const folders = parseFolders(answer.text, this.#host.now());
    this.#log("remote.folders", { count: folders.length });
    return { type: "remote_folder_list", requestId: frame.requestId, hostId: frame.hostId, folders, ...(off ? { off: true as const } : {}) };
  }

  /**
   * The runs kept and the sessions each connected host lists of the person's own, newest first, of every host or of `only`: what a device's
   * list and `sylo remote` both read. `unlisted` names the connected hosts whose own sessions didn't come.
   */
  async #gather(
    only: string | undefined,
    origin: Origin = "turn",
    words = false,
    withRuns = true,
  ): Promise<{ readonly listed: Gathered[]; readonly unlisted: string[]; readonly away: RemoteAway[] }> {
    await this.#refreshStale();
    const hosts = this.#host.hosts.listed().filter((host) => host.platform !== "chrome" && (only === undefined || host.hostId === only));
    const listed: Gathered[] = [];
    const online = (host: ListedHost): boolean => this.#host.hosts.opsOf(host.hostId)?.has("code_run") === true;
    // The runs this object kept are rows for a device that does not speak `data_list_whole` and for your Sylo's own commands; a connection that speaks it has its list from the host alone.
    // A computer that does not speak `code_session_first` lists no row for a run it orphaned (an update restarts its app), so its kept runs stay rows for every connection.
    for (const record of this.#runs.values()) {
      if ((only !== undefined && record.hostId !== only) || (!withRuns && this.#speaksFirst(record.hostId)) || record.session !== undefined) {
        continue;
      }
      const host = hosts.find((each) => each.hostId === record.hostId);
      listed.push(this.#gatheredRun(record, host !== undefined && online(host)));
    }
    const now = this.#host.now();
    const unlisted: string[] = [];
    await Promise.all(
      hosts
        .filter((host) => this.#host.hosts.opsOf(host.hostId)?.has("code_sessions") === true)
        .map(async (host) => {
          const found = await this.#sessionsOf(host.hostId, origin, words);
          if (found === undefined) {
            unlisted.push(host.hostId);
          }
          for (const each of found ?? []) {
            if (cleanFolder(each.folder) !== undefined) {
              listed.push(this.#gatheredSession(host.hostId, each, now, words));
            }
          }
        }),
    );
    listed.sort((a, b) => b.at - a.at);
    for (const host of hosts) {
      this.#movesDue(host.hostId);
    }
    // Every linked computer whose sessions are not in this listing, and why: one that is not connected is `offline`, one that is connected and listed none is `no_answer`.
    // A computer that is connected and cannot list sessions at all (an older one) is not away: it never had any to keep.
    const away: RemoteAway[] = hosts.flatMap((host): RemoteAway[] => {
      const ops = this.#host.hosts.opsOf(host.hostId);
      if (ops === undefined) {
        return [{ hostId: host.hostId, why: host.away === "asleep" ? "asleep" : "offline" }];
      }
      return unlisted.includes(host.hostId) ? [{ hostId: host.hostId, why: "no_answer" }] : [];
    });
    return { listed, unlisted, away };
  }

  /** A session a host listed, as it is gathered, and what the edge now knows of it. */
  #gatheredSession(hostId: string, each: FoundSession, now: number, words: boolean): Gathered {
    const at = Math.max(0, now - each.minutes * 60_000);
    this.#sessionKnown(each.session, hostId, {
      folder: each.folder,
      title: each.title,
      readable: each.readable,
      state: each.state,
      at,
      ...(words ? { unasked: each.unasked === true } : {}),
    });
    if (each.hostRun !== undefined && each.hostRun !== "") {
      this.#said.link(hostId, each.hostRun, each.session);
    }
    const cursor = this.#sessions.get(each.session)?.cursor;
    return {
      hostId,
      session: each.session,
      folder: each.folder,
      title: each.title,
      state: each.state,
      ...unreadMembers(each),
      ...(each.elsewhere === undefined ? {} : { elsewhere: each.elsewhere }),
      ...(each.deliver === true ? { deliver: true as const } : {}),
      ...(each.release === true ? { release: true as const } : {}),
      // Said only to an ask for it: a listing kept for one that asked is shared with others, and they never see it.
      ...(words && each.unasked === true ? { unasked: true as const } : {}),
      online: true,
      at,
      ...(cursor === undefined ? {} : { cursor }),
      asking: [],
    };
  }

  /** A run's questions open now, as the model may read them: the request's id and the tool's name. */
  #asking(run: string): { readonly request: string; readonly tool: string }[] {
    return [...(this.#open.get(run)?.values() ?? [])].map((entry) => ({ request: entry.request, tool: entry.tool }));
  }

  /** A run whose numbered reports had a gap is read again before it is listed: its host's lines say whether it ended meanwhile. */
  async #refreshStale(): Promise<void> {
    for (const record of [...this.#runs.values()].filter((each) => this.#stale.has(each.run))) {
      if (this.#host.hosts.opsOf(record.hostId)?.has("code_events") !== true) {
        continue;
      }
      const answer = await this.#call(record.hostId, { op: "code_events", args: { run: record.run, after: record.cursor } }, {});
      const page = answer?.outcome === "done" ? parseRead(answer.text, record.cursor) : undefined;
      if (page !== undefined) {
        this.#runState(record.run, page);
        this.#stale.delete(record.run);
      }
    }
  }

  /**
   * The models one host's Claude Code offers (rule 1044): asked of the host each time, as the host keeps its own answer for ten minutes. Refused as any
   * call is when no keys are held or the host isn't connected or doesn't list `code_models`; a host's refusal or an answer that holds no model is the result.
   */
  async #models(frame: RemoteModelsFrame): Promise<ServerFrame> {
    const refused = this.#reachable(frame.hostId, "code_models");
    if (refused !== undefined) {
      return this.#result(frame.requestId, refused);
    }
    const answer = await this.#call(frame.hostId, { op: "code_models", args: {} }, {});
    if (answer?.outcome !== "done") {
      return this.#result(frame.requestId, this.#settle(answer));
    }
    const models = parseModels(answer.text);
    this.#log("remote.models", { count: models.length });
    return { type: "remote_model_list", requestId: frame.requestId, hostId: frame.hostId, models };
  }

  async #read(socket: WebSocket, frame: RemoteReadFrame): Promise<ServerFrame> {
    const refused = this.#reachable(frame.hostId, frame.run !== undefined ? "code_events" : "code_session_read");
    if (refused !== undefined) {
      return this.#result(frame.requestId, refused);
    }
    this.#load();
    const target = frame.run !== undefined ? { run: frame.run } : { session: frame.session as string };
    // A session read from its end or above a line (rule 844, from `REMOTE_TAIL_MINOR`): the host's own `last` and `before` (device-host rule 63).
    // One task's own lines (rule 844, from `REMOTE_TASKS_MINOR`) are read the same way, of a run or session, by the host's `task` (device-host rules 45 and 63).
    // A read with `follow` (capability `remote_follow`) also asks the host to follow the session, beside the read and never in its place.
    const following = frame.follow === true && frame.session !== undefined ? this.#follow(frame.hostId, frame.session) : undefined;
    const read = await this.#page(frame.hostId, target, frame.after ?? 0, {}, readPlace(frame), frame.task);
    const follows = (await following) === true;
    if (!("page" in read)) {
      // As a send: a session an older computer will not read by id and this object holds no run for is a computer to update, not a session that is missing.
      return this.#result(frame.requestId, this.#readRefusal(frame, read));
    }
    const { page, state, bySylo } = read;
    if (follows) {
      this.#followed(socket, frame.hostId, frame.session as string);
    }
    return {
      type: "remote_lines",
      requestId: frame.requestId,
      lines: page.lines,
      cursor: page.cursor,
      state,
      more: page.more,
      ...(page.first === undefined ? {} : { first: page.first, earlier: page.earlier === true }),
      // The background tasks the host named, newest first; a read of one task names none.
      ...(page.tasks === undefined ? {} : { tasks: page.tasks }),
      // The model of the session's last answer (capability `remote_model`, lowered away from a connection that lacks it); a run's read names none.
      ...(page.model === undefined ? {} : { model: page.model }),
      // Said only when the computer took the follow, so a `remote_moved` will come (client protocol, rule 844).
      ...(follows ? { follows: true as const } : {}),
      // The lines your Sylo sent the session, with the work that asked (capability `remote_by_sylo`, rule 844); lowered away from a connection that lacks it.
      ...(bySylo.length === 0 ? {} : { bySylo }),
      // When each line was said, from the host's own records (capability `remote_line_times`, rule 844); lowered away from a connection that lacks it.
      ...(page.times === undefined ? {} : { times: page.times }),
    };
  }

  /**
   * The host's `code_session_follow` for a session (device-host rule 63), once for a host and session in `FOLLOW_CALL_MS` whatever socket asks, and the one call
   * for reads that come while it is out. True only when the host took it; a host that does not list the op is never called.
   */
  #follow(hostId: string, session: string): Promise<boolean> {
    if (this.#host.hosts.opsOf(hostId)?.has("code_session_follow") !== true) {
      return Promise.resolve(false);
    }
    const now = this.#host.now();
    for (const [each, call] of this.#followCalls) {
      if (now - call.at >= FOLLOW_CALL_MS) {
        this.#followCalls.delete(each);
      }
    }
    const key = followKey(hostId, session);
    const held = this.#followCalls.get(key);
    if (held !== undefined) {
      return held.took;
    }
    const took = this.#call(hostId, { op: "code_session_follow", args: { session } }, {}).then((answer) => answer?.outcome === "done");
    this.#followCalls.set(key, { at: now, took });
    return took;
  }

  /** The socket read `session` on `hostId` with `follow` and the computer took it: it is told when that session grows, for `FOLLOW_LEASE_MS` from now. */
  #followed(socket: WebSocket, hostId: string, session: string): void {
    const now = this.#host.now();
    this.#sweepFollowers(now);
    const pairs = this.#followers.get(socket) ?? new Map<string, number>();
    const key = followKey(hostId, session);
    pairs.delete(key);
    pairs.set(key, now);
    for (const [oldest] of [...pairs].slice(0, Math.max(0, pairs.size - FOLLOWS_PER_SOCKET))) {
      pairs.delete(oldest);
    }
    this.#followers.set(socket, pairs);
  }

  /** Lets go of the sockets that closed and the sessions not read with `follow` for `FOLLOW_LEASE_MS`. */
  #sweepFollowers(now: number): void {
    for (const [socket, pairs] of this.#followers) {
      for (const [key, at] of pairs) {
        if (now - at > FOLLOW_LEASE_MS) {
          pairs.delete(key);
        }
      }
      if (pairs.size === 0 || !this.#isOpen(socket)) {
        this.#followers.delete(socket);
      }
    }
  }

  #isOpen(socket: WebSocket): boolean {
    return (this.#host.open ?? ((each) => each.readyState === WebSocket.OPEN))(socket);
  }

  /**
   * A followed session's transcript grew (device-host rule 65, capability `remote_follow`). Dropped, as any session report is, unless this host listed the
   * session. Then `remote_moved` with the host and the session and nothing else goes to each open socket that read that session on that host with `follow`
   * within `FOLLOW_LEASE_MS`, and to no other. The report carries nothing of the transcript, and neither does the frame.
   */
  #grew(hostId: string, report: HostCodeFrame): void {
    const session = report.session as string;
    const known = this.#sessions.get(session);
    if (known === undefined || known.hostId !== hostId) {
      this.#log("remote.report", { result: "dropped", why: "unknown_session" });
      return;
    }
    const now = this.#host.now();
    const key = followKey(hostId, session);
    this.#sweepFollowers(now);
    for (const [socket, pairs] of this.#followers) {
      if (pairs.has(key)) {
        // The frame is made here from the two ids alone; one socket that cannot take it never stops the others being told.
        try {
          this.#host.send(socket, { type: "remote_moved", hostId, session });
        } catch {
          this.#log("remote.report", { result: "dropped", why: "moved_unsent" });
        }
      }
    }
  }

  /**
   * `remote_file` (client protocol, rule 1045): one part of a file in the folders a run or a session works in, as the host's `code_file_read` (device-host rule 116)
   * gives it; or `remote_picture` (rule 1083): one part of one picture of a session's transcript, as the host's `code_session_picture` gives it, named by the line
   * and the picture's place and never by a path. The host confines, masks and cuts the file; this holds no file and passes the part on only once every member reads
   * within the frame's limits and the name is the one the frame allows.
   */
  async #filePart(socket: WebSocket, frame: RemoteFileFrame | RemotePictureFrame): Promise<ServerFrame> {
    const picture = frame.type === "remote_picture";
    const op = picture ? "code_session_picture" : "code_file_read";
    const event = picture ? "remote.picture" : "remote.file";
    const refused = this.#reachable(frame.hostId, op);
    if (refused !== undefined) {
      return this.#result(frame.requestId, refused);
    }
    let args: Record<string, string | number>;
    let expectedName: string | RegExp;
    if (frame.type === "remote_picture") {
      args = { session: frame.session, line: frame.line, n: frame.n, part: frame.part };
      expectedName = new RegExp(`^picture-${frame.n}\\.(?:png|jpg|gif|webp)$`, "u");
    } else {
      args = { ...(frame.run !== undefined ? { run: frame.run } : { session: frame.session as string }), path: frame.path, part: frame.part };
      expectedName = frame.path.slice(frame.path.lastIndexOf("/") + 1);
    }
    const { read: reading, continued } = this.#reader(socket, frame);
    // only a part that goes on a read this object holds continues one the host counted at its first part: a part 2 with no first part is counted like any call
    const answer = await this.#call(frame.hostId, { op, args }, { work: reading.work, ...(continued ? { continues: true as const } : {}) });
    reading.at = this.#host.now();
    if (answer === undefined) {
      this.#log(event, { result: "failed", part: frame.part });
      this.#letGo(socket, frame);
      return this.#result(frame.requestId, { outcome: "failed", code: "failed" });
    }
    if (answer.outcome !== "done") {
      this.#log(event, { result: answer.code, part: frame.part });
      this.#letGo(socket, frame);
      return this.#result(frame.requestId, this.#settle(answer));
    }
    const part = parseFilePart(answer.text, frame, expectedName);
    if (part === undefined) {
      this.#log(event, { result: "unreadable", part: frame.part });
      this.#letGo(socket, frame);
      return this.#result(frame.requestId, { outcome: "failed", code: "failed" });
    }
    this.#log(event, { result: "ok", part: part.part, parts: part.parts, size: part.size });
    // the host lets a file go at its last part; the device asks for that part last, so the work ends with it
    if (part.part === part.parts) {
      this.#letGo(socket, frame);
    }
    return part;
  }

  /**
   * `remote_folder_open` (client protocol, rule 1101): the entries of one folder in the folders a run or a session works in, as the host's `code_folder_list` (device-host
   * rule 123) lists them. The host confines and filters the listing; this relays the ask only to a host that lists the op, holds and caches nothing, reads the host's lines
   * strictly and logs only the count, what was left out and the code, never a path or a name.
   */
  async #folderList(frame: RemoteFolderOpenFrame): Promise<ServerFrame> {
    const refused = this.#reachable(frame.hostId, "code_folder_list");
    if (refused !== undefined) {
      return this.#result(frame.requestId, refused);
    }
    const args = {
      ...(frame.run !== undefined ? { run: frame.run } : { session: frame.session as string }),
      path: frame.path,
      limit: MAX_REMOTE_FOLDER_ENTRIES,
    };
    const answer = await this.#call(frame.hostId, { op: "code_folder_list", args }, {});
    if (answer === undefined) {
      this.#log("remote.folder", { result: "failed" });
      return this.#result(frame.requestId, { outcome: "failed", code: "failed" });
    }
    if (answer.outcome !== "done") {
      this.#log("remote.folder", { result: answer.code });
      return this.#result(frame.requestId, this.#settle(answer));
    }
    const folder = parseFolderList(answer.text, frame);
    if (folder === undefined) {
      this.#log("remote.folder", { result: "unreadable" });
      return this.#result(frame.requestId, { outcome: "failed", code: "failed" });
    }
    this.#log("remote.folder", { result: "ok", count: folder.entries.length, more: folder.more });
    return folder;
  }

  /**
   * `remote_file_find` (client protocol, rule 1111): the files a bare name is under the folders a run or a session works in, as the host's `code_file_find` (device-host rule 125)
   * names them. The host walks, confines and judges; this relays the ask only to a host that lists the op, holds and caches nothing, reads the host's lines strictly and logs only
   * the count and the code, never a name or a path.
   */
  async #fileFind(frame: RemoteFileFindFrame): Promise<ServerFrame> {
    const refused = this.#reachable(frame.hostId, "code_file_find");
    if (refused !== undefined) {
      return this.#result(frame.requestId, refused);
    }
    const args = { ...(frame.run !== undefined ? { run: frame.run } : { session: frame.session as string }), name: frame.name };
    const answer = await this.#call(frame.hostId, { op: "code_file_find", args }, {});
    if (answer === undefined) {
      this.#log("remote.find", { result: "failed" });
      return this.#result(frame.requestId, { outcome: "failed", code: "failed" });
    }
    if (answer.outcome !== "done") {
      this.#log("remote.find", { result: answer.code });
      return this.#result(frame.requestId, this.#settle(answer));
    }
    const found = parseFileFound(answer.text, frame);
    if (found === undefined) {
      this.#log("remote.find", { result: "unreadable" });
      return this.#result(frame.requestId, { outcome: "failed", code: "failed" });
    }
    this.#log("remote.find", { result: "ok", count: found.paths.length, more: found.more });
    return found;
  }

  /** What one open read is: a file by its path, a picture by its line and place. The two never share a key, since a path starts with `/` or `~/`. */
  #readKey(socket: WebSocket, frame: RemoteFileFrame | RemotePictureFrame): string {
    let device = this.#deviceOf.get(socket);
    if (device === undefined) {
      device = this.#devices++;
      this.#deviceOf.set(socket, device);
    }
    const what = frame.type === "remote_picture" ? `${frame.session}\u0000pic:${frame.line}:${frame.n}` : `${frame.run ?? frame.session}\u0000${frame.path}`;
    return `${device}\u0000${frame.hostId}\u0000${what}`;
  }

  /**
   * The work a file's parts are asked on. The first part starts a new one (the host holds one file per work, and a file read again is read afresh); a later
   * part goes on the one that holds it, and finds none held, so the host says not found, when there is none. Reads nobody asked about for a minute are let
   * go, and no device holds more than a few open.
   */
  #reader(socket: WebSocket, frame: RemoteFileFrame | RemotePictureFrame): { readonly read: FileRead; readonly continued: boolean } {
    const now = this.#host.now();
    for (const [key, read] of this.#reading) {
      if (now - read.at > FILE_IDLE_MS) {
        this.#reading.delete(key);
        this.#host.hosts.ended(read.work.id);
      }
    }
    const key = this.#readKey(socket, frame);
    const held = this.#reading.get(key);
    if (held !== undefined && frame.part > 1) {
      return { read: held, continued: true };
    }
    if (held !== undefined) {
      this.#reading.delete(key);
      this.#host.hosts.ended(held.work.id);
    }
    const device = key.slice(0, key.indexOf("\u0000"));
    const mine = [...this.#reading].filter(([each]) => each.startsWith(`${device}\u0000`));
    for (const [each, read] of mine.slice(0, Math.max(0, mine.length - FILES_OPEN + 1))) {
      this.#reading.delete(each);
      this.#host.hosts.ended(read.work.id);
    }
    const read: FileRead = {
      work: { id: `remote-file-${now.toString(36)}-${(this.#worked++).toString(36)}`, origin: "turn", sliceEndsAt: () => undefined, asking: () => {} },
      at: now,
    };
    this.#reading.set(key, read);
    return { read, continued: false };
  }

  #letGo(socket: WebSocket, frame: RemoteFileFrame | RemotePictureFrame): void {
    const key = this.#readKey(socket, frame);
    const read = this.#reading.get(key);
    if (read !== undefined) {
      this.#reading.delete(key);
      this.#host.hosts.ended(read.work.id);
    }
  }

  /**
   * One page of a run's or a session's lines after `after`, and the state it found; or the host's refusal, or a failure. A session may instead be read
   * from its end (`last`) or above a line (`before`), which a host that does not know them (device-host spec below 1.39) refuses as `invalid_args`: the
   * newest page then falls back to a read after `after`, as before, and says nothing of what is above (no `first`), so its reader reads on as it always did.
   */
  async #page(
    hostId: string,
    target: { readonly run: string } | { readonly session: string },
    after: number,
    options: CallOptions,
    place?: ReadAt,
    task?: string,
  ): Promise<{ readonly page: Page; readonly state: RemoteState; readonly bySylo: SaidMarks } | Refusal> {
    const { answer, read } =
      "run" in target
        ? {
            answer: await this.#call(hostId, { op: "code_events", args: { run: target.run, ...taskPlace(task, place, after) } }, options),
            read: task === undefined ? undefined : place,
          }
        : await this.#sessionRead(hostId, target.session, after, place, options, task);
    if (answer === undefined) {
      return { outcome: "failed", code: "failed" };
    }
    if (answer.outcome !== "done") {
      return answer;
    }
    const page = parseRead(answer.text, linesBefore(read, after), read !== undefined);
    if (page === undefined) {
      return { outcome: "failed", code: "failed" };
    }
    // A task's lines are numbered apart from the run's or session's own: a read of one is never matched, and its cursor is never folded into theirs, where it
    // would pass the line a later send of your Sylo's becomes, which would then go unmarked.
    if (task !== undefined) {
      return { page, state: this.#besideTask(target, page), bySylo: [] };
    }
    // The one place every read goes through: the line of words your Sylo gave the target is claimed here, so a device and a command see the same marks.
    const bySylo = this.#said.marksOf(hostId, "run" in target ? target.run : target.session, page.lines, page.numbers);
    if ("run" in target) {
      const state = this.#runState(target.run, page);
      // A read is the authority after a gap in a host's numbered reports.
      this.#stale.delete(target.run);
      return { page, state, bySylo };
    }
    this.#stale.delete(target.session);
    const known = this.#sessions.get(target.session);
    if (known !== undefined) {
      known.cursor = Math.max(known.cursor ?? 0, page.cursor);
    }
    return { page, state: page.sessionState ?? "working", bySylo };
  }

  /** The state of a run or session a read of one of its tasks shows: what is known of it, which the task's page changes nothing of. */
  #besideTask(target: { readonly run: string } | { readonly session: string }, page: Page): RemoteState {
    if ("run" in target) {
      return this.#runs.get(target.run)?.state ?? (page.ended ? "ended" : "working");
    }
    return page.sessionState ?? "working";
  }

  /** A session's read, from its end or above a line when `place` says; a host that refuses `last` as `invalid_args` is read after `after` instead (`read` is then undefined). */
  async #sessionRead(
    hostId: string,
    session: string,
    after: number,
    place: ReadAt | undefined,
    options: CallOptions,
    task?: string,
  ): Promise<{ readonly answer: HostAnswer | undefined; readonly read: ReadAt | undefined }> {
    const run = this.#ownRunOf(hostId, session, false);
    if (run !== undefined) {
      return {
        answer: await this.#call(hostId, { op: "code_events", args: { run, ...taskPlace(task, place, after) } }, options),
        read: task === undefined ? undefined : place,
      };
    }
    const answer = await this.#call(
      hostId,
      { op: "code_session_read", args: { session, ...(task === undefined ? {} : { task }), ...(place ?? { after }) } },
      options,
    );
    if (task === undefined && place !== undefined && "last" in place && answer?.outcome === "refused" && answer.code === "invalid_args") {
      return { answer: await this.#call(hostId, { op: "code_session_read", args: { session, after } }, options), read: undefined };
    }
    return { answer, read: place };
  }

  /** A run's state after a read: the host's own words end it; short of that, the latest report says whether it works, waits or asks. */
  #runState(run: string, page: Page): RemoteState {
    const record = this.#runs.get(run);
    if (record === undefined) {
      return page.ended ? "ended" : "working";
    }
    if (page.ended && record.state !== "ended") {
      record.state = "ended";
      this.#closeAll(record.run);
    }
    record.cursor = Math.max(record.cursor, page.cursor);
    this.#save();
    if (page.ended) {
      return "ended";
    }
    // The host says the run goes: a session was carried on in it (by this object or another device of the person's), whatever this object last heard.
    if (record.state === "ended") {
      this.#revived(record);
      return "working";
    }
    return record.state;
  }

  /** A run that had ended works again: its session was carried on in the same run (the device-host spec, rule 57). Its box, if it has one, is held again. */
  #revived(record: RunRecord): void {
    record.state = "working";
    record.at = this.#host.now();
    this.#save();
    const box = this.#boxOf(record.hostId);
    if (box !== undefined) {
      void box.hold(record.run).catch((error: unknown) => this.#host.failed(error));
    }
  }

  /**
   * A `remote_send` once at a time: a frame whose request id is out (a Retry after a lost answer, a second socket, a hand-over restarted) waits for that call and
   * answers with its result, so words, and the files that went with them, are given once. Nothing is kept after the call settles; the computer remembers an answer
   * by the call's key from there (device-host spec, rule 4).
   */
  /** A `remote_send`'s answer frame, with one content-free line per ask: the key's first 8 hex digits (the host's own `code.send` line carries the same), the ask's kind, the outcome and the time. */
  async #sendAnswered(frame: RemoteSendFrame): Promise<ServerFrame> {
    const began = Date.now();
    const result = await this.#sending(frame);
    const key = (await this.#sendKey(frame.requestId)).slice(0, 8);
    this.#log("remote.send", {
      key,
      ask: frame.again ?? "first",
      outcome: result.outcome === "ok" ? "ok" : result.code,
      ms: Date.now() - began,
    });
    return this.#result(frame.requestId, result);
  }

  async #sending(frame: RemoteSendFrame): Promise<Result> {
    const held = this.#giving.get(frame.requestId);
    if (held !== undefined) {
      // One ask per key at a time, so every answer under a request id is about the key and none is an ask's own (a "busy" for its turn in the line, a flat "not sent"
      // while a carry-on's start is out). A check writes nothing, so a person's Retry that lands while one is out waits for it and then asks under the key itself, which
      // the computer answers from its record; and a check that lands while the words are out waits for them to end and then asks again itself. Neither takes the answer
      // of the other.
      if (held.check !== (frame.again === "check")) {
        // Never behind a send that hangs: past the ask wait the ask is a lost one (`busy`), and the person's next tick asks again.
        const settled = await this.#settledWithin(held.done, REMOTE_ASK_WAIT_MS);
        return settled ? this.#sending(frame) : { outcome: "refused", code: "busy" };
      }
      return held.done;
    }
    const done = this.#sendWords(frame).finally(() => {
      this.#giving.delete(frame.requestId);
    });
    this.#giving.set(frame.requestId, { check: frame.again === "check", done });
    return done;
  }

  /** Whether `done` ended (whatever its answer) within `ms`. */
  async #settledWithin(done: Promise<unknown>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    try {
      return await Promise.race([
        done.then(
          () => true,
          () => true,
        ),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #sendWords(given: RemoteSendFrame): Promise<Result> {
    // A send of pictures or files with no words (capability `remote_attach_alone`; the frame schema takes an empty text only with attachments): the computer refuses
    // an empty turn, so it is given the one line of lead in its place, and everything after this sees a send with words.
    // The words reach a coding program's model: a card or bank number in them is masked first, as in everything read for a model (`maskPaymentNumbers`; the same text when it holds none).
    const frame = given.text === "" ? { ...given, text: ATTACHED_ALONE } : { ...given, text: maskPaymentNumbers(given.text) };
    const apply: WordsWith = {
      ...(frame.mode === undefined ? {} : { mode: frame.mode }),
      ...(frame.model === undefined ? {} : { model: frame.model }),
    };
    const key = `remote-send:${frame.requestId}`;
    const once = onceOf(frame);
    if (frame.run !== undefined) {
      return this.#settle(await this.#give(frame.hostId, { run: frame.run }, undefined, frame.text, { key, once }, apply, frame.attachments));
    }
    const session = frame.session as string;
    // A computer that lists the session-first start takes the person's words for any session of theirs by its id, whoever started it and whatever state it is in: the computer
    // routes them (the program's own stdin, its peer socket, or a resume in place) and says what became of them. Nothing is carried on as a run, forked or looked up here first.
    if (this.#speaksFirst(frame.hostId)) {
      return this.#sendFirst(frame, session, apply, key, once);
    }
    // A retry of words that carried an ended session on is the run they started, with no second call to the session.
    const carried = this.#starts.get(carryId(frame.requestId));
    if (carried !== undefined) {
      return { outcome: "ok", runId: carried };
    }
    if (apply.mode !== undefined || apply.model !== undefined) {
      return this.#carryOnChosen(frame, session);
    }
    // A check for a session the host last listed as ended is a check of words that carried it on (an ended session hears none): it is answered from the run kept for the
    // request or as unconfirmed, and is not put to the host's record of words, which has no key for them and would say they were not sent before it looked at the session.
    // This object may have woken since: with no listing it lists again first (`#knownSession`), so a cold edge routes the check as a warm one does.
    if (frame.again === "check" && (await this.#knownSession(session, frame.hostId, undefined))?.state === "ended") {
      return this.#carryOn(frame, session);
    }
    // The person's own words from their own device: `person` is what lets a session that does not ask before it acts hear them (`#wordsOp`).
    const sent = await this.#give(frame.hostId, { session }, undefined, frame.text, { key, person: true, once }, apply, frame.attachments);
    // The real host answers an ended session `failed` (its commit point is passed before it looks at the session), a fake one may say `refused`: either way nothing was written.
    return sent !== undefined && sent.outcome !== "done" && sent.code === "not_allowed" && sent.detail === "ended"
      ? this.#carryOn(frame, session)
      : this.#settle(sent);
  }

  /** The person's words for a session of a computer that speaks first: by the session's id, or by the run held for it where the computer cannot take it by id. */
  async #sendFirst(frame: RemoteSendFrame, session: string, apply: WordsWith, key: string, once: ReturnType<typeof onceOf>): Promise<Result> {
    if (apply.mode !== undefined || apply.model !== undefined) {
      return { outcome: "refused", code: "unsupported" };
    }
    // A computer that lists `code_session_first` and not `code_session_runs` refuses by id a session its own run writes (`not_found`, nothing written): the words go by the
    // run this object holds for that exact session, else the person is told to update that computer.
    const run = this.#ownRunOf(frame.hostId, session, true);
    if (run !== undefined) {
      return this.#settle(await this.#give(frame.hostId, { run }, undefined, frame.text, { key, once }, apply, frame.attachments));
    }
    const typed = await this.#give(frame.hostId, { session }, frame.folder, frame.text, { key, person: true, once }, apply, frame.attachments);
    return this.#settle(typed?.outcome === "refused" ? this.#oldIfHidden(frame.hostId, typed) : typed);
  }

  #readRefusal(frame: RemoteReadFrame, refusal: Refusal): Refusal {
    return frame.session !== undefined && refusal.outcome === "refused" ? this.#oldIfHidden(frame.hostId, refusal) : refusal;
  }

  /** A refusal `not_found` of a session by id from a computer that refuses its own runs' sessions by id is that computer being old, not a session that is missing. */
  #oldIfHidden<T extends { readonly code: string }>(hostId: string, refusal: T): T {
    return refusal.code === "not_found" && this.#runsHidden(hostId) ? { ...refusal, code: "host_old" } : refusal;
  }

  /** Words with a mode or a model chosen for a session of the person's: carried on by a run, or refused. */
  async #carryOnChosen(frame: RemoteSendFrame, session: string): Promise<Result> {
    // A check never writes and never starts, and answers only from a record: the words of this path go to a new run (below), made once for the request by the
    // computer's own start key and kept in `#starts` when it answered. A request with no run kept may still have made one (a start that went out and was not answered),
    // so a check can not say they were not sent: a Retry under a fresh key would make a second run. It is unconfirmed, and the person sends again on purpose.
    if (frame.again === "check") {
      return UNCONFIRMED_RESULT;
    }
    // The person's own program takes neither in a session it runs (client protocol, rule 844): an ended session is carried on by a new run, and so is a
    // running one when the words carry a model and the computer says it can make the copy (`code_session_fork`): never the model as words to its inbox, and
    // never dropped. What the host last listed decides, before any words are given.
    const known = await this.#knownSession(session, frame.hostId, undefined);
    if (known === undefined) {
      return { outcome: "refused", code: "not_found" };
    }
    if (known.state !== "ended" && (frame.mode !== undefined || !this.#forks(frame.hostId))) {
      return { outcome: "refused", code: "unsupported" };
    }
    return this.#carryOn(frame, session);
  }

  /**
   * `remote_move` (capability `remote_move`): a running session of another Sylo program on the host moves here under its own id: the owner releases it (`code_session_release`) and the host
   * resumes it (`code_session_resume`). `now` ends what runs, so the resumed session is given the takeover prompt; `when_idle` is queued and goes once the host lists the session idle.
   * Only a device's own frame comes here, and the release is a person-only op that nothing else can place.
   */
  async #move(frame: RemoteMoveFrame): Promise<Result> {
    const key = moveKey(frame.hostId, frame.session);
    if (frame.mode === "cancel") {
      this.#moves.delete(key);
      return { outcome: "ok" };
    }
    const carried = this.#starts.get(carryId(frame.requestId));
    if (carried !== undefined) {
      return { outcome: "ok", runId: carried };
    }
    const refused = this.#reachable(frame.hostId, "code_session_release") ?? this.#reachable(frame.hostId, "code_session_resume");
    if (refused !== undefined) {
      return refused;
    }
    const known = await this.#knownSession(frame.session, frame.hostId, undefined);
    if (known === undefined) {
      return { outcome: "refused", code: "not_found" };
    }
    if (frame.mode === "when_idle") {
      this.#moves.set(key, { requestId: frame.requestId, hostId: frame.hostId, session: frame.session, until: this.#host.now() + MOVE_WAIT_MS });
      return { outcome: "ok" };
    }
    this.#moves.delete(key);
    return this.#moveNow(frame.requestId, frame.hostId, frame.session, known, true);
  }

  /** The release, then the resume of one session; `force` is the person's Move now, which ends what still runs, and its resume carries the takeover prompt. */
  async #moveNow(requestId: string, hostId: string, session: string, known: SessionKnown, force: boolean): Promise<Result> {
    const released = this.#settle(
      await this.#call(hostId, { op: "code_session_release", args: { session, folder: known.folder, ...(force ? { force: true } : {}) } }, { person: true }),
    );
    if (released.outcome !== "ok") {
      return released;
    }
    const started = await this.#startKeyed(
      carryId(requestId),
      {
        hostId,
        folder: known.folder,
        text: MOVED_HERE,
        mode: "default",
        resume: session,
        inPlace: true,
        ...(force ? { takeover: true as const } : {}),
        ...(known.title === "" ? {} : { title: known.title }),
      },
      { person: true },
    );
    return started.outcome !== "ok" && started.went === true ? { outcome: "failed", code: "failed", detail: "unconfirmed" } : started;
  }

  /**
   * The moves queued for when a session is idle, called with each listing of `hostId`: one whose session lists as waiting goes (a release with no force, which the host refuses
   * `busy` while a task is open, so it stays queued), one past its time or refused for any other reason is dropped. A task finishing that starts a new turn lists the session working
   * again, which keeps the move waiting; nothing else re-arms it.
   */
  #movesDue(hostId: string): void {
    const now = this.#host.now();
    for (const [key, move] of this.#moves) {
      if (move.hostId !== hostId || move.going === true) {
        continue;
      }
      const known = this.#sessions.get(move.session);
      if (now > move.until || known === undefined || known.hostId !== hostId) {
        this.#moves.delete(key);
      } else if (known.state === "waiting") {
        move.going = true;
        void this.#moveNow(move.requestId, hostId, move.session, known, false)
          .then((result) => {
            if (result.outcome === "refused" && result.code === "not_allowed" && result.detail === "busy" && this.#moves.get(key) === move) {
              move.going = false;
            } else if (this.#moves.get(key) === move) {
              this.#moves.delete(key);
            }
          })
          .catch((error: unknown) => {
            this.#moves.delete(key);
            this.#host.failed(error);
          });
      }
    }
  }

  /** Whether the computer says it can carry a session of the person's on as a copy, a running one too (`code_session_fork`, device-host change `host-fork-session`). */
  #forks(hostId: string): boolean {
    return this.#host.hosts.opsOf(hostId)?.has("code_session_fork") === true;
  }

  /** Whether the computer says it can carry an ended session of the person's on as itself (`code_session_resume`, device-host change `host-continue-here`). */
  #resumes(hostId: string): boolean {
    return this.#host.hosts.opsOf(hostId)?.has("code_session_resume") === true;
  }

  /** How a session of the person's is carried on: in place (`code_session_resume`), as a copy (`code_session_fork`), or neither (`code_run` with `resume`). */
  #carryKind(frame: RemoteSendFrame, state: string | undefined): { readonly inPlace: true } | { readonly fork: true } | Record<string, never> {
    if (state === "ended" && this.#resumes(frame.hostId)) {
      return { inPlace: true };
    }
    if (this.#forks(frame.hostId) && (state === "ended" || (frame.model !== undefined && frame.mode === undefined))) {
      return { fork: true };
    }
    return {};
  }

  /**
   * Words for a session of the person's that has ended, or a running one with a model chosen: a run of this object's host that carries it on (a copy,
   * `code_session_fork`, else `code_run` with `resume` for a computer that has no such op; the device-host spec, rules 43 and 109), in the folder its host listed it in and no other, made once for the
   * request. The host decides the folder as it decides any run's, and carries on only a session that works in that very folder. Only a device's own words come here: a command never names a session to carry on.
   */
  async #carryOn(frame: RemoteSendFrame, session: string): Promise<Result> {
    // (a check for words that carried an ended session on: it starts nothing, and answers no "not sent" for the reason above)
    if (frame.again === "check") {
      return UNCONFIRMED_RESULT;
    }
    const known = await this.#knownSession(session, frame.hostId, undefined);
    if (known === undefined) {
      return { outcome: "refused", code: "not_found" };
    }
    // The run keeps the name the person knows the conversation by, so it and the session it carries on read as one.
    const title = known.title === "" ? {} : { title: known.title };
    // `default` is no `--model` (rule 1044): the program's own pick, as for a start.
    const model = frame.model === undefined || frame.model === "default" ? {} : { model: frame.model };
    // A copy (`code_session_fork`) is how a session of the person's own is carried on whenever the computer says it can make one: an ended session, and a
    // running one only when a model is chosen and no mode is (the host holds the same line: a copy of a running session asks as the session does). The host's
    // `code_run` takes `resume` of a run of its own alone, so it is the way only for a computer that predates the op.
    // An ended session goes on as itself where the computer can (`code_session_resume`): one session, one transcript, no second copy.
    const carry = this.#carryKind(frame, known.state);
    const started = await this.#startKeyed(
      carryId(frame.requestId),
      {
        hostId: frame.hostId,
        folder: known.folder,
        text: frame.text,
        mode: frame.mode ?? "default",
        resume: session,
        ...model,
        ...title,
        ...carry,
        ...(frame.attachments === undefined ? {} : { attachments: frame.attachments }),
      },
      // A device's own frame: the files it carries are the person's (`#holdForStart`).
      { person: true },
    );
    // The start call left and nothing said that no run began: one may exist, and the words are in it. A fresh request id would make a second run, so this cannot be
    // told as a failure to send again: it is unconfirmed, the key is kept, and a Retry asks under it, where the computer's own start key gives the run it made.
    return started.outcome !== "ok" && started.went === true ? { outcome: "failed", code: "failed", detail: "unconfirmed" } : started;
  }

  /**
   * Whether the record a start builds is tainted: the start was made on a host that limited work wrote, or the host answered a run id this object keeps already (it carries on
   * its own session) and that record is tainted: the record built replaces it and keeps the taint.
   */
  #startsTainted(run: string, options: CallOptions): boolean {
    return options.steered === true || this.#runs.get(run)?.tainted === true;
  }

  /** Words into a run on a host that limited work wrote taint the run before they go, so a send that fails midway never leaves a clean run that heard them. */
  #taintBeforeSend(record: RunRecord, options: CallOptions): void {
    if (options.steered === true && record.tainted !== true) {
      record.tainted = true;
      this.#save();
      this.#log("remote.taint", { result: "send" });
    }
  }

  /**
   * Whether the host has confirmed that the run asks before every change (`code_ask`), asked once and kept (`RunRecord.asks`). A tainted run is let nothing until it has:
   * an outside read is not allowed, words are not sent. False in every other case, a host that does not list the op included, so each caller fails closed. One call
   * at a time per run: a second caller waits for the answer of the first.
   */
  #ensureAsks(hostId: string, record: RunRecord): Promise<boolean> {
    if (record.asks === true) {
      return Promise.resolve(true);
    }
    const going = this.#confirming.get(record.run);
    if (going !== undefined) {
      return going;
    }
    const made = this.#askOnce(hostId, record).finally(() => this.#confirming.delete(record.run));
    this.#confirming.set(record.run, made);
    return made;
  }

  /**
   * Nothing is said to a tainted run until the host confirmed that it asks before every change: words are the other way in beside a page (rule 175). A host that cannot say so,
   * or a run that cannot be made to, is told nothing; the person's own words do not cure it (`steeredOnBox` is a place). The refusal, or none.
   */
  async #askedBeforeWords(hostId: string, record: RunRecord): Promise<Refusal | undefined> {
    return record.tainted === true && !(await this.#ensureAsks(hostId, record)) ? ASKS_REFUSED : undefined;
  }

  async #askOnce(hostId: string, record: RunRecord): Promise<boolean> {
    const refused = this.#reachable(hostId, "code_ask");
    if (refused !== undefined) {
      this.#log("remote.ask", { result: refused.code === "unsupported" ? "unsupported" : "refused" });
      return false;
    }
    const answer = await this.#call(hostId, { op: "code_ask", args: { run: record.run } }, {});
    if (answer?.outcome !== "done") {
      this.#log("remote.ask", { result: askResult(answer) });
      return false;
    }
    // A run that was pruned or replaced while the host answered keeps nothing: the mark is the host's, and the next ask finds it done.
    if (this.#runs.get(record.run) === record) {
      record.asks = true;
      this.#save();
    }
    this.#log("remote.ask", { result: "done" });
    return true;
  }

  /**
   * Words for a run this object started, or a session its host listed, with `folder` the one the person approved them for, or else the one kept for
   * it. The host refuses a run or session that works in another folder now (device-host spec, rules 57 and 64).
   */
  async #give(
    hostId: string,
    target: { readonly run: string } | { readonly session: string },
    folder: string | undefined,
    text: string,
    options: CallOptions,
    apply: WordsWith = {},
    attachments?: readonly string[],
    ahead?: { after: number },
  ): Promise<HostAnswer | undefined> {
    const op = "run" in target ? "code_send" : this.#wordsOp(hostId, options);
    const named = "run" in target ? target.run : target.session;
    // Words that limited work wrote steer a run that asks nothing: never given, to a run or a session (rule 175).
    if (options.steered === true) {
      return { outcome: "refused", code: "not_allowed", detail: "mode" };
    }
    const refused = this.#reachable(hostId, op, named);
    if (refused !== undefined) {
      return refused;
    }
    // Pictures and files go to a run whose computer lists `code_attach`, or to a session of the person's own whose computer lists `code_session_attach` (never one
    // that does not: an older host would refuse the member), from a store this object reads; a program that takes none (Codex) is refused by the computer.
    const unattachable = attachments === undefined ? undefined : this.#cannotAttach(hostId, "run" in target, attachments.length);
    if (unattachable !== undefined) {
      return this.#keptAnswer(op, named, unattachable);
    }
    // The words go under one key when the computer lists `code_session_once` (device-host change `host-send-once`): the computer's keyed write is what keeps them from
    // going twice. A computer that does not list it cannot be asked again: whether the words went is for the person to see on it.
    const keyed = await this.#keyed(hostId, options);
    if ("outcome" in keyed) {
      return keyed;
    }
    const carries = apply.mode !== undefined || apply.model !== undefined;
    // `code_send` takes `mode` and `model` from the host that lists `code_folders` (device-host spec 1.46): an older host would refuse a member it does not know.
    // The probe writes nothing; the send's one row is this refusal.
    if (carries && (!("run" in target) || this.#canReach(hostId, "code_folders") !== undefined)) {
      return this.#keptAnswer(op, named, { outcome: "refused", code: "unsupported" });
    }
    this.#load();
    if ("run" in target) {
      return this.#giveToRun(hostId, target.run, folder, text, keyed, apply, attachments);
    }
    return options.person === true && this.#speaksFirst(hostId)
      ? this.#giveFirst(hostId, target.session, folder, text, keyed, attachments)
      : this.#giveToSession(hostId, target.session, folder, text, keyed, ahead, attachments);
  }

  /**
   * The options with the key the computer takes the words under, when it lists `code_session_once` (device-host change `host-send-once`); `UNCONFIRMED` for an ask
   * again of a computer that does not (nothing is sent to it: whether the words went is for the person to see there).
   */
  async #keyed(hostId: string, options: CallOptions): Promise<CallOptions | HostAnswer> {
    if (options.once === undefined) {
      return options;
    }
    // A computer that is not there (offline, the keys gone) was refused by `#give` before it came here, as a refusal that says nothing of the words, so they keep their
    // key for the next try; what is left to be refused here is a computer that is there and lacks the op, which cannot be asked again.
    if (this.#canReach(hostId, "code_session_once") !== undefined) {
      return options.once.again === undefined ? options : UNCONFIRMED;
    }
    return { ...options, hostKey: { key: await this.#sendKey(options.once.requestId), check: options.once.again === "check" } };
  }

  /** Words for a session a host listed, in the folder the host listed it in unless the person approved another; `ahead` is told the newest line known before they go. */
  async #giveToSession(
    hostId: string,
    session: string,
    folder: string | undefined,
    text: string,
    options: CallOptions,
    ahead?: { after: number },
    attachments?: readonly string[],
  ): Promise<HostAnswer | undefined> {
    const known = await this.#knownSession(session, hostId, options.origin);
    if (known === undefined) {
      return { outcome: "refused", code: "not_found" };
    }
    // A check of words to a session that has ended is a check of words that carried it on: the host's record of words has no key for them and would say they were not sent before it
    // looked at the session. It cannot tell, whatever listing this came by (a first listing that failed and a second that did not still end here).
    if (options.hostKey?.check === true && known.state === "ended") {
      return UNCONFIRMED;
    }
    if (ahead !== undefined && options.bySylo !== undefined) {
      ahead.after = await this.#newest(hostId, session, known, options);
    }
    const where = folder ?? known.folder;
    const words = this.#wordsOp(hostId, options);
    const say = (args: { readonly [name: string]: string }, each: CallOptions) => this.#sayToSession(hostId, words, args, each);
    if (attachments === undefined) {
      return say({ session, folder: where, text }, options);
    }
    // An ended session is carried on as a run instead (`#carryOn`), which hands its own attachments over: nothing is held for one that cannot take the words.
    if (known.state === "ended") {
      return { outcome: "refused", code: "not_allowed", detail: "ended" };
    }
    // A check hands nothing over: it asks whether words that went with these files did, and the files are named as the send named them.
    if (options.hostKey?.check === true) {
      return say({ session, folder: where, text, attached: attachments.join(",") }, options);
    }
    // Every attachment is read and checked against the computer's limits before anything is sent.
    const handing = await this.#planned(attachments);
    if (isRefusal(handing)) {
      return gone(handing, options);
    }
    const stopped = await this.#handOver(hostId, { session }, where, handing, options);
    if (stopped !== undefined) {
      return stopped.answer;
    }
    // The words that follow attachments go the way the parts did, past the minute's call rate. The computer writes the files only once it has found the session
    // guarded, so a refusal of the send leaves nothing on the disk.
    return this.#sayHeld(hostId, { session, folder: where }, handing, options, (each) =>
      say({ session, folder: where, text, attached: handing.map((one) => one.id).join(",") }, each),
    );
  }

  /**
   * The words that follow attachments handed over. A computer that no longer holds a named file (its time limit ran out, or its link's memory is gone) answers `not_found`, detail
   * `attach`, before it writes anything: every file is staged again from the store, once, and the words go again as the same send (the same key), so the person is never shown it.
   */
  async #sayHeld(
    hostId: string,
    place: { readonly session: string; readonly folder: string },
    handing: readonly Handing[],
    options: CallOptions,
    say: (each: CallOptions) => Promise<HostAnswer | undefined>,
  ): Promise<HostAnswer | undefined> {
    const answer = await say({ ...options, first: true });
    if (answer?.outcome !== "refused" || answer.code !== "not_found" || answer.detail !== "attach") {
      return answer;
    }
    this.#log("remote.attach", { result: "restaged", count: handing.length });
    for (const each of handing) {
      this.#staged.delete(stagedKey(hostId, place.session, place.folder, each.id));
      const stopped = await this.#handOne(hostId, place, each, options);
      if (stopped !== undefined) {
        return stopped.answer;
      }
    }
    return say({ ...options, first: true, ...(options.key === undefined ? {} : { key: `${options.key}:restage` }) });
  }

  /**
   * The person's words for a session of a computer that speaks first (`code_session_first`): given by the session's id alone, whatever it is and in whatever state, with no listing
   * of the computer's sessions, no carry-on run and no fork. The session's folder, as the device states it or as this object last heard it, is only the call's `folder` hint, which the
   * computer ignores. Files are held in a folder's name, so a send that carries some asks the computer's listing once when neither is known.
   */
  async #giveFirst(
    hostId: string,
    session: string,
    stated: string | undefined,
    text: string,
    options: CallOptions,
    attachments?: readonly string[],
  ): Promise<HostAnswer | undefined> {
    const heard = this.#sessions.get(session);
    const say = (args: { readonly [name: string]: string }, each: CallOptions) => this.#sayToSession(hostId, "code_session_type", args, each);
    // The device's own folder (the thread's) is used as it is, and the computer refuses `moved` when it is no longer the session's: no listing waits ahead of the files.
    const folder = stated ?? (heard?.hostId === hostId ? heard.folder : undefined);
    if (attachments === undefined) {
      return say({ session, folder: folder ?? FIRST_FOLDER, text }, options);
    }
    // A session a run of the computer itself writes is in no listing (the program lists the person's sessions); the computer finds it by its id, and the folder is only the hint it ignores.
    const where = folder ?? (await this.#knownSession(session, hostId, options.origin))?.folder ?? FIRST_FOLDER;
    if (options.hostKey?.check === true) {
      return say({ session, folder: where, text, attached: attachments.join(",") }, options);
    }
    const handing = await this.#planned(attachments);
    if (isRefusal(handing)) {
      return gone(handing, options);
    }
    const stopped = await this.#handOver(hostId, { session }, where, handing, options);
    if (stopped !== undefined) {
      return stopped.answer;
    }
    return this.#sayHeld(hostId, { session, folder: where }, handing, options, (each) =>
      say({ session, folder: where, text, attached: handing.map((one) => one.id).join(",") }, each),
    );
  }

  /**
   * One word-giving call to a session. A send the person asked for (`CommandCall.asked`) names `asked` where the call is a `code_session_send` from the person's turn and not a check;
   * a computer that refuses the argument as `invalid_args` (a host from before `host-send-asked`, which wrote nothing) is sent the call once more without it and is not sent it
   * again on this connection, so its answer is the one the send had before.
   */
  async #sayToSession(
    hostId: string,
    op: "code_session_send" | "code_session_type",
    args: { readonly [name: string]: string },
    options: CallOptions,
  ): Promise<HostAnswer | undefined> {
    const ops = this.#host.hosts.opsOf(hostId);
    const asking =
      options.asked === true &&
      op === "code_session_send" &&
      (options.origin ?? "turn") === "turn" &&
      options.hostKey?.check !== true &&
      (ops === undefined || !this.#noAsked.has(ops));
    // Whose words these are is the edge's own fact, from a device's own frame (`CallOptions.person`) and nothing a caller's args or a device says: any `person` in `args` is dropped.
    // Absent, the host does not draw the words as the person's.
    const { person: _forged, ...plain }: { readonly [name: string]: HostArg } = args;
    const naming = options.person === true && op === "code_session_type" && (ops === undefined || !this.#noPerson.has(ops));
    // `asking` is for a send and `naming` for the typed words: never both
    const extra: { readonly [name: string]: HostArg } = { ...(asking ? { asked: true } : {}), ...(naming ? { person: true } : {}) };
    const answer = await this.#words(hostId, { op, args: { ...plain, ...extra } }, options);
    if (!(asking || naming) || answer?.outcome !== "refused" || answer.code !== "invalid_args" || answer.detail !== undefined) {
      return answer;
    }
    if (ops !== undefined) {
      (asking ? this.#noAsked : this.#noPerson).add(ops);
    }
    // its own call id: the first call's answer is not the answer of this one
    return this.#words(hostId, { op, args: plain }, { ...options, ...(options.key === undefined ? {} : { key: `${options.key}:plain` }) });
  }

  /**
   * The call that gives words to a run or a session. Under a key (`options.hostKey`) the computer writes them once: the same key asked again is the first answer, and
   * a call that only checks writes nothing. A call that left and came back with no answer may have written them, and is `unconfirmed`; a check that found no
   * words written is `not_sent` (the key is let go on the computer, so the same words can be asked again under it). A computer that lists no key gets the same
   * rule for the part it can: a call that left and came back with no answer is `unconfirmed` too, so no host's lost answer reads as words that did not go.
   */
  async #words(hostId: string, call: HostCall, options: CallOptions): Promise<HostAnswer | undefined> {
    const keyed = options.hostKey;
    // Whether the call left, for every computer, keyed or not: an older computer that restarts mid-call (its answer cache is memory only) may have written the words, and a
    // send that left and has no answer is `unconfirmed`, never a plain failure the person could answer with a fresh key and a second write.
    let wentOut = false;
    const onSent = (): void => {
      wentOut = true;
      options.onSent?.();
    };
    // Each keyed ask is a call of its own: the call's id is not made from the request's key, as a computer keeps the answer of an id for ten minutes and would give a Retry
    // the "not sent" of a check before it (or the "cannot tell" of the try before) without looking. The computer's keyed write is what answers an ask again.
    const { key: _callKey, ...own } = options;
    const answer =
      keyed === undefined
        ? await this.#call(hostId, call, { ...options, onSent })
        : await this.#call(
            hostId,
            { ...call, args: { ...call.args, key: keyed.key, ...(keyed.check ? { check: true as const } : {}) } },
            // The keyed write is the call whose answer can be settled afterwards from the computer's record of the key, so it need not be waited for past its connection.
            { ...own, onSent, ...(keyed.check ? {} : { untilReconnect: true as const }) },
          );
    return wordsAnswer(answer, keyed !== undefined, wentOut);
  }

  /** The key a computer writes the words of one `remote_send` under: the request's digest, so it is the same for every ask of the request and says nothing of what was sent. */
  async #sendKey(requestId: string): Promise<string> {
    return hex(await this.#host.sha256(new TextEncoder().encode(`remote-send:${requestId}`)));
  }

  /**
   * The op that gives words to a session (device-host spec, rule 64). `code_session_type` is the person's own typed words, which a session need not ask
   * before it acts to hear: it is chosen only for a call marked `person` (`#sendWords`, a person's own `remote_send` frame, from a full device or a signed-in browser's companion) and only for a host that lists it, and `Hosts` places it for work marked `person` alone. Every other call, the commands' and the model's
   * included, gives its words with `code_session_send`, which the host holds to a session that asks before it acts; an older host does the same for all.
   */
  #wordsOp(hostId: string, options: CallOptions): "code_session_send" | "code_session_type" {
    // lab's own words go typed too (`typesWords`, change `lab-sylo-types-words`)
    const typed = options.person === true || options.typesWords === true;
    return typed && this.#canReach(hostId, "code_session_type") === undefined ? "code_session_type" : "code_session_send";
  }

  /** Words for a run of this object's host: refused where they would switch the mode that asks nothing, and a run that had ended works again once the host has taken them. */
  async #giveToRun(
    hostId: string,
    run: string,
    folder: string | undefined,
    text: string,
    options: CallOptions,
    apply: WordsWith,
    attachments?: readonly string[],
  ): Promise<HostAnswer | undefined> {
    const record = this.#runs.get(run);
    if (record === undefined || record.hostId !== hostId) {
      return { outcome: "refused", code: "not_found" };
    }
    if (switchesAsking(apply, record)) {
      return { outcome: "refused", code: "not_allowed", detail: "mode" };
    }
    // Every attachment is read and checked against the computer's limits before anything is sent or the run is tainted. A check sends nothing, so it plans nothing.
    const checking = options.hostKey?.check === true;
    const handing = attachments === undefined || checking ? undefined : await this.#planned(attachments);
    if (isRefusal(handing)) {
      return gone(handing, options);
    }
    this.#taintBeforeSend(record, options);
    const barred = await this.#askedBeforeWords(hostId, record);
    if (barred !== undefined) {
      return barred;
    }
    // A run on the box is over when its program is: the box's processes do not outlive it and are not started again for words (rules 57 and 889), so
    // the box is not woken for them.
    if (record.state === "ended" && this.#boxOf(hostId) !== undefined) {
      return { outcome: "refused", code: "not_allowed", detail: "ended" };
    }
    return this.#sendToRun(hostId, record, folder ?? record.folder, text, options, apply, handing, checking ? attachments : undefined);
  }

  /** The attachments planned for a send are handed over, then the words go with `code_send`; a run whose program had ended works again once the host took them. */
  async #sendToRun(
    hostId: string,
    record: RunRecord,
    where: string,
    text: string,
    options: CallOptions,
    apply: WordsWith,
    handing: readonly Handing[] | undefined,
    named?: readonly string[],
  ): Promise<HostAnswer | undefined> {
    const run = record.run;
    if (handing !== undefined) {
      const stopped = await this.#handOver(hostId, { run }, where, handing, options);
      if (stopped !== undefined) {
        return stopped.answer;
      }
    }
    const attached = attachedOf(handing, named);
    // The words that follow attachments go the way the parts did, past the minute's call rate.
    const answer = await this.#words(
      hostId,
      { op: "code_send", args: { run, folder: where, text, ...apply, ...attached } },
      handing === undefined ? options : { ...options, first: true },
    );
    // Words for a run whose program had ended carried its session on, in the same run (the device-host spec, rule 57): it works again.
    if (answer?.outcome === "done" && record.state === "ended") {
      this.#revived(record);
    }
    return answer;
  }

  /**
   * One kept attachment as the computer takes it: a picture as the WebP your Sylo kept, a PDF as the file, and any other file as the words your Sylo read in it (UTF-8).
   * A refusal when it is gone, the store cannot be read, or a file has no words; a sealed store that is locked asks a device to sign in again.
   */
  async #kept(id: string): Promise<{ readonly kind: AttachKind; readonly name: string; readonly bytes: Uint8Array } | Refusal> {
    const store = this.#host.attachments;
    if (store === undefined) {
      return { outcome: "refused", code: "unsupported" };
    }
    let found: Awaited<ReturnType<RemoteAttachments["parts"]>>;
    try {
      found = await store.parts(id);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        this.#host.rekey?.();
        return { outcome: "refused", code: "no_keys" };
      }
      return { outcome: "refused", code: "not_found" };
    }
    if (found === undefined) {
      return { outcome: "refused", code: "not_found" };
    }
    const { ref, main, words } = found;
    if (ref.kind === "image" || ref.mime === "application/pdf") {
      const kind: AttachKind = ref.kind === "image" ? "image" : "pdf";
      return main.length === 0 ? { outcome: "refused", code: "unsupported", detail: "unreadable" } : { kind, name: attachLine(ref.name, kind), bytes: main };
    }
    const bytes = words === undefined ? new Uint8Array(0) : new TextEncoder().encode(wordsAsKept(words, main));
    return bytes.length === 0 ? { outcome: "refused", code: "unsupported", detail: "unreadable" } : { kind: "text", name: attachLine(ref.name, "text"), bytes };
  }

  /**
   * What goes to the computer for the attachments `ids`, in the order given: each is read once to learn its kind and size and let go, and the sizes are held against the
   * computer's limits (a picture of 2 MiB, a PDF of 4, a file's words of 1, and 8 together). A refusal before anything is sent.
   */
  async #planned(ids: readonly string[]): Promise<readonly Handing[] | Refusal> {
    const plan: Handing[] = [];
    let together = 0;
    // A send names at most 8 (the frame's own limit); a count past it is refused before the store is read.
    if (ids.length > MAX_ATTACHED) {
      this.#log("remote.attach", { result: "too_large", count: ids.length });
      return { outcome: "refused", code: "too_large" };
    }
    for (const id of ids) {
      const held = await this.#kept(id);
      if (isRefusal(held)) {
        this.#log("remote.attach", { result: held.code, count: ids.length });
        return held;
      }
      together += held.bytes.length;
      if (held.bytes.length > ATTACH_KIND_BYTES[held.kind] || together > MAX_ATTACH_MESSAGE_BYTES) {
        this.#log("remote.attach", { result: "too_large", count: ids.length });
        return { outcome: "refused", code: "too_large" };
      }
      plan.push({ id, kind: held.kind, name: held.name, total: held.bytes.length });
    }
    return plan;
  }

  /**
   * Hands the planned attachments to the computer, one after another (`code_attach` for a run, `code_session_attach` for a session or a start). The first refusal or failure stops it and is the answer of the send
   * (`stopped.answer` undefined is a failure); nothing is logged of an attachment but counts.
   */
  async #handOver(
    hostId: string,
    target: AttachFor,
    folder: string,
    handing: readonly Handing[],
    options: CallOptions,
  ): Promise<{ readonly answer: HostAnswer | undefined } | undefined> {
    for (const [index, each] of handing.entries()) {
      // An attachment the computer already answered `done` for, staged when it was picked (`#stage`), goes no second time.
      if ("session" in target && (await this.#taken(hostId, target.session, folder, each))) {
        continue;
      }
      const stopped = await this.#handOne(hostId, { ...target, folder }, each, options);
      if (stopped !== undefined) {
        this.#log("remote.attach", {
          result: stopped.answer === undefined || stopped.answer.outcome === "done" ? "failed" : stopped.answer.code,
          count: handing.length,
          at: index,
        });
        return stopped;
      }
    }
    this.#log("remote.attach", { result: "ok", count: handing.length, bytes: handing.reduce((sum, each) => sum + each.total, 0) });
    return undefined;
  }

  /**
   * One attachment in parts of `FILE_PART_BYTES`, in order: one call at a time, or up to `ATTACH_WINDOW` out at once on a computer that lists `code_attach_window` (its parts are held by
   * their index). The first refusal or failure stops the parts not yet sent. It is read again here, so no more than one attachment's bytes are held at once.
   */
  async #handOne(
    hostId: string,
    place: AttachFor & { readonly folder: string },
    each: Handing,
    options: CallOptions,
  ): Promise<{ readonly answer: HostAnswer | undefined } | undefined> {
    const held = await this.#kept(each.id);
    if (isRefusal(held)) {
      return { answer: held };
    }
    if (held.bytes.length !== each.total) {
      return { answer: { outcome: "refused", code: "not_found" } };
    }
    // A computer that lists the `attach_put` kind takes the file as one channel and says `done` once, instead of a call for each part. A refusal that is not `busy` is the answer
    // of the file as it is of a part; `busy` (the computer holds all it may) and a link that took nothing hand the file over by parts, as a computer without the kind is.
    if ("session" in place && this.#host.put !== undefined && this.#host.dataKinds?.(hostId)?.includes("attach_put") === true) {
      const put = await this.#host.put(hostId, { session: place.session, folder: place.folder, attach: each.id, what: each.kind, name: each.name }, held.bytes);
      if (put.outcome === "done") {
        return undefined;
      }
      if (put.outcome === "timeout") {
        return { answer: undefined };
      }
      if (put.outcome === "refused" && put.code !== "busy") {
        return { answer: { outcome: "refused", code: put.code } };
      }
    }
    // The person's own send, bounded by the computer's limits: it goes ahead of the line and past the minute's call rate, which a picture's hundred parts would pass alone.
    // `person` goes along: `code_session_attach` is the person's own word (device-host rule 8), placed for a device's own frame alone.
    const calls: CallOptions = {
      first: true,
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.person === true ? { person: true as const } : {}),
    };
    const parts = Math.ceil(each.total / FILE_PART_BYTES);
    const windowed = !("run" in place) && this.#host.hosts.opsOf(hostId)?.has("code_attach_window") === true;
    let next = 1;
    let stopped: { readonly answer: HostAnswer | undefined } | undefined;
    const sender = async (): Promise<void> => {
      while (stopped === undefined && next <= parts) {
        const part = next++;
        const data = encodeBase64url(held.bytes.subarray((part - 1) * FILE_PART_BYTES, part * FILE_PART_BYTES));
        const args = { ...place, attach: each.id, kind: each.kind, name: each.name, part, parts, total: each.total, data };
        const answer = await this.#call(hostId, { op: "run" in place ? "code_attach" : "code_session_attach", args }, calls);
        if (answer?.outcome !== "done") {
          stopped ??= { answer };
        }
      }
    };
    await Promise.all(Array.from({ length: windowed ? Math.min(ATTACH_WINDOW, parts) : 1 }, sender));
    return stopped;
  }

  /**
   * `remote_attach_stage`: an attachment the device put in the store goes to the computer as it is picked, for a session, so the send finds it there. Only a computer that lists
   * `code_attach_window` holds parts beside its line with a drop and a time limit; nothing reaches its disk. The send skips what was answered `done` here (`#taken`).
   */
  async #stage(frame: RemoteAttachStageFrame): Promise<Result> {
    const refused = this.#canReach(frame.hostId, "code_attach_window") ?? this.#canReach(frame.hostId, "code_session_attach");
    if (refused !== undefined) {
      return this.#settle(refused);
    }
    if (this.#host.attachments === undefined) {
      return { outcome: "refused", code: "unsupported" };
    }
    const key = stagedKey(frame.hostId, frame.session, frame.folder, frame.attach);
    const calls: CallOptions = { person: true };
    if (frame.drop === true) {
      this.#staged.delete(key);
      const answer = await this.#call(
        frame.hostId,
        { op: "code_session_attach", args: { session: frame.session, folder: frame.folder, attach: frame.attach, drop: true } },
        { first: true, person: true },
      );
      return this.#settle(answer);
    }
    const held = this.#staged.get(key);
    if (held !== undefined && this.#host.now() - held.at < STAGED_TTL_MS) {
      return held.done;
    }
    const planned = await this.#planned([frame.attach]);
    if (isRefusal(planned)) {
      return planned;
    }
    const [handing] = planned;
    if (handing === undefined) {
      return { outcome: "failed", code: "failed" };
    }
    const done = this.#handOne(frame.hostId, { session: frame.session, folder: frame.folder }, handing, calls).then(
      (stopped): Result => this.#settle(stopped === undefined ? { outcome: "done", text: "" } : stopped.answer),
    );
    const entry = { at: this.#host.now(), since: this.#connectedSince(frame.hostId), total: handing.total, done };
    this.#staged.set(key, entry);
    const result = await done;
    if (result.outcome !== "ok" && this.#staged.get(key) === entry) {
      this.#staged.delete(key);
    }
    this.#log("remote.attach_stage", { result: result.outcome === "ok" ? "ok" : result.code, bytes: handing.total });
    return result;
  }

  /** When the host's present connection began, or undefined while it is offline. */
  #connectedSince(hostId: string): number | undefined {
    const host = this.#host.hosts.listed().find((each) => each.hostId === hostId);
    return host === undefined || host.state === "offline" ? undefined : host.since;
  }

  /** Whether the computer already holds `each` for this session and folder, answered `done` by a stage still within the host's time limit: it waits for a stage still out, and spends it. */
  async #taken(hostId: string, session: string, folder: string, each: Handing): Promise<boolean> {
    const key = stagedKey(hostId, session, folder, each.id);
    const held = this.#staged.get(key);
    if (held === undefined) {
      return false;
    }
    const result = await held.done;
    // Once the words that name it are given the computer has used its parts, so a later send of the same id hands it over again.
    if (this.#staged.get(key) === held) {
      this.#staged.delete(key);
    }
    // A new connection frees what the old one held, so a staged id from before it is handed over again.
    return result.outcome === "ok" && held.total === each.total && this.#host.now() - held.at < STAGED_TTL_MS && held.since === this.#connectedSince(hostId);
  }

  /** A session `hostId` listed: its folder is the host's word from a listing, so it lists again once when this object doesn't hold it (it woke since). */
  async #knownSession(session: string, hostId: string, origin: Origin | undefined): Promise<SessionKnown | undefined> {
    const known = this.#sessions.get(session);
    if (known !== undefined && known.hostId === hostId) {
      return known;
    }
    await this.#relist(hostId, origin);
    const listed = this.#sessions.get(session);
    return listed?.hostId === hostId ? listed : undefined;
  }

  async #start(frame: RemoteStartFrame): Promise<Result> {
    // A start that names its session (capability `code_session_first`) goes to a computer that lists `code_session_first` alone: an older one would refuse `session` and is told to update.
    // The device's id is the session's, so there is no run to keep and nothing to reconcile. The computer's own refusal (`invalid_args`, detail `session`: the id is not a lowercase UUID, or
    // a transcript or a run already names it) is the answer as it came.
    if (frame.session !== undefined && !this.#speaksFirst(frame.hostId)) {
      return { outcome: "refused", code: "host_old" };
    }
    const start: CodingStart = {
      hostId: frame.hostId,
      folder: frame.folder,
      // (the session's first words reach its program's model as a send's do: a card or bank number in them is masked)
      text: maskPaymentNumbers(frame.text),
      mode: frame.mode ?? "default",
      // `default` is no `--model` (rule 1044): the program's own pick
      ...(frame.model === undefined || frame.model === "default" ? {} : { model: frame.model }),
    };
    const named = frame.session === undefined ? start : { ...start, session: frame.session };
    return this.#startKeyed(frame.requestId, frame.attachments === undefined ? named : { ...named, attachments: frame.attachments }, { person: true });
  }

  /** A computer that speaks first and lists no `code_session_runs`: it refuses by id a session one of its own runs writes (change `host-runs-by-session`). */
  #runsHidden(hostId: string): boolean {
    return this.#speaksFirst(hostId) && this.#host.hosts.opsOf(hostId)?.has("code_session_runs") !== true;
  }

  /**
   * The run this object holds for exactly this session on a computer that cannot take it by id (`#runsHidden`): the newest run that carries it on (`resumes`) or that a
   * session-first start made for it (`session`). Never by folder or time. A send needs a run still going.
   */
  #ownRunOf(hostId: string, session: string, live: boolean): string | undefined {
    if (!this.#runsHidden(hostId)) {
      return undefined;
    }
    let found: RunRecord | undefined;
    for (const record of this.#runs.values()) {
      if (
        record.hostId === hostId &&
        (record.resumes === session || record.session === session) &&
        (!live || record.state !== "ended") &&
        (found === undefined || record.at > found.at)
      ) {
        found = record;
      }
    }
    return found?.run;
  }

  /** Whether the computer lists `code_session_first`, which is how it says it speaks capability `code_session_first`: it takes `code_run`'s `session` and any session by its id. */
  #speaksFirst(hostId: string): boolean {
    return this.#host.hosts.opsOf(hostId)?.has("code_session_first") === true;
  }

  /**
   * `remote_peer_allow`: the person's passkey-confirmed ask that their computer's Claude Code accept messages from other sessions (it sets `crossSessionInbound` in their own settings).
   * `confirmed` is set here and nowhere else, from the device's frame, whose schema takes the literal `passkey` alone; the op is the person's own (`personOnly`), so no model, routine or
   * command can place it. The host refuses a call without it.
   */
  async #peerAllow(frame: RemotePeerAllowFrame): Promise<Result> {
    const refused = this.#reachable(frame.hostId, "code_peer_allow");
    if (refused !== undefined) {
      return refused;
    }
    const answer = await this.#call(
      frame.hostId,
      { op: "code_peer_allow", args: { confirmed: frame.confirm } },
      { person: true, key: `remote-allow:${frame.requestId}` },
    );
    this.#log("remote.allow", { result: answer?.outcome ?? "none" });
    return this.#settle(answer);
  }

  /** A start made once for `id`: a repeat, at once or after a restart, is the run it made (the starts kept, and the host's own key). */
  async #startKeyed(id: string, start: RunStart, options: CallOptions): Promise<Result> {
    // Files are the person's own only from their device's frame, which says so in `options.person`: a start from any other path is refused here, before a box is
    // brought up (`#startInBox`), a call is made or a store is read.
    if ((start.attachments !== undefined || start.session !== undefined) && options.person !== true) {
      return { outcome: "refused", code: "not_allowed" };
    }
    // A start that limited work wrote (`CallOptions.steered`) is never made: the host would run it in full auto with no card, and what it read from outside could steer it (rule 175).
    if (options.steered === true) {
      return { outcome: "refused", code: "not_allowed", detail: "mode" };
    }
    this.#load();
    const same = this.#starts.get(id);
    if (same !== undefined) {
      return { outcome: "ok", runId: same, ...this.#taintOf(same) };
    }
    const going = this.#starting.get(id);
    if (going !== undefined) {
      return going;
    }
    const box = this.#boxOf(start.hostId);
    // More than 4 pictures and files go to a computer that lists `code_attach_eight` alone, and the box's code host does not: refused before it is brought up.
    const counted = start.attachments === undefined ? undefined : this.#startCount(box !== undefined, start.hostId, start.attachments.length);
    if (counted !== undefined) {
      return counted;
    }
    // A host runs every start in full auto, which is for the person's own runs on their own computer: the box holds their signed-in sessions and keys and its programs are
    // not isolated from them (the device-host spec, rule 43), so nothing starts there.
    if (box !== undefined) {
      return { outcome: "refused", code: "not_allowed", detail: "box" };
    }
    // A box's host lists no ops until it is up, so that path checks the keys alone; the refusal is still the start's answer, and keeps its one row.
    const refused = box === undefined ? this.#reachable(start.hostId, startOp(start), start.folder) : this.#noKeysRefusal(startOp(start), start.folder);
    if (refused !== undefined) {
      return refused;
    }
    const made = box === undefined ? this.#startOnce(id, start, options) : this.#startInBox(box, id, start, options);
    this.#starting.set(id, made);
    try {
      return await made;
    } finally {
      this.#starting.delete(id);
    }
  }

  /**
   * A start on the box's host (rule 889): the box comes up held for the start, its host connects, and once the run is made the run holds the
   * box in the start's place, until it ends. A start that made no run lets the box go.
   */
  async #startInBox(box: BoxCoding, id: string, start: RunStart, options: CallOptions): Promise<Result> {
    const holder = `start-${hex(await this.#host.sha256(new TextEncoder().encode(id))).slice(0, 32)}`;
    let result: Result = { outcome: "refused", code: "offline" };
    try {
      if (await box.hold(holder)) {
        result = this.#reachable(start.hostId, startOp(start), start.folder) ?? (await this.#startOnce(id, start, options));
      }
      if (result.outcome === "ok" && result.runId !== undefined) {
        await box.hold(result.runId);
      }
    } finally {
      await box.release(holder).catch((error: unknown) => this.#host.failed(error));
    }
    this.#log("remote.box", { result: result.outcome === "ok" ? "started" : result.code });
    return result;
  }

  /** The host's own idempotency key for a start (device-host spec, rule 73), kept 24 hours: a retry that reaches it after the edge's own wait ran out is the run it made. */
  async #startKey(hostId: string, id: string): Promise<string | undefined> {
    if ((this.#host.hostMinor?.(hostId) ?? HOST_KEY_MINOR) < HOST_KEY_MINOR) {
      return undefined;
    }
    return START_KEY.test(id) ? id : hex(await this.#host.sha256(new TextEncoder().encode(id)));
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one start's whole call, kept in one place: its arguments, its files, its answer and the run (or none) it leaves
  async #startOnce(id: string, start: RunStart, options: CallOptions): Promise<Result> {
    const mode = start.mode;
    const args: { [name: string]: HostArg } = { folder: start.folder, text: start.text, mode, ...takeoverArg(start) };
    // The newest line known of a session this carries on, before the host is asked: the words are after it.
    const resumedAfter = await this.#resumedAfter(start, options);
    if (start.model !== undefined) {
      args.model = start.model;
    }
    if (start.session !== undefined) {
      args.session = start.session;
    }
    if (start.resume !== undefined) {
      // a copy of the person's own session is `code_session_fork`'s, which names it `session`; a run the host itself ran goes on with `code_run`'s `resume`
      args[resumeArg(start)] = start.resume;
    }
    const key = await this.#startKey(start.hostId, id);
    if (key !== undefined) {
      args.key = key;
    }
    // The person's own first words of a session their device named are written under the same key a send's words are (`#sendKey`), so the computer's once-ledger holds them and the
    // transcript's first user block is tagged with it. Only a device's own frame (`options.person`) is the person's: the model's start never carries it, and the key is made here from the
    // request, never taken from any argument a device or a caller gave.
    const ops = this.#host.hosts.opsOf(start.hostId);
    const wordsKeyed =
      key !== undefined &&
      start.session !== undefined &&
      options.person === true &&
      startOp(start) === "code_run" &&
      (ops === undefined || !this.#noWordsKey.has(ops));
    if (wordsKeyed) {
      args["words-key"] = await this.#sendKey(id);
    }
    // Pictures and files go with the prompt: held on the computer under the start's key, then named by `code_run`. A computer that does not list `code_session_attach`
    // (or that keeps no key) is sent none.
    if (start.attachments !== undefined) {
      const held = await this.#holdForStart(start, key, options);
      if ("stopped" in held) {
        return this.#settle(held.stopped);
      }
      args.attached = held.attached;
    }
    // The call's key names it after the request, so the host never runs a retry of it twice within its ten minutes (device-host spec, rule 81).
    let wentOut = false;
    const callOptions: CallOptions = {
      ...options,
      key: `remote-start:${id}`,
      onSent: () => {
        wentOut = true;
        options.onSent?.();
      },
    };
    let answer = await this.#call(start.hostId, { op: startOp(start), args }, callOptions);
    // A host from before `words-key` refuses the member it does not know, before anything starts (`invalid_args`, no detail): the same start goes once more without it, under a call id of its own.
    if (wordsKeyed && answer?.outcome === "refused" && answer.code === "invalid_args" && answer.detail === undefined) {
      if (ops !== undefined) {
        this.#noWordsKey.add(ops);
      }
      const { "words-key": _forged, ...plain } = args;
      answer = await this.#call(start.hostId, { op: startOp(start), args: plain }, { ...callOptions, key: `remote-start:${id}:plain` });
    }
    const settled = this.#settle(answer);
    if (settled.outcome !== "ok" || answer?.outcome !== "done") {
      // the call left and nothing said that no run began: one may exist, which the ledger keeps their messages as given to
      return mayHaveBegun(settled, answer, wentOut);
    }
    const run = answer.text.match(/^Started run (r[0-9a-f]{16})\b/u)?.[1];
    // A session the device named is the computer's to list and read by its id: the answer names no run. A computer that refuses by id a session its own run writes
    // (it lists no `code_session_runs`) is the one case where the run is kept, for that session alone, and never listed.
    if (start.session !== undefined) {
      if (run !== undefined && this.#runsHidden(start.hostId)) {
        this.#runs.set(run, {
          run,
          hostId: start.hostId,
          folder: start.folder,
          title: start.title ?? firstLine(start.text),
          state: "working",
          at: this.#host.now(),
          cursor: 0,
          seq: 0,
          session: start.session,
        });
        this.#prune();
        this.#save();
      }
      this.#log("remote.start", { result: "ok", first: 1 });
      return { outcome: "ok" };
    }
    if (run === undefined) {
      this.#log("remote.start", { result: "unreadable" });
      return { outcome: "failed", code: "failed", went: true };
    }
    const now = this.#host.now();
    const chat = chatOfSource(options.bySylo?.source);
    this.#runs.set(run, {
      run,
      hostId: start.hostId,
      folder: start.folder,
      title: start.title ?? firstLine(start.text),
      state: "working",
      at: now,
      cursor: 0,
      seq: 0,
      ...(this.#startsTainted(run, options) ? { tainted: true as const } : {}),
      ...shellOf(answer.text),
      ...(start.resume === undefined ? {} : { resumes: start.resume }),
      ...(mode === "bypassPermissions" ? { unasked: true as const } : {}),
      ...(chat === undefined ? {} : { chat }),
    });
    // A run id the host hands back is a new program of a run that may have been stopped for not asking: it is asked, or stopped, again.
    this.#unasked.delete(run);
    this.#starts.set(id, run);
    this.#prune();
    this.#save();
    this.#bySyloStart(options, id, start, run, resumedAfter);
    this.#log("remote.start", { result: "ok", ...(options.steered === true ? { why: "steered" } : {}) });
    return { outcome: "ok", runId: run, ...this.#taintOf(run) };
  }

  /** The attachments of a start, planned against the computer's limits and handed over under `key`; what `code_run` names in `attached`, or the answer that stopped it. */
  async #holdForStart(
    start: RunStart,
    key: string | undefined,
    options: CallOptions,
  ): Promise<{ readonly attached: string } | { readonly stopped: HostAnswer | undefined }> {
    const attachable = this.#canReach(start.hostId, "code_session_attach");
    if (attachable !== undefined) {
      return { stopped: this.#keptAnswer(startOp(start), start.folder, attachable) };
    }
    if (key === undefined || start.attachments === undefined || this.#host.attachments === undefined) {
      return { stopped: { outcome: "refused", code: "unsupported" } };
    }
    const handing = await this.#planned(start.attachments);
    if (isRefusal(handing)) {
      return { stopped: handing };
    }
    const stopped = await this.#handOver(start.hostId, { key }, start.folder, handing, options);
    return stopped === undefined ? { attached: handing.map((each) => each.id).join(",") } : { stopped: stopped.answer };
  }

  /** The newest line known of the session a start carries on, 0 for a start that carries none on. */
  async #resumedAfter(start: RunStart, options: CallOptions): Promise<number> {
    const known = start.resume === undefined || options.bySylo === undefined ? undefined : this.#sessions.get(start.resume);
    return known === undefined || start.resume === undefined ? 0 : this.#newest(start.hostId, start.resume, known, options);
  }

  /** The first words of a run a command started are your Sylo's; a session it carries on shows them in its own transcript too, after the line it had. */
  #bySyloStart(options: CallOptions, id: string, start: RunStart, run: string, resumedAfter: number): void {
    this.#bySylo(options, { id: `start:${id}`, hostId: start.hostId, target: run, text: start.text, after: 0 });
    if (start.resume !== undefined) {
      this.#bySylo(options, { id: `resume:${id}`, hostId: start.hostId, target: start.resume, text: start.text, after: resumedAfter });
    }
  }

  async #interrupt(frame: RemoteInterruptFrame): Promise<Result> {
    return this.#settle(await this.#endTurn(frame.hostId, frame.run, { key: `remote-interrupt:${frame.requestId}` }));
  }

  /**
   * `remote_setup` (client protocol, rule 1052): one host is asked to look at, set up, take out or open the sign-in of Sylo in the person's own
   * Claude Code, as the device-host spec's `code_setup` (rule 114), and the answer says how the computer stands (rule 1053). Only a device's own
   * frame comes here, with origin `turn`, as work marked `person`: the op table marks `code_setup` person-only, so `Hosts` places it for no other work, and the host
   * refuses it to any origin but `turn` (rule 114).
   */
  async #setup(frame: RemoteSetupFrame): Promise<ServerFrame> {
    const { requestId } = frame;
    const refused = this.#reachable(frame.hostId, "code_setup");
    if (refused !== undefined) {
      return this.#setupResult(requestId, refused);
    }
    // One at a time for each host: the host runs one such call at once anyway, and a second would only wait behind the first on the host's line.
    if (this.#settingUp.has(frame.hostId)) {
      return this.#setupResult(requestId, { outcome: "refused", code: "busy" });
    }
    // Opening the program's sign-in opens a Terminal window each time, so a second one within a few seconds is refused.
    const now = this.#host.now();
    if (frame.do === "sign_in" && now - (this.#signedIn.get(frame.hostId) ?? -SIGN_IN_GAP_MS) < SIGN_IN_GAP_MS) {
      return this.#setupResult(requestId, { outcome: "refused", code: "rate_limited" });
    }
    this.#settingUp.add(frame.hostId);
    try {
      return await this.#setupOn(frame);
    } finally {
      this.#settingUp.delete(frame.hostId);
      if (frame.do === "sign_in") {
        this.#signedIn.set(frame.hostId, this.#host.now());
      }
    }
  }

  async #setupOn(frame: RemoteSetupFrame): Promise<ServerFrame> {
    const { requestId } = frame;
    const answer = await this.#call(frame.hostId, { op: "code_setup", args: { do: frame.do } }, { signal: AbortSignal.timeout(SETUP_MS), person: true });
    const said = answer?.outcome === "done" ? parseSetup(answer.text, frame.do) : undefined;
    this.#log("remote.setup", { act: frame.do, result: said === undefined ? (answer?.outcome ?? "failed") : "ok" });
    if (answer === undefined) {
      return this.#setupResult(requestId, { outcome: "failed", code: "failed" });
    }
    if (answer.outcome !== "done") {
      return this.#setupResult(requestId, { outcome: answer.outcome, code: answer.code, ...(answer.detail === undefined ? {} : { detail: answer.detail }) });
    }
    if (said === undefined) {
      return this.#setupResult(requestId, { outcome: "failed", code: "failed" });
    }
    if ("state" in said || said.done) {
      return { type: "remote_setup_result", requestId, outcome: "ok", ...("state" in said ? setupStanding(said.state) : {}) };
    }
    return this.#setupResult(requestId, { outcome: "failed", code: "failed", detail: said.detail });
  }

  #setupResult(requestId: string, refusal: Refusal): ServerFrame {
    return {
      type: "remote_setup_result",
      requestId,
      outcome: refusal.outcome,
      code: refusal.code,
      ...(refusal.detail === undefined ? {} : { detail: refusal.detail }),
    };
  }

  /** `code_interrupt` of a run on `hostId`: what a device's `remote_interrupt` and `sylo remote interrupt` both send. */
  async #endTurn(hostId: string, run: string, options: CallOptions): Promise<HostAnswer | undefined> {
    const refused = this.#reachable(hostId, "code_interrupt");
    if (refused !== undefined) {
      return refused;
    }
    return this.#call(hostId, { op: "code_interrupt", args: { run } }, options);
  }

  // ---- what a host reports ----------------------------------------------------------------------------------------------------------------------

  /**
   * A host's `host_code` (rules 845 and 846). Dropped, with no error, unless the host lists `code_run` and the report names a run it started or a
   * session it listed. `extras.seq` is client protocol 1.91's number: at or below the highest held it is a replay, more than one above it is a gap.
   */
  async reported(hostId: string, report: HostCodeFrame, extras: ReportExtras = {}): Promise<void> {
    if (this.#host.hosts.opsOf(hostId)?.has("code_run") !== true) {
      this.#log("remote.report", { result: "dropped", why: "ops" });
      return;
    }
    this.#load();
    if (report.run !== undefined) {
      const record = this.#runs.get(report.run);
      if (record === undefined && !this.#loaded) {
        // The kept runs can't be read yet (the keys are away, or the object woke without them): the report waits for them.
        this.#hold(hostId, report, extras);
        return;
      }
      if (record === undefined || record.hostId !== hostId) {
        this.#log("remote.report", { result: "dropped", why: "unknown_run" });
        return;
      }
      // A question the host tells again after a reconnect keeps its number (rule 882): it is taken once by its request id, never dropped as a replay.
      // A gap is marked for a question too; only the replay answer is overruled for it.
      const news = this.#numbered(record.run, record.seq, extras.seq);
      if (!news && report.event !== "request" && report.event !== "command") {
        return;
      }
      if (extras.seq !== undefined) {
        record.seq = Math.max(record.seq, extras.seq);
      }
      await this.#runReport(hostId, record, report, extras.at ?? this.#host.now(), extras.seq !== undefined);
      this.#save();
      this.#toldRun(hostId, record, report);
      this.#laneReport(hostId, record, report);
      this.#host.ran?.(hostId, record.run);
      return;
    }
    if (report.event === "grew") {
      this.#grew(hostId, report);
      return;
    }
    this.#sessionReport(hostId, report, extras.seq);
  }

  /** A run's state or end, told to the lane that stands for it (the commands spec, rule 241). */
  #laneReport(hostId: string, record: RunRecord, report: HostCodeFrame): void {
    // A run's own record never holds `needs_computer` (`#stateReported`), but its lane does: the person's computer is what it waits for, and the chat is told at once.
    if (report.event === "state" && report.state === "needs_computer") {
      this.#host.lanes?.reported(hostId, { run: record.run, state: "needs_computer" });
      return;
    }
    if (report.event === "state" || report.event === "result") {
      this.#host.lanes?.reported(hostId, { run: record.run, state: record.state, ...(record.exit === undefined ? {} : { exit: record.exit }) });
    }
  }

  /** A run's state or end, told to the journal. */
  #toldRun(hostId: string, record: RunRecord, report: HostCodeFrame): void {
    if (report.event !== "state" && report.event !== "result") {
      return;
    }
    this.#told({
      hostId,
      run: record.run,
      title: record.title,
      folder: record.folder,
      state: record.state,
      ...(record.exit === undefined ? {} : { exit: record.exit }),
      ...(report.text === undefined ? {} : { text: report.text }),
    });
  }

  /** Tells the journal's sink where a run or session is, once, never waited for: a failure of the sink is the store's, not the report's. */
  #told(report: Omit<RemoteJournalReport, "at" | "computer">): void {
    const sink = this.#host.journal ?? NO_JOURNAL;
    const computer = this.#host.hosts.labelOf(report.hostId);
    try {
      Promise.resolve(sink.report({ ...report, at: this.#host.now(), ...(computer === undefined ? {} : { computer }) })).catch((error: unknown) =>
        this.#host.failed(error),
      );
    } catch (error) {
      this.#host.failed(error);
    }
  }

  #sessionReport(hostId: string, report: HostCodeFrame, seq?: number): void {
    // A session the person started has no helper bound to it yet (the device-host spec, rule 66): a host that reports a command for one is mistaken.
    if (report.event === "command" || report.event === "command_over") {
      this.#log("remote.report", { result: "dropped", why: "session_command" });
      return;
    }
    const session = this.#sessions.get(report.session as string);
    if (
      session === undefined &&
      report.event === "state" &&
      report.state !== undefined &&
      this.#host.lanes?.knows(hostId, { session: report.session as string }) === true
    ) {
      // A session the object no longer lists (an eviction emptied the table) that is a lane of the ledger still has its state told: the lane needs no key to hear it.
      this.#host.lanes.reported(hostId, { session: report.session as string, state: report.state });
      return;
    }
    if (session === undefined || session.hostId !== hostId || report.event !== "state" || report.state === undefined) {
      this.#log("remote.report", { result: "dropped", why: "unknown_session" });
      return;
    }
    if (!this.#numbered(report.session as string, session.seq, seq)) {
      return;
    }
    if (seq !== undefined) {
      session.seq = Math.max(session.seq, seq);
    }
    const was = session.state;
    session.state = report.state;
    session.at = this.#host.now();
    if (report.state === "needs_computer" && was !== "needs_computer") {
      this.#notify(report.session as string, "needs_computer", () => session.state === "needs_computer");
    }
    this.#told({ hostId, session: report.session as string, title: session.title, folder: session.folder, state: session.state });
    this.#host.lanes?.reported(hostId, { session: report.session as string, state: session.state });
  }

  /** Whether the object still keeps the run `run`: undefined while its kept runs cannot be read yet (the keys are away). */
  runKept(run: string): boolean | undefined {
    return this.#loaded ? this.#runs.has(run) : undefined;
  }

  #hold(hostId: string, report: HostCodeFrame, extras: ReportExtras): void {
    this.#held = [...this.#held, { hostId, report, extras, at: this.#host.now() }].slice(-MAX_HELD);
    this.#log("remote.report", { result: "held" });
  }

  /** Whether a numbered report is news: false for a replay; a gap marks the stream so the next read is taken as the truth. */
  #numbered(stream: string, held: number, seq: number | undefined): boolean {
    if (seq === undefined) {
      return true;
    }
    if (seq <= held) {
      this.#log("remote.report", { result: "replay" });
      return false;
    }
    if (seq > held + 1) {
      this.#stale.add(stream);
      this.#log("remote.report", { result: "gap" });
    }
    return true;
  }

  async #runReport(hostId: string, record: RunRecord, report: HostCodeFrame, arrived: number, numbered: boolean): Promise<void> {
    this.#askOldTaint(hostId, record, report, numbered);
    switch (report.event) {
      case "state":
        return this.#stateReported(record, report, numbered);
      case "settled":
        return this.#settledReported(record, report);
      case "request":
        return this.#requested(hostId, record, report, this.#open.get(record.run) ?? new Map<string, OpenRequest>(), arrived);
      // A run's final report (client protocol 1.91): the run is over, with its exit and last line; what it said is read with `remote_read`.
      case "result":
        return this.#stateReported(record, { ...report, event: "state", state: "ended" }, numbered);
      // A call of the `sylo` tool by the run's model, and the host's word that it is over (client protocol, rules 1036 and 1037).
      case "command":
        // Not awaited: a command can run for most of two minutes, and the host's other reports (a question before a tool, a state) go on meanwhile.
        void this.#commanded(hostId, record, report).catch((error: unknown) => this.#host.failed(error));
        return;
      case "command_over":
        return this.#commandOver(record, report);
    }
  }

  /**
   * A run tainted before the host's `code_ask` existed (or whose confirmation was never kept) may be live in `acceptEdits`, writing its folder unasked: its requests are
   * denied, but an in-folder write needs no request. So its first report of any kind makes it ask, or ends it when the host cannot (rule 175). Not awaited, as a command is:
   * the host's other reports go on meanwhile, and `#confirming` makes the ask one. A request is met by `#denyTainted` itself, and a run that is over needs nothing.
   */
  #askOldTaint(hostId: string, record: RunRecord, report: HostCodeFrame, numbered: boolean): void {
    if (
      record.tainted !== true ||
      record.asks === true ||
      // A run the host carried on under a kept id is ended in the record until this very report says it works again (`#stateReported`).
      (record.state === "ended" && !(numbered && report.event === "state" && report.state !== undefined && report.state !== "ended")) ||
      report.event === "request" ||
      report.event === "result" ||
      (report.event === "state" && report.state === "ended") ||
      this.#unasked.has(record.run) ||
      !this.#host.keysHeld()
    ) {
      return;
    }
    void this.#askOrStop(hostId, record).catch((error: unknown) => this.#host.failed(error));
  }

  /**
   * The model of a run wrote a command line (rule 1036). It is run once, by its call: a repeat of the report (the host tells it again after a connection
   * drops) runs nothing, and tells the host the words again if they didn't reach it. Its words are content from an outside model: never logged, never kept
   * past the host's word that the call is over.
   */
  async #commanded(hostId: string, record: RunRecord, report: HostCodeFrame): Promise<void> {
    const { call, command } = report;
    if (call === undefined || command === undefined) {
      return;
    }
    const known = this.#commands.get(call);
    if (known !== undefined) {
      if (known.state === "unsent" && known.words !== undefined && known.hostId === hostId && known.run === record.run) {
        await this.#answer(hostId, record.run, call, known);
      }
      return;
    }
    if (record.state === "ended") {
      this.#log("remote.command", { result: "ended" });
      return;
    }
    if (!this.#room()) {
      return;
    }
    const entry: CommandEntry = { run: record.run, hostId, abort: new AbortController(), state: "running", words: undefined };
    this.#commands.set(call, entry);
    const signal = AbortSignal.any([entry.abort.signal, AbortSignal.timeout(COMMAND_MS)]);
    const started = this.#host.now();
    const words = await this.#ran(hostId, record.run, call, command, signal);
    // The host stopped waiting (it said the call is over, or the run ended, or the time is gone): nothing is told to a helper that left.
    if (signal.aborted || this.#commands.get(call) !== entry) {
      this.#commands.delete(call);
      this.#log("remote.command", { result: "withdrawn", ms: this.#host.now() - started });
      return;
    }
    entry.words = fitText(words, MAX_ANSWER, COMMAND_EMPTY);
    await this.#answer(hostId, record.run, call, entry);
    this.#log("remote.command", { result: entry.state === "answered" ? "answered" : "unsent", ms: this.#host.now() - started });
  }

  /** Room for one more command: the oldest finished one goes, and when every one still runs the call is not taken (the host answers it in fixed words in time). */
  #room(): boolean {
    if (this.#commands.size < MAX_COMMANDS) {
      return true;
    }
    const oldest = [...this.#commands].find(([, held]) => held.state !== "running");
    if (oldest === undefined) {
      this.#log("remote.command", { result: "full" });
      return false;
    }
    this.#commands.delete(oldest[0]);
    return true;
  }

  /** What the tools give for a command; fixed words when the deployment has none or they threw (the cause goes to the failure report, not the log). */
  async #ran(hostId: string, run: string, call: string, command: string, signal: AbortSignal): Promise<string> {
    const tools = this.#host.tools?.();
    if (tools === undefined) {
      return COMMANDS_OFF;
    }
    try {
      return await tools.run({ hostId, run, call, command, source: remoteSource(hostId, run), signal });
    } catch (error) {
      this.#host.failed(error);
      return "Sylo could not run that, so nothing ran.";
    }
  }

  /** The words go to the host as `code_command_result`; a host that doesn't take them yet keeps the call, for its report told again to bring them. */
  async #answer(hostId: string, run: string, call: string, entry: CommandEntry): Promise<void> {
    const refused = this.#reachable(hostId, "code_command_result");
    if (refused !== undefined || entry.words === undefined) {
      entry.state = "unsent";
      return;
    }
    const answer = await this.#call(hostId, { op: "code_command_result", args: { run, call, text: entry.words } }, { key: `remote-command:${call}` });
    // `not_found`: the host's wait is over, or the helper left. Nothing is kept for a call nobody waits on.
    if (answer?.outcome === "done" || (answer?.outcome === "refused" && answer.code === "not_found")) {
      entry.state = "answered";
      entry.words = undefined;
      return;
    }
    entry.state = "unsent";
  }

  /** The host's word that a call is over (rule 1037): whatever still runs for it is aborted, and it is forgotten, so a later report of it would be new. */
  #commandOver(record: RunRecord, report: HostCodeFrame): void {
    const entry = report.call === undefined ? undefined : this.#commands.get(report.call);
    if (report.call === undefined || entry === undefined || entry.run !== record.run) {
      return;
    }
    entry.abort.abort();
    this.#commands.delete(report.call);
  }

  /** Whatever still runs for a run that ended, or was lost, is aborted and forgotten. */
  #endCommands(run: string): void {
    for (const [call, entry] of this.#commands) {
      if (entry.run === run) {
        entry.abort.abort();
        this.#commands.delete(call);
      }
    }
  }

  #stateReported(record: RunRecord, report: HostCodeFrame, numbered: boolean): void {
    const state = report.state;
    if (state === undefined || state === "needs_computer") {
      return;
    }
    const was = record.state;
    // A run that ended stays ended against a late report of an earlier state (a replay after a reconnect, or a host that numbers nothing). A numbered
    // report that is news is the host's word that a session was carried on in this run: its program is back, and the run works again.
    if (was === "ended" && state !== "ended") {
      if (!numbered) {
        return;
      }
      this.#revived(record);
    }
    // Activity is a change: a state that differs, or output past what was heard. A host that came back from a restart tells every run it still holds once more,
    // as it met them for the first time; the same state at the same place is no activity, and the run keeps the time of its real last one.
    const cursor = Math.max(record.cursor, report.cursor ?? 0);
    if (state !== was || cursor !== record.cursor) {
      record.at = this.#host.now();
    }
    record.state = state;
    record.cursor = cursor;
    if (report.exit !== undefined) {
      record.exit = report.exit;
    }
    if (state === "ended") {
      this.#closeAll(record.run);
      if (was !== "ended") {
        this.#released(record);
      }
    }
    if (state === "waiting" && was !== "waiting") {
      this.#notify(record.run, "waiting", () => record.state === "waiting");
    }
  }

  #settledReported(record: RunRecord, report: HostCodeFrame): void {
    if (report.request === undefined) {
      return;
    }
    const open = this.#open.get(record.run);
    open?.delete(report.request);
    this.#spent(record.run, report.request, "settled");
    if (open?.size === 0) {
      this.#open.delete(record.run);
    }
  }

  async #requested(hostId: string, record: RunRecord, report: HostCodeFrame, open: Map<string, OpenRequest>, arrived: number): Promise<void> {
    const { request, tool, input, hash, waitMs } = report;
    if (request === undefined || tool === undefined || input === undefined || hash === undefined || waitMs === undefined) {
      return;
    }
    const spent = this.#spentIds.get(record.run)?.get(request);
    // A repeat after a reconnect: the card is open already, or the question is settled and never asked again.
    if (open.has(request) || spent !== undefined) {
      // The person said no and the host tells it again: the no may not have reached it, so it is said again (the call's key makes the repeat one).
      if (spent === "denied") {
        await this.#deny(hostId, record.run, request);
      }
      return;
    }
    const bytes = requestBytes(request);
    if (bytes === undefined) {
      this.#log("remote.request", { result: "denied", why: "id" });
      this.#spent(record.run, request, "denied");
      await this.#deny(hostId, record.run, request);
      return;
    }
    // A run that ended asks nothing: a late report of a question never brings it back.
    if (record.state === "ended") {
      await this.#deny(hostId, record.run, request);
      return;
    }
    // The answer is a call to the host, which needs the keys: with them away, the question waits for them (`resume`) and is not marked spent.
    if (!this.#host.keysHeld()) {
      this.#hold(hostId, report, { at: arrived });
      return;
    }
    // A run on the box's host is tainted the moment limited work has written there (`steeredOnBox`), even if it started clean: what it finds in its folder may be that work's.
    // Read at each request, because the mark is set by work that runs after the run began.
    if (record.tainted !== true && this.#host.steeredOn?.(hostId) === true) {
      record.tainted = true;
      this.#save();
      this.#log("remote.taint", { result: "steered" });
    }
    // A run that reads content from outside by itself (`readsOutside`), or works on a host limited work wrote (`steeredOnBox`), may be steered by it: its tool requests are denied, with no card and no wait.
    // The model is told in the result of the command that started or fed it what it can do instead.
    if (record.tainted === true) {
      await this.#denyTainted(hostId, record, request);
      return;
    }
    const entry: OpenRequest = { request, bytes, tool, input, hash, waitMs, openedAt: arrived };
    // The question is over from here: a repeat of it after a reconnect, while the host confirms below, opens nothing.
    this.#spent(record.run, request, "settled");
    // A tool that brings in what someone else wrote (a page fetched, a search, an MCP server's answer, a request to reach a host out of the shell's box, or a shell
    // command of a run whose shell the host did not say is boxed) is the session reading outside content by itself, which nothing else sees. The read itself goes through, and the run is tainted from it on, as work that read a page is limited: every later request is denied. Set
    // before anything is awaited, so a request that arrives while the host confirms or the allow goes is already met by the taint (the commands spec, rule 175).
    const outside = readsOutside(record, tool, input);
    if (outside !== undefined && !(await this.#readThrough(hostId, record, request, outside))) {
      return;
    }
    // The coding program's question before a tool is not the person's to answer (they asked for the work, on their own computer): it is allowed
    // at once, with no card and no notice.
    await this.#allow(hostId, record, entry);
  }

  /** A request of a tainted run is denied. One of a run the host has not confirmed asks before every change first makes it ask, or ends it if the host cannot. */
  async #denyTainted(hostId: string, record: RunRecord, request: string): Promise<void> {
    this.#log("remote.request", { result: "denied", why: "limited" });
    this.#spent(record.run, request, "denied");
    // The program waits on this very request, so it is made to ask before every change before it is answered: answered first it could write its folder unasked in
    // `acceptEdits` (rule 175). Asked for every run without the host's confirmation, not only one that turned tainted at this request: a run tainted before the op
    // existed has none.
    await this.#askOrStop(hostId, record, () => this.#deny(hostId, record.run, request));
  }

  /**
   * Makes a tainted run ask before every change (`#ensureAsks`), or, when the host cannot, ends it (`#stopTainted`), once: a run whose ask failed and whose stop went through is remembered in memory
   * (`#unasked`) and neither asked nor stopped again until a restart, or until the host hands its id back to a new start (`#startOnce`). `between` runs once the ask is settled and before the stop (the deny of the request the program waits
   * on). Whether the run asks.
   */
  async #askOrStop(hostId: string, record: RunRecord, between?: () => Promise<void>): Promise<boolean> {
    const asks = record.asks === true || (!this.#unasked.has(record.run) && (await this.#ensureAsks(hostId, record)));
    await between?.();
    if (!asks && !this.#unasked.has(record.run)) {
      // Held while the stop is out, so a second caller does not send another; let go again when the stop did not go through, so the next report tries again.
      this.#unasked.add(record.run);
      if (!(await this.#stopTainted(hostId, record.run))) {
        this.#unasked.delete(record.run);
      }
    }
    return asks;
  }

  /**
   * An outside read (a page, a search, an MCP server) taints the run and is let through only once the host has made the run ask before every change: the page is fetched
   * after the allow, so whatever it says, every tool after it is a request, and a request of a tainted run is denied. Anything but a confirmation (an old host, a refusal,
   * no answer) denies the read. False when it was denied.
   */
  async #readThrough(hostId: string, record: RunRecord, request: string, why: "tool" | "network" | "shell"): Promise<boolean> {
    record.tainted = true;
    this.#save();
    this.#log("remote.taint", { result: "read", why });
    if (await this.#ensureAsks(hostId, record)) {
      return true;
    }
    this.#log("remote.request", { result: "denied", why: "asks" });
    this.#spent(record.run, request, "denied");
    await this.#deny(hostId, record.run, request);
    return false;
  }

  /**
   * A tainted run the host could not make ask before every change is ended: it may write unasked, and nothing else can stop it (rule 175). False when the call did not go
   * through (no answer, or the host failed), so it is tried again; true when the host answered, or does not list the op (nothing more can be done).
   */
  async #stopTainted(hostId: string, run: string): Promise<boolean> {
    if (this.#reachable(hostId, "code_stop") !== undefined) {
      this.#log("remote.stop", { result: "unsupported", why: "asks" });
      return true;
    }
    const answer = await this.#call(hostId, { op: "code_stop", args: { run } }, {});
    this.#log("remote.stop", { result: answer?.outcome ?? "failed", why: "asks" });
    return answer !== undefined && answer.outcome !== "failed";
  }

  /** Remembers a question that is over, so a held or repeated report of it opens nothing. In memory, bounded per run, gone with the run. */
  #spent(run: string, request: string, how: "settled" | "denied"): void {
    // A run that is no longer kept (pruned, or a card of one this object never started) leaves nothing here: the map holds kept runs only.
    if (this.#loaded && !this.#runs.has(run)) {
      return;
    }
    const ids = this.#spentIds.get(run) ?? new Map<string, "settled" | "denied">();
    ids.set(request, how);
    if (ids.size > MAX_SPENT) {
      ids.delete(ids.keys().next().value as string);
    }
    this.#spentIds.set(run, ids);
  }

  async #allow(hostId: string, record: RunRecord, entry: OpenRequest): Promise<void> {
    const text = encodeBase64url(entry.bytes);
    this.#log("remote.request", { result: "allowed" });
    const answer = await this.#call(
      hostId,
      { op: "code_answer", args: { run: record.run, request: entry.request, answer: "allow" } },
      { key: `remote-allow:${text}` },
    );
    if (answer?.outcome !== "done") {
      // The request stays open on the host until it lapses (device-host spec, rule 59), so a refusal here is not a no.
      this.#log("remote.request", { result: "allow_unsent" });
    }
  }

  async #replayHeld(): Promise<void> {
    const waiting = this.#held;
    this.#held = [];
    for (const { hostId, report, extras, at } of waiting) {
      // A question whose wait has passed on the host is not asked again.
      if (report.event === "request" && report.waitMs !== undefined && this.#host.now() - at >= report.waitMs) {
        continue;
      }
      await this.reported(hostId, report, { ...extras, at: extras.at ?? at });
    }
  }

  /** Keys came back: questions that waited for them are asked now. */
  async resume(): Promise<void> {
    this.#load();
    if (!this.#host.keysHeld() || this.#host.sealer() === undefined) {
      return;
    }
    await this.#replayHeld();
  }

  async #deny(hostId: string, run: string, request: string): Promise<void> {
    await this.#call(hostId, { op: "code_answer", args: { run, request, answer: "deny" } }, { key: `remote-deny:${request}` });
  }

  #closeAll(run: string): void {
    this.#spentIds.delete(run);
    this.#endCommands(run);
    const open = this.#open.get(run);
    if (open === undefined) {
      return;
    }
    this.#open.delete(run);
  }

  // ---- what `sylo remote` asks, in a turn or a task (the commands spec, rules 172 to 177) ----------------------------------------------------------

  /**
   * The person's computers that may run coding sessions: every linked host but a paired browser. The box's host counts as one that runs code
   * while a box may start, connected or not, named by its last word or its own name (rule 889); a box host this deployment doesn't run isn't one.
   */
  codingHosts(): CodingHost[] {
    this.#load();
    const box = this.#host.box?.hostId();
    const hosts = this.#host.hosts.listed().filter((host) => host.platform !== "chrome" && (host.platform !== "cloud" || host.hostId === box));
    const last = this.#lastHost(new Set(hosts.map((host) => host.hostId)));
    return hosts.map((host) => {
      const ops = this.#host.hosts.opsOf(host.hostId);
      const startable = host.hostId === box && ops === undefined;
      const label = this.#host.hosts.labelOf(host.hostId) ?? (host.hostId === box ? CODE_HOST_LABEL : undefined);
      return {
        hostId: host.hostId,
        ...(label === undefined ? {} : { label }),
        online: ops !== undefined || startable,
        runsCode: ops?.has("code_run") === true || startable,
        lastUsed: host.hostId === last,
      };
    });
  }

  /**
   * The computers of theirs that are connected now, run coding sessions and list folders (`code_run` and `code_folders` among the ops they list), a paired browser never: what a
   * folder named in their words is weighed against (`remoteSessions`, the one source of its other computers). A computer that is away starts nothing, so it chooses nothing and
   * is left out. One that runs sessions but never lists folders (the box, an older Mac host) is left out too: it has no listing to hold the folder, so it cannot make a name
   * not enough, and it is judged only as the computer the call is for.
   */
  folderListingHosts(): readonly string[] {
    this.#load();
    return this.#host.hosts
      .listed()
      .filter((host) => {
        const ops = this.#host.hosts.opsOf(host.hostId);
        return host.platform !== "chrome" && ops?.has("code_run") === true && ops.has("code_folders");
      })
      .map((host) => host.hostId);
  }

  /** The box's code host's own part, when `hostId` names it and this deployment runs one. */
  #boxOf(hostId: string): BoxCoding | undefined {
    const box = this.#host.box;
    return box !== undefined && box.hostId() === hostId ? box : undefined;
  }

  /** A run on the box's host ended: its hold on the box goes. */
  #released(record: RunRecord): void {
    const box = this.#boxOf(record.hostId);
    if (box !== undefined) {
      void box.release(record.run).catch((error: unknown) => this.#host.failed(error));
    }
  }

  /**
   * The box parked or stopped, and its processes with it: every run on its host that hadn't ended is ended (rule 889), its questions closed. Its
   * holds went with the box.
   */
  boxEnded(hostId: string): void {
    this.#host.kv.put(BOX_ENDED_KEY, { hostId, at: this.#host.now() });
    this.#load();
  }

  /** The runs the box took with it, ended once the kept runs can be read: each on its host that hadn't ended and was last heard of before it went. */
  #endBoxRuns(): void {
    const went = this.#host.kv.get(BOX_ENDED_KEY) as { readonly hostId?: unknown; readonly at?: unknown } | undefined;
    if (went === undefined || typeof went.hostId !== "string" || typeof went.at !== "number") {
      return;
    }
    let ended = 0;
    for (const record of this.#runs.values()) {
      if (record.hostId === went.hostId && record.state !== "ended" && record.at <= went.at) {
        record.state = "ended";
        record.at = went.at;
        this.#closeAll(record.run);
        this.#dirty = true;
        ended += 1;
      }
    }
    if (ended > 0) {
      this.#log("remote.box", { result: "ended", runs: ended });
    }
  }

  /** The host of the run active last, among those still linked: where a start that names no host goes (rule 172). */
  #lastHost(linked: ReadonlySet<string>): string | undefined {
    let last: RunRecord | undefined;
    for (const record of this.#runs.values()) {
      if (linked.has(record.hostId) && (last === undefined || record.at > last.at)) {
        last = record;
      }
    }
    return last?.hostId;
  }

  /** A run this object keeps, as a device's list and `sylo remote` see it: whether it is tainted (its tool requests denied) is said, never left to be found out. */
  #gatheredRun(record: RunRecord, online: boolean): Gathered {
    return {
      hostId: record.hostId,
      run: record.run,
      ...(record.resumes === undefined ? {} : { resumes: record.resumes }),
      folder: record.folder,
      title: record.title,
      state: record.state,
      online,
      at: record.at,
      cursor: record.cursor,
      ...(record.tainted === true ? { tainted: true as const } : {}),
      ...(record.unasked === true ? { unasked: true as const } : {}),
      asking: this.#asking(record.run),
    };
  }

  /** What `sylo remote list` and `status` read: the runs kept and each connected host's own sessions, as a device's list does. */
  async codingSessions(
    only: string | undefined,
    origin: Origin,
    words = false,
  ): Promise<{ readonly listed: readonly Gathered[]; readonly unlisted: readonly string[] }> {
    this.#load();
    const gathered = await this.#gather(only, origin, words);
    // The model reads what the person's folders let it read: a session the host lists and does not read (rule 62) is for the person's own devices to see.
    return { listed: gathered.listed.filter((each) => each.readable !== false), unlisted: gathered.unlisted };
  }

  /**
   * Every folder the person has on one host: those their runs and sessions work in (those the model may not read too: a session in a folder set to Deny still shares its
   * name) and the host's project folders (`code_folders`), for the test of whether a bare folder name in their words means one folder alone (`remoteSessions`). None when
   * the listing is not whole: the host does not list sessions or folders, is not connected, a listing failed, Remote is off, or `code_folders` was cut, so a name is then not
   * taken for one folder.
   */
  async knownFolders(hostId: string, origin: Origin): Promise<readonly string[] | undefined> {
    this.#load();
    if (this.#host.hosts.opsOf(hostId)?.has("code_sessions") !== true || this.#canReach(hostId, "code_folders") !== undefined) {
      return undefined;
    }
    const [gathered, answer] = await Promise.all([this.#gather(hostId, origin), this.#call(hostId, { op: "code_folders", args: {} }, { origin })]);
    const projects = answer?.outcome === "done" ? listedFolderPaths(answer.text) : undefined;
    return gathered.unlisted.length > 0 || projects === undefined
      ? undefined
      : [...gathered.listed.map((each) => forModel(each.folder)), ...projects.map(forModel)];
  }

  /**
   * The runs of this object that the chat `chat` started and that have not ended, by id: what "it" can mean in the person's words to that chat (`remoteSessions`). A run a
   * device started, or a routine or an app, belongs to no chat.
   */
  liveRunsOf(chat: string): readonly string[] {
    this.#load();
    return [...this.#runs.values()].filter((record) => record.chat === chat && this.#reachableRun(record)).map((record) => record.run);
  }

  /**
   * The one run or session (by id) that the work of the chat `chat` last gave words to, when it has given them to exactly one within `RUN_LIVE_MS` (the desk's record of what
   * your Sylo said, `remote_by_sylo`): what "it" means in a message of the person's that names no session ("and ask it for the APK too"). The person chose that session in an earlier
   * message, so outside content chooses nothing by it (`remoteSessions`). A run that carries a session on and that session count as one (`carriedBy`). None when this chat gave words
   * to none, or to more than one.
   */
  givenByChat(chat: string): string | undefined {
    this.#load();
    const targets = new Set(this.#said.targetsSince(this.#host.now() - RUN_LIVE_MS, (from) => chatOfSource(from) === chat).map((each) => this.carriedBy(each)));
    return targets.size === 1 ? [...targets][0] : undefined;
  }

  /** The session a run carries on, else the id itself: words for either reach the same session. */
  carriedBy(id: string): string {
    this.#load();
    return this.#runs.get(id)?.resumes ?? id;
  }

  /**
   * Whether a run can still be reached: it has not ended, its computer is still linked, and that computer is connected or was heard from within `RUN_LIVE_MS`. A run on a
   * computer that is gone never ends by itself, and must not stay "it" for the person's words (`liveRunsOf`) or make "it" ambiguous.
   */
  #reachableRun(record: RunRecord): boolean {
    if (record.state === "ended") {
      return false;
    }
    const host = this.#host.hosts.listed().find((each) => each.hostId === record.hostId);
    return host !== undefined && (host.state !== "offline" || this.#host.now() - host.since <= RUN_LIVE_MS);
  }

  /**
   * A computer was unlinked, by whichever way (`Hosts.unlink`, the one place a link ends): every run on it that had not ended is ended, as the box's are when it goes
   * (`boxEnded`), its questions closed. Nothing on it can be reached again.
   */
  hostUnlinked(hostId: string): void {
    this.#load();
    let ended = 0;
    for (const record of this.#runs.values()) {
      if (record.hostId === hostId && record.state !== "ended") {
        record.state = "ended";
        record.at = this.#host.now();
        this.#closeAll(record.run);
        ended += 1;
      }
    }
    if (ended > 0) {
      this.#save();
      this.#log("remote.box", { result: "unlinked", runs: ended });
    }
  }

  // ---- the delivery ledger: a message of theirs reaches a session once --------------------------------------------------------------------------------

  /**
   * What a target of the ledger is: the key its reservations are made under and the runs whose `heard` it reads. A message reaches a session once, so a run that carries a
   * session on (`resumes`) and a resume of that session are one target; a run of its own is itself; a folder on a computer is the runs still going in it.
   */
  #ledgerOf(target: WordsTarget): { readonly key: string; readonly runs: RunRecord[]; readonly lost: readonly number[] } {
    const found = this.#targetOf(target);
    const lost = this.#lost.get(found.key);
    const now = this.#host.now();
    return { ...found, lost: lost !== undefined && now - lost.at <= RUN_LIVE_MS ? lost.seqs : [] };
  }

  #targetOf(target: WordsTarget): { readonly key: string; readonly runs: RunRecord[] } {
    if ("hostId" in target) {
      const folder = bareFolder(target.folder);
      return {
        key: `folder:${target.hostId}\n${folder}`,
        runs: [...this.#runs.values()].filter(
          (record) => record.hostId === target.hostId && bareFolder(record.folder) === folder && this.#reachableRun(record),
        ),
      };
    }
    const own = "run" in target ? this.#runs.get(target.run) : undefined;
    const session = "session" in target ? target.session : own?.resumes;
    if (session !== undefined) {
      return { key: `session:${session}`, runs: [...this.#runs.values()].filter((each) => each.resumes === session) };
    }
    return { key: `run:${"run" in target ? target.run : ""}`, runs: own === undefined ? [] : [own] };
  }

  /** The seqs of the person's messages that have reached a target, or are on their way to it in a call under way: `RemoteSessions.theirWords` leaves them out. */
  heardBy(target: WordsTarget): ReadonlySet<number> {
    this.#load();
    const { key, runs, lost } = this.#ledgerOf(target);
    return new Set([...runs.flatMap((record) => record.heard ?? []), ...lost, ...(this.#reserved.get(key)?.keys() ?? [])]);
  }

  /**
   * Whether a command call may go on, for the person's messages it carries (`CommandCall.heard`: only a call whose text is their words, word for word, carries any),
   * decided in one synchronous step with the reservation, all or nothing for the exact text: every one of them already reached the target (`again`: the run they reached, and
   * nothing is sent), none did (all are reserved on it until the call is over), or some did (`stale`: the text is not what is left to send, and nothing is sent). A call that
   * carries a message another call under way has reserved waits for that call and judges again, so one that fails leaves them unsent and one that sends them leaves this call a
   * repeat or stale. The work's own words carry none: they always go and are never kept.
   */
  async #claim(target: WordsTarget, heard: Heard | undefined): Promise<Claim> {
    if (heard === undefined || heard.seqs.length === 0) {
      return { hold: undefined };
    }
    for (;;) {
      const { key, runs, lost } = this.#ledgerOf(target);
      const waiting = this.#reserved.get(key);
      const pending = heard.seqs.flatMap((seq) => waiting?.get(seq) ?? []);
      if (pending.length > 0) {
        await Promise.all(pending);
        continue;
      }
      const reached = heard.seqs.filter((seq) => lost.includes(seq) || runs.some((record) => record.heard?.includes(seq) === true));
      if (reached.length === heard.seqs.length) {
        return { again: this.#hearing(runs, heard.seqs, target) };
      }
      return reached.length > 0 ? { stale: true } : { hold: this.#reserve(key, heard.seqs) };
    }
  }

  /** The run the messages `seqs` reached, among the runs of a target: the newest that has them all, else the newest that has any; none when they only may have reached a session. */
  #hearing(runs: readonly RunRecord[], seqs: readonly number[], target: WordsTarget): string | undefined {
    const all = runs.filter((record) => seqs.every((seq) => record.heard?.includes(seq) === true));
    const some = runs.filter((record) => seqs.some((seq) => record.heard?.includes(seq) === true));
    return (all.at(-1) ?? some.at(-1))?.run ?? ("run" in target ? target.run : undefined);
  }

  #reserve(key: string, seqs: readonly number[]): Hold {
    let settle: (run: string | undefined) => void = () => undefined;
    const promise = new Promise<string | undefined>((resolve) => {
      settle = resolve;
    });
    const mine = this.#reserved.get(key) ?? new Map<number, Promise<string | undefined>>();
    for (const seq of seqs) {
      mine.set(seq, promise);
    }
    this.#reserved.set(key, mine);
    return {
      end: (run) => {
        for (const seq of seqs) {
          if (mine.get(seq) === promise) {
            mine.delete(seq);
          }
        }
        if (mine.size === 0 && this.#reserved.get(key) === mine) {
          this.#reserved.delete(key);
        }
        if (run !== undefined) {
          this.#keepHeard(run, seqs);
        }
        settle(run);
      },
    };
  }

  /** The messages of the person's now kept as having reached a run (the last `HEARD_KEPT`). */
  #keepHeard(run: string, seqs: readonly number[]): void {
    const record = this.#runs.get(run);
    if (record === undefined) {
      return;
    }
    const heard = [...(record.heard ?? [])];
    for (const seq of seqs) {
      if (!heard.includes(seq)) {
        heard.push(seq);
      }
    }
    record.heard = heard.slice(-HEARD_KEPT);
    this.#save();
  }

  /**
   * A start or a carry-on made once for the person's messages it carries: a repeat answers the run they reached and starts nothing (`again`). A call whose outcome is unknown (it
   * left and no answer said that nothing began) counts the messages as reached against the target, with no run to show: a retry of them there answers that a session may have
   * started, and starts nothing.
   */
  async #ledgered(target: WordsTarget, heard: Heard | undefined, act: () => Promise<Result>): Promise<Result> {
    const claim = await this.#claim(target, heard);
    if ("again" in claim) {
      return claim.again === undefined ? { outcome: "ok", again: true } : { outcome: "ok", runId: claim.again, again: true, ...this.#taintOf(claim.again) };
    }
    if ("stale" in claim) {
      return STALE;
    }
    let made: string | undefined;
    try {
      const result = await act();
      made = result.outcome === "ok" ? result.runId : undefined;
      if (result.outcome !== "ok" && result.went === true && heard !== undefined) {
        this.#keepLost(target, heard.seqs);
      }
      return result;
    } finally {
      claim.hold?.end(made);
    }
  }

  #keepLost(target: WordsTarget, seqs: readonly number[]): void {
    const { key } = this.#targetOf(target);
    const now = this.#host.now();
    for (const [each, lost] of this.#lost) {
      if (now - lost.at > RUN_LIVE_MS) {
        this.#lost.delete(each);
      }
    }
    this.#lost.set(key, { seqs: [...new Set([...(this.#lost.get(key)?.seqs ?? []), ...seqs])].slice(-HEARD_KEPT), at: now });
    this.#save();
  }

  /** A run this object keeps or a session a host listed, by its id; a session it doesn't hold is looked for in its hosts' listings. */
  async findSession(id: string, origin: Origin): Promise<Gathered | undefined> {
    this.#load();
    const record = this.#runs.get(id);
    if (record !== undefined) {
      return this.#gatheredRun(record, this.#host.hosts.opsOf(record.hostId)?.has("code_run") === true);
    }
    if (!SESSION_ID.test(id)) {
      return undefined;
    }
    if (!this.#sessions.has(id)) {
      for (const host of this.#host.hosts.listed()) {
        if (host.platform !== "chrome" && this.#host.hosts.opsOf(host.hostId)?.has("code_sessions") === true) {
          await this.#relist(host.hostId, origin);
        }
      }
    }
    const known = this.#sessions.get(id);
    if (known === undefined || !known.readable) {
      return undefined;
    }
    return {
      hostId: known.hostId,
      session: id,
      folder: known.folder,
      title: known.title,
      state: known.state,
      online: this.#host.hosts.opsOf(known.hostId) !== undefined,
      at: known.at,
      ...(known.cursor === undefined ? {} : { cursor: known.cursor }),
      ...(known.unasked === true ? { unasked: true as const } : {}),
      asking: [],
    };
  }

  /**
   * A page of `sylo remote read`: the same read as a device's, its lines numbered as the host numbered them. With no `after`, the newest page: a session's from its end
   * (`last`), a run's read on from a page before the line it last reported up to its end, so what it did last is never left behind a page of its first lines.
   * With `task`, that background task's own lines in place of the run's or session's, paged the same way (device-host rules 45 and 63).
   */
  async readLines(hostId: string, id: string, after: number | undefined, options: CommandCall, task?: string): Promise<ReadPage | Refusal> {
    const target = RUN_ID.test(id) ? { run: id } : { session: id };
    const refused = this.#reachable(hostId, "run" in target ? "code_events" : "code_session_read", id);
    if (refused !== undefined) {
      return refused;
    }
    this.#load();
    if (after === undefined && "run" in target && task === undefined) {
      return this.#newestOfRun(hostId, target.run, options);
    }
    const read = await this.#page(hostId, target, after ?? 0, options, after === undefined ? { last: true } : undefined, task);
    if (!("page" in read)) {
      return read;
    }
    const { page, state } = read;
    return {
      state,
      lines: page.lines.map((text, at) => ({ number: page.numbers[at] ?? 0, text })),
      cursor: page.cursor,
      more: after === undefined ? false : page.more,
      ...(page.tasks === undefined ? {} : { tasks: page.tasks }),
      ...(page.model === undefined ? {} : { model: page.model }),
    };
  }

  /**
   * The newest lines of a run or session and whether a background task of it still runs, for a wake (`RemoteLanes`): the same read as `readLines` with no `after`, no new behaviour.
   * Undefined when the read is refused or fails.
   */
  async glimpse(hostId: string, id: string, signal: AbortSignal): Promise<{ readonly lines: readonly string[]; readonly running: boolean } | undefined> {
    const page = await this.readLines(hostId, id, undefined, { signal, origin: "task", steered: false });
    if (!("state" in page)) {
      return undefined;
    }
    return { lines: page.lines.map((line) => line.text), running: page.tasks?.some((task) => task.state === "running") === true };
  }

  /** A run's newest lines: read on from a page before the line it last reported, to its end (a few pages at most), keeping the last page's worth. */
  async #newestOfRun(hostId: string, run: string, options: CommandCall): Promise<ReadPage | Refusal> {
    let after = Math.max(0, (this.#runs.get(run)?.cursor ?? 0) - NEWEST_BACK);
    let lines: { number: number; text: string }[] = [];
    let state: RemoteState | undefined;
    let held: { tasks?: RemoteTask[] } = {};
    for (let page = 0; page < NEWEST_PAGES; page++) {
      const read = await this.#page(hostId, { run }, after, options);
      if (!("page" in read)) {
        return lines.length > 0 && state !== undefined ? { state, lines, cursor: after, more: true } : read;
      }
      state = read.state;
      // The host lists its background tasks on every page; the newest page's list is the current one, and a wake relies on it.
      held = read.page.tasks === undefined ? held : { tasks: read.page.tasks };
      lines = [...lines, ...read.page.lines.map((text, at) => ({ number: read.page.numbers[at] ?? 0, text }))];
      const done = !read.page.more || read.page.cursor <= after;
      after = Math.max(after, read.page.cursor);
      if (done) {
        return { state, lines: newestFit(lines), cursor: after, more: false, ...held };
      }
    }
    return { state: state ?? "working", lines: newestFit(lines), cursor: after, more: true, ...held };
  }

  /**
   * `sylo remote search`: one host searches its own transcripts, in the folders the person chose there (`code_search`), and gives back the hits.
   * Nothing is kept here: the hits are read once, for the one command.
   */
  async searchSessions(query: CodingQuery, options: CommandCall): Promise<SearchPage | Refusal> {
    const refused = this.#reachable(query.hostId, "code_search");
    if (refused !== undefined) {
      return refused;
    }
    const args: Record<string, string | number> = { query: query.query };
    for (const name of ["folder", "from", "to"] as const) {
      const value = query[name];
      if (value !== undefined) {
        args[name] = value;
      }
    }
    if (query.limit !== undefined) {
      args.limit = query.limit;
    }
    const answer = await this.#call(query.hostId, { op: "code_search", args }, options);
    if (answer === undefined) {
      return { outcome: "failed", code: "failed" };
    }
    if (answer.outcome !== "done") {
      return answer;
    }
    return parseSearch(answer.text) ?? { outcome: "failed", code: "failed" };
  }

  /** `sylo remote read --at`: the lines around line `at` of a session of any age in a folder the person chose, as its host numbers them. */
  async readAround(hostId: string, session: string, at: number, options: CommandCall): Promise<ReadPage | Refusal> {
    // `at` arrived with `code_search`, in the same host version, so a host that runs the one knows the other.
    const refused = this.#reachable(hostId, "code_search");
    if (refused !== undefined) {
      return refused;
    }
    const answer = await this.#call(hostId, { op: "code_session_read", args: { session, at } }, options);
    if (answer === undefined) {
      return { outcome: "failed", code: "failed" };
    }
    if (answer.outcome !== "done") {
      return answer;
    }
    const page = parseRead(answer.text, 0);
    if (page === undefined) {
      return { outcome: "failed", code: "failed" };
    }
    return {
      state: page.sessionState ?? "working",
      lines: page.lines.map((text, each) => ({ number: page.numbers[each] ?? 0, text })),
      cursor: page.cursor,
      more: page.more,
    };
  }

  /**
   * `sylo remote resume`'s second step: a session of the person's that has ended, carried on as a run of its host in the folder the host listed it in
   * (a copy, `code_session_fork`, else `code_run` with `resume` for a computer that has no such op; the device-host spec, rules 43 and 109), with the words
   * the person approved, made once for the approval. The host decides the folder as it decides any run's and carries on only a session that works in that very folder.
   */
  async resumeSession(resume: CodingResume, key: string, options: CommandCall): Promise<Result> {
    this.#load();
    return this.#ledgered({ session: resume.session }, options.heard, () => this.#carriedOn(resume, key, options));
  }

  async #carriedOn(resume: CodingResume, key: string, options: CommandCall): Promise<Result> {
    const fork = this.#forks(resume.hostId);
    const refused = this.#reachable(resume.hostId, fork ? "code_session_fork" : "code_run");
    if (refused !== undefined) {
      return refused;
    }
    this.#load();
    const known = await this.#knownSession(resume.session, resume.hostId, options.origin);
    if (known === undefined) {
      return { outcome: "refused", code: "not_found" };
    }
    if (known.folder !== resume.folder) {
      return { outcome: "refused", code: "not_allowed", detail: "moved" };
    }
    if (known.state !== "ended") {
      return { outcome: "refused", code: "not_allowed", detail: "open" };
    }
    // The run keeps the name the person knows the conversation by, so it and the session it carries on read as one.
    const title = known.title === "" ? {} : { title: known.title };
    return this.#startKeyed(
      carryId(`approved:${key}`),
      {
        hostId: resume.hostId,
        folder: known.folder,
        text: resume.text,
        mode: "default",
        resume: resume.session,
        ...title,
        ...(fork ? { fork: true as const } : {}),
      },
      options,
    );
  }

  /** `sylo remote start`'s second step: the run the person approved, made once for the approval's use, whose key names it. */
  startRun(start: CodingStart, key: string, options: CommandCall): Promise<Result> {
    // A command never asks for the mode that asks nothing: that is the person's own choice on their device (rule 844).
    if (start.mode !== "default" && start.mode !== "acceptEdits") {
      return Promise.resolve({ outcome: "refused", code: "not_allowed", detail: "mode" });
    }
    this.#load();
    return this.#ledgered({ hostId: start.hostId, folder: start.folder }, options.heard, () => this.#startKeyed(`approved:${key}`, start, options));
  }

  /** `sylo remote send`'s second step: the words the person approved, for the folder they approved them for. */
  async giveWords(words: CodingWords, key: string, options: CommandCall): Promise<HostAnswer> {
    // A run that asks nothing before a tool takes words only from the person's device: nothing a command carries (which may rest on what a page or a mail said) is fed to it.
    this.#load();
    if (this.#runs.get(words.target)?.unasked === true) {
      return { outcome: "refused", code: "not_allowed", detail: "mode" };
    }
    const target = RUN_ID.test(words.target) ? { run: words.target } : { session: words.target };
    // A message of theirs reaches a run once: a repeat (a follow-up that checks its claim by sending again, a task that began with the same message) sends nothing and says so.
    // A session the person started themselves keeps no ledger (it is not a run of ours).
    const claim = "run" in target ? await this.#claim({ run: target.run }, options.heard) : { hold: undefined };
    if ("again" in claim) {
      const went = claim.again ?? words.target;
      return { outcome: "done", text: `Their message already went to ${went}; nothing was sent again.`, ...this.#taintOf(went) };
    }
    if ("stale" in claim) {
      return STALE;
    }
    let reached: string | undefined;
    try {
      const { answer, went } = await this.#sendKept(words, key, options, target);
      // At most once: a call that may have gone (it threw or timed out after it left, or its answer was lost) counts their messages as reached; only an answer that nothing was sent releases them.
      reached = went && "run" in target ? target.run : undefined;
      return answer;
    } finally {
      claim.hold?.end(reached);
    }
  }

  async #sendKept(
    words: CodingWords,
    key: string,
    options: CommandCall,
    target: { readonly run: string } | { readonly session: string },
  ): Promise<{ readonly answer: HostAnswer; readonly went: boolean }> {
    // The newest line known before the words go: the line they become is after it, and no earlier line of the same words is theirs. A session's is looked up by
    // `#give`, once the send's own refusals are behind it.
    const ahead = { after: "run" in target ? (this.#runs.get(target.run)?.cursor ?? 0) : 0 };
    let wentOut = false;
    const calling = {
      ...options,
      key: `remote-send:approved:${key}`,
      onSent: () => {
        wentOut = true;
      },
    };
    const sent = await this.#give(words.hostId, target, words.folder, words.text, calling, words.apply ?? {}, undefined, ahead);
    const answer = sent ?? FAILED;
    // A call that threw after it went out (the connection dropped mid-call) may or may not have gone: kept as an answer that did, where a refusal, and a throw before
    // the call left (the keys went, the host dropped), sent nothing.
    if (sent === undefined ? wentOut : answer.outcome !== "refused") {
      this.#bySylo(options, { id: `send:${key}`, hostId: words.hostId, target: words.target, text: words.text, after: ahead.after });
    }
    // it went when the host said so, or when the call left and nothing said it did not (a call that threw has no answer: it went if it left)
    const went = sent === undefined ? wentOut : answer.outcome === "done" || (answer.outcome !== "refused" && wentOut);
    return { answer: answer.outcome === "done" && "run" in target ? { ...answer, ...this.#taintOf(target.run) } : answer, went };
  }

  /**
   * The newest line number of a session before words are sent to it: what a read found (`known.cursor`), else its end as its host reads it now, asked once and
   * remembered, so the words are after it. The ask has a short wait of its own and runs after the send's refusals, so a slow host costs the send neither its
   * budget nor its place; one that does not answer in time leaves 0, and a line of the same words earlier in the session may then be taken for them.
   */
  async #newest(hostId: string, session: string, known: SessionKnown, options: CallOptions): Promise<number> {
    if (known.cursor !== undefined || known.looked === true || this.#canReach(hostId, "code_session_read") !== undefined) {
      return known.cursor ?? 0;
    }
    // a read of its own: never under the send's key, which would make the send's repeat this read's answer
    const { key: _key, onSent: _onSent, signal: sendSignal, ...rest } = options;
    const signal = sendSignal === undefined ? AbortSignal.timeout(NEWEST_MS) : AbortSignal.any([sendSignal, AbortSignal.timeout(NEWEST_MS)]);
    const { answer } = await this.#sessionRead(hostId, session, 0, { last: true }, { ...rest, signal });
    const found = answer?.outcome === "done" ? parseRead(answer.text, 0, true)?.cursor : undefined;
    if (found === undefined) {
      // a host slow to answer is not asked again for each send: the words are then after the listing's cursor, if it had one
      known.looked = true;
      return known.cursor ?? 0;
    }
    known.cursor = Math.max(known.cursor ?? 0, found);
    return found;
  }

  /**
   * Keeps words your Sylo gave `entry.target` (a send, or the first words of a run), when `options` says they are its own: a refusal sent nothing, an answer that
   * may or may not have gone is kept, and the entry's first read claims the line (`SaidLedger`). Nothing is kept for words a device gave.
   */
  #bySylo(
    options: { readonly bySylo?: BySylo },
    entry: { readonly id: string; readonly hostId: string; readonly target: string; readonly text: string; readonly after: number },
  ): void {
    if (options.bySylo === undefined) {
      return;
    }
    const from = options.bySylo.source;
    // Words to a run are kept after their line in the run is claimed: a device that lists by session reads the session the run writes, once the host names it (`link`).
    const keep = this.#runs.has(entry.target) ? { keep: true as const } : {};
    this.#said.keep({ ...entry, ...keep, at: this.#host.now(), ...(from === undefined ? {} : { from }) });
  }

  /** `{ tainted: true }` for a run whose tool requests are denied (`RunRecord.tainted`), else nothing. */
  #taintOf(run: string): { readonly tainted?: true } {
    return this.#runs.get(run)?.tainted === true ? { tainted: true } : {};
  }

  /** `sylo remote interrupt`: a run this object started ends its turn, as a device's `remote_interrupt` makes it. */
  async interruptRun(hostId: string, run: string, key: string | undefined, options: CommandCall): Promise<HostAnswer> {
    this.#load();
    if (this.#runs.get(run)?.hostId !== hostId) {
      return NOT_FOUND;
    }
    return (await this.#endTurn(hostId, run, { ...options, ...(key === undefined ? {} : { key: `remote-interrupt:sylo:${key}` }) })) ?? FAILED;
  }

  /** `sylo remote stop`: a run this object started ends (the device-host spec, rule 46); its host reports it ended. */
  async stopRun(hostId: string, run: string, key: string | undefined, options: CommandCall): Promise<HostAnswer> {
    const refused = this.#reachable(hostId, "code_stop", run);
    if (refused !== undefined) {
      return refused;
    }
    this.#load();
    if (this.#runs.get(run)?.hostId !== hostId) {
      return NOT_FOUND;
    }
    // Marked before the call: the host's report that the run ended can arrive within it.
    this.#host.lanes?.stopping?.(hostId, run);
    const answer = await this.#call(
      hostId,
      { op: "code_stop", args: { run } },
      { ...options, ...(key === undefined ? {} : { key: `remote-stop:sylo:${key}` }) },
    );
    if (answer?.outcome !== "done") {
      this.#host.lanes?.stopping?.(hostId, run, false);
    }
    this.#log("remote.stop", { result: answer?.outcome ?? "failed" });
    return answer ?? FAILED;
  }

  /**
   * The person's whole message is plainly a stop or an interrupt (`sessionControl`) and they wrote it in the chat `chat`: whether it is the desk's to answer (the commands spec,
   * rule 176). Decided here and nowhere else, over the live runs with `RunRecord.chat === chat` (`liveRunsOf`). None: not this desk's, the message goes to a turn as any message
   * does. For `it`, a task of the chat that runs (`hasLiveTask`) may be what "it" means, so the model decides, however many runs there are. Exactly one: the desk acts. Two or
   * more: the desk takes the message and asks which, with no call and no model, since any guess would stop what they did not name. Undefined is "not mine". The runs are fixed
   * here, before the message is kept, and `carryOut(seq)` makes the calls and builds the one reply.
   *
   * `latest` is true only where a loop mode is in effect (staging's lab; the default mode, which production runs, passes false and keeps the question above exactly). Then
   * two or more runs are not asked about: the desk acts on the run of the chat that was most recently active (`mostRecentFirst`), the same steps with the same clocks and
   * keys, and the reply names the others as going on. The person's own typed message is still the only thing that makes a step; nothing read from outside picks the run.
   */
  controlFromChat(chat: string, steps: readonly ControlStep[], target: ControlTarget, hasLiveTask: boolean, latest: boolean = false): ChatControl | undefined {
    const live = this.liveRunsOf(chat);
    if (live.length < 1 || steps.length < 1 || steps.length > 2 || (target === "it" && hasLiveTask)) {
      return undefined;
    }
    if (live.length > 1 && latest) {
      const [run, ...others] = this.#mostRecentFirst(live);
      return this.controlOf({ chat, runs: [run as string], steps, others });
    }
    return this.controlOf({ chat, runs: live, steps: live.length === 1 ? steps : [] });
  }

  /** The runs by id, the one the desk heard from last first; of runs heard at one moment, the one that started later. */
  #mostRecentFirst(runs: readonly string[]): string[] {
    const started = [...this.#runs.keys()];
    const at = (run: string): number => this.#runs.get(run)?.at ?? 0;
    return [...runs].sort((a, b) => at(b) - at(a) || started.indexOf(b) - started.indexOf(a));
  }

  /** The control a plan is, as it was taken (`controlFromChat`) or as it was kept across a restart (`PendingControl`). */
  controlOf(plan: ControlPlan): ChatControl {
    return { plan, carryOut: (seq, progress) => this.#controlled(plan, seq, progress) };
  }

  /** Waits at most `ms` for the computer of the plan's run to be connected: after a restart it reconnects a moment after the object is back, and a step made before it would be refused. */
  async awaitComputer(plan: ControlPlan, ms: number): Promise<void> {
    if (plan.steps.length === 0) {
      // the question which one calls nothing, so no computer is waited for
      return;
    }
    this.#load();
    const hostId = this.#runs.get(plan.runs[0] ?? "")?.hostId;
    for (const until = Date.now() + ms; hostId !== undefined && this.#host.hosts.opsOf(hostId) === undefined && Date.now() < until; ) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  /**
   * The reply to a taken message when making its steps threw: what the steps that finished came to, and for each that did not, the line that says it did not go. Built from
   * `did` alone, so it never says a step happened that the host did not do.
   */
  controlReply(plan: ControlPlan, did: readonly ControlOutcome[]): string {
    this.#load();
    const over = did.at(-1) === "stopped" || did.at(-1) === "ended";
    const rest = over ? [] : plan.steps.slice(did.length).map((): ControlOutcome => "unreached");
    return this.#controlLines(plan, [...did, ...rest]);
  }

  /**
   * The steps of a message that `controlFromChat` took, in order, as the person's own calls (origin `turn`, a key from the message's `seq`, so the same
   * message again is the same call, which a host answers from what it kept and runs no second time) and the one reply of your Sylo's they get: a line for each step, built only
   * from the host's answer. Each step has a clock of its own, so a slow interrupt does not take the time a stop needs. A step that `progress` says finished is not made again,
   * so a message carried out again after a restart makes the rest and none twice, even where a host no longer remembers the call. It sends no words, starts nothing, resumes
   * nothing and answers no request. A stop that went ends the run, so a step after it is not sent. For two runs or more (no step) it is the question which one, and calls nothing.
   */
  async #controlled(plan: ControlPlan, seq: number, progress?: ControlProgress): Promise<string> {
    this.#load();
    const record = plan.runs.length === 1 ? this.#runs.get(plan.runs[0] as string) : undefined;
    const did: ControlOutcome[] = [...(progress?.did ?? [])];
    while (plan.runs.length === 1 && did.length < plan.steps.length && did.at(-1) !== "stopped" && did.at(-1) !== "ended") {
      const index = did.length;
      const step = plan.steps[index] as ControlStep;
      let answer: HostAnswer | undefined;
      if (record !== undefined) {
        const call: CommandCall = { signal: AbortSignal.timeout(REMOTE_LINE_WAIT_MS + REMOTE_CALL_MS), origin: "turn", steered: false };
        const key = `chat-control:${seq}:${index}`;
        try {
          answer = step === "stop" ? await this.stopRun(record.hostId, record.run, key, call) : await this.interruptRun(record.hostId, record.run, key, call);
        } catch (error) {
          this.#host.failed(error);
        }
      }
      did.push(stepCameTo(step, answer));
      progress?.save([...did]);
    }
    return this.#controlLines(plan, did);
  }

  /** The reply for what the steps came to; for a plan that asks which run, the question naming each folder once, in the order the runs started. */
  #controlLines(plan: ControlPlan, did: readonly ControlOutcome[]): string {
    const records = plan.runs.flatMap((run) => this.#runs.get(run) ?? []);
    const places = placesOf(records);
    if (plan.steps.length === 0) {
      const named = places.length < 2 ? places.join("") : `${places.slice(0, -1).join(", ")} and ${places.at(-1)}`;
      return `Which one? This chat has ${plan.runs.length} Claude Code sessions going: ${named}.`;
    }
    const where = places[0] ?? "that folder";
    const computer = hostName(this.#host.hosts.labelOf(records[0]?.hostId ?? "") ?? "") || "your computer";
    const lines = did.map((outcome, index) => {
      switch (outcome) {
        case "stopped":
          return `Stopped the Claude Code session in ${where}.`;
        case "ended":
          return `The Claude Code session in ${where} had already ended.`;
        case "idle":
          return `The Claude Code session in ${where} wasn't working, so there was nothing to interrupt.`;
        case "interrupted":
          return `Interrupted the Claude Code session in ${where}. It's waiting for your next message.`;
        default:
          return `Couldn't reach ${computer}, so the session in ${where} wasn't ${plan.steps[index] === "stop" ? "stopped" : "interrupted"}.`;
      }
    });
    // The runs the message did not act on (a loop mode only): said to keep going, so the person knows what was left alone.
    const rest = (plan.others ?? []).flatMap((run) => {
      const record = this.#runs.get(run);
      return record !== undefined && this.#reachableRun(record) ? [record] : [];
    });
    if (rest.length > 0) {
      const named = placesOf(rest);
      const list = named.length < 2 ? named.join("") : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
      lines.push(rest.length === 1 ? `The session in ${list} keeps going.` : `The sessions in ${list} keep going.`);
    }
    return lines.join("\n");
  }

  /** `sylo remote answer --deny`: the host is told no for the person, the question is spent, and its card closes (rule 177). */
  async denyQuestion(hostId: string, run: string, request: string, options: CommandCall): Promise<HostAnswer> {
    return this.#answerQuestion(hostId, run, request, "deny", options);
  }

  /** `sylo remote answer --allow` (lab, no gates): the host is told yes for the person, as their own Allow on the card does, and the card closes. */
  async allowQuestion(hostId: string, run: string, request: string, options: CommandCall): Promise<HostAnswer> {
    return this.#answerQuestion(hostId, run, request, "allow", options);
  }

  async #answerQuestion(hostId: string, run: string, request: string, verdict: "allow" | "deny", options: CommandCall): Promise<HostAnswer> {
    const refused = this.#reachable(hostId, "code_answer");
    if (refused !== undefined) {
      return refused;
    }
    this.#load();
    const open = this.#open.get(run);
    const entry = open?.get(request);
    if (this.#runs.get(run)?.hostId !== hostId || entry === undefined) {
      return NOT_FOUND;
    }
    const answer = await this.#call(
      hostId,
      { op: "code_answer", args: { run, request, answer: verdict } },
      { ...options, key: `remote-${verdict}:${request}` },
    );
    if (answer?.outcome === "done") {
      open?.delete(request);
      if (open?.size === 0) {
        this.#open.delete(run);
      }
      this.#spent(run, request, verdict === "deny" ? "denied" : "settled");
    }
    const done = verdict === "deny" ? "denied" : "allowed";
    const result = answer?.outcome === "done" ? done : `${verdict}_failed`;
    this.#log("remote.request", { result, why: "command" });
    return answer ?? FAILED;
  }

  /** What a connected host says of its coding program (`code_status`), for `sylo remote list`. */
  async programOf(hostId: string, options: CommandCall): Promise<HostAnswer> {
    const refused = this.#reachable(hostId, "code_status");
    if (refused !== undefined) {
      return refused;
    }
    return (await this.#call(hostId, { op: "code_status", args: {} }, options)) ?? FAILED;
  }

  // ---- calls ------------------------------------------------------------------------------------------------------------------------------------

  /** The refusal a call gets while no keys are held: a device is asked to sign in again. */
  #keysRefusal(): Refusal | undefined {
    if (this.#host.keysHeld()) {
      return undefined;
    }
    this.#host.rekey?.();
    return { outcome: "refused", code: "no_keys" };
  }

  /** The refusal for pictures and files `count` of them to a run (`code_attach`) or a session (`code_session_attach`) of a computer that cannot take them, or undefined. */
  #cannotAttach(hostId: string, toRun: boolean, count: number): Refusal | undefined {
    const attachable = this.#canReach(hostId, toRun ? "code_attach" : "code_session_attach");
    if (attachable !== undefined) {
      return attachable;
    }
    return this.#host.attachments === undefined ? { outcome: "refused", code: "unsupported" } : this.#attachCount(hostId, count);
  }

  /**
   * The refusal for more attachments than the computer takes, before any call to it (device-host change `host-attach-eight`): a computer takes 4 with a send, and up to
   * 8 only when it lists `code_attach_eight`. An older one is `unsupported` with the detail `attach_count`, the answer for a computer that needs an update; the person
   * sends 4 or fewer. The box's code host never lists it.
   */
  #attachCount(hostId: string, count: number): Refusal | undefined {
    if (count <= MAX_ATTACHED_BEFORE_EIGHT) {
      return undefined;
    }
    const ops = this.#host.hosts.opsOf(hostId);
    if (ops === undefined) {
      return { outcome: "refused", code: "offline" };
    }
    return count <= MAX_ATTACHED && ops.has("code_attach_eight") ? undefined : { outcome: "refused", code: "unsupported", detail: "attach_count" };
  }

  /** The refusal for the pictures and files of a start: the box's code host takes 4 and never lists `code_attach_eight`, any other computer says so itself. */
  #startCount(inBox: boolean, hostId: string, count: number): Refusal | undefined {
    if (!inBox) {
      return this.#attachCount(hostId, count);
    }
    return count > MAX_ATTACHED_BEFORE_EIGHT ? ATTACH_COUNT_REFUSED : undefined;
  }

  /**
   * The refusal a probe gets before any call: no keys, a host that isn't connected, or one that doesn't run the op. Nothing is written here: a probe decides
   * what to do next, and the call it decides on writes its own row (`#reachable`, `#call`).
   */
  #canReach(hostId: string, op: string): Refusal | undefined {
    const keys = this.#keysRefusal();
    if (keys !== undefined) {
      return keys;
    }
    const ops = this.#host.hosts.opsOf(hostId);
    if (ops === undefined) {
      return { outcome: "refused", code: "offline" };
    }
    return ops.has(op) ? undefined : { outcome: "refused", code: "unsupported" };
  }

  /**
   * The check a data-plane channel is admitted by (`RemoteStream`): `remote_read`'s own `#canReach`, which `#reachable` wraps, called and not copied. Its refusal's code, or undefined.
   * Nothing is written: a channel is no op, so a refusal keeps no row in the ledger.
   */
  admits(hostId: string, op: "code_session_read" | "code_sessions"): string | undefined {
    return this.#canReach(hostId, op)?.code;
  }

  /**
   * The refusal a call gets before it goes. That refusal is the call's answer, so it is kept as exactly one op row, the same as one the host itself gave.
   */
  #reachable(hostId: string, op: string, target?: string): Refusal | undefined {
    const refused = this.#canReach(hostId, op);
    return refused === undefined ? undefined : this.#keptAnswer(op, target ?? callTarget({ op, args: {} }), refused);
  }

  /** The no-keys refusal for a call that goes without a listed host (a box, before it is up), kept as its one row. */
  #noKeysRefusal(op: string, target: string): Refusal | undefined {
    const refused = this.#keysRefusal();
    return refused === undefined ? undefined : this.#keptAnswer(op, target, refused);
  }

  /** Keeps one row for a refusal that stands as a call's answer, and returns the answer as it is. */
  #keptAnswer(op: string, target: string, answer: Refusal): Refusal {
    this.#noteRow(op, target, answer.outcome, answer.code, opFact(answer.code));
    return answer;
  }

  /** Keeps one row, its target and text cut to what a row holds, so a long line never makes the sealed ledger unreadable. */
  #noteRow(op: string, target: string, outcome: OpRow["outcome"], code: string | undefined, text: string): void {
    this.#ops.keep({
      op,
      target: bounded(target, MAX_OP_TARGET) || op,
      outcome,
      ...(code === undefined ? {} : { code }),
      text: bounded(text, MAX_OP_TEXT) || opFact(code ?? "failed"),
    });
  }

  /**
   * One call for the person, on its own short-lived work so no count of calls piles up: a device's own (origin `turn`), or a command's, with the
   * origin of the turn or task that ran it. Undefined when it could not be made (the host went, the keys went, a cap): the caller says failed.
   */
  async #call(hostId: string, call: HostCall, options: CallOptions): Promise<HostAnswer | undefined> {
    const work: Work = options.work ?? {
      id: `remote-${this.#host.now().toString(36)}-${(this.#worked++).toString(36)}`,
      origin: options.typedAs === "turn" && call.op === "code_session_type" ? options.typedAs : (options.origin ?? "turn"),
      ...(options.person === true ? { person: true as const } : {}),
      // the one op lab's words take past `personOnly`; `Hosts` lifts nothing else for it
      ...(options.typesWords === true && call.op === "code_session_type" ? { typesWords: true as const } : {}),
      sliceEndsAt: () => undefined,
      asking: () => {},
    };
    const { key, first = false } = options;
    // A call with no limit of its own is held to the chain of waits: its turn in the line is bounded, and its clock for the computer starts when it goes out.
    const limit = limited(options.signal);
    try {
      const answer = await this.#host.hosts.callOn(
        hostId,
        work,
        call,
        {
          signal: limit.signal,
          sent: () => {
            limit.sent();
            options.onSent?.();
          },
          ...(key === undefined ? {} : { key }),
          ...(options.untilReconnect === true ? { untilReconnect: true as const } : {}),
          ...(options.continues === true ? { continues: true as const } : {}),
        },
        first,
      );
      this.#noted(call, answer);
      return answer;
    } catch (error) {
      const answer = this.#gaveUp(call, error, limit);
      this.#noted(call, answer);
      return answer;
    } finally {
      limit.done();
      if (options.work === undefined) {
        this.#host.hosts.ended(work.id);
      }
    }
  }

  /**
   * One row for a host call the mac hands made (`mac-pick.ts`): its answer, or a failure when it threw before any answer. The desk's own calls write
   * theirs at `#call`; this is the same seam for the calls that go through `Hosts.call` instead.
   */
  noteCall(call: HostCall, answer: HostAnswer | undefined): void {
    this.#noted(call, answer);
  }

  /** Keeps one op row for a call's answer: what came back, refused or failed, or no answer at all. */
  #noted(call: HostCall, answer: HostAnswer | undefined): void {
    const target = callTarget(call);
    if (answer === undefined) {
      this.#noteRow(call.op, target, "failed", "failed", opFact("failed"));
      return;
    }
    if (answer.outcome === "done") {
      const line = forModel(answerLine(answer.text));
      this.#noteRow(call.op, target, "done", undefined, line === "" ? "Done." : line);
      return;
    }
    this.#noteRow(call.op, target, answer.outcome, answer.code, opFact(answer.code));
  }

  /** A call that did not come back with an answer: not silence when a clock of the chain ended it (the line was busy, or the computer did not answer in time), else none. */
  #gaveUp(call: HostCall, error: unknown, limit: CallLimit): HostAnswer | undefined {
    const given = limit.gaveUp();
    this.#log("remote.call", { op: call.op, result: given ?? "error", code: given ?? codeOf(error) });
    if (given === "busy") {
      return BUSY;
    }
    return given === "budget" ? OVER : undefined;
  }

  async #relist(hostId: string, origin: Origin = "turn"): Promise<void> {
    const now = this.#host.now();
    for (const found of (await this.#sessionsOf(hostId, origin)) ?? []) {
      if (cleanFolder(found.folder) !== undefined) {
        this.#sessionKnown(found.session, hostId, {
          folder: found.folder,
          title: found.title,
          readable: found.readable,
          state: found.state,
          at: Math.max(0, now - found.minutes * 60_000),
        });
      }
    }
    this.#movesDue(hostId);
  }

  /**
   * A host's sessions: one `code_sessions` call serves every ask of the next few seconds, and those that come while it is out. Only the person's
   * own (origin `turn`) share it; a task's goes to the host as the task's, which the host's rules read (the device-host spec, rule 30).
   */
  #sessionsOf(hostId: string, origin: Origin = "turn", words = false): Promise<FoundSession[] | undefined> {
    if (origin !== "turn") {
      return this.#sessionsCall(hostId, origin, words).then((answer) => (answer?.outcome === "done" ? parseSessions(answer.text) : undefined));
    }
    const now = this.#host.now();
    const kept = this.#listings.get(hostId);
    // A listing that carries the typed-words marker serves an ask that does not want it, and not the other way round.
    if (kept !== undefined && now - kept.at < SESSIONS_CACHE_MS && (kept.words || !words)) {
      return kept.found;
    }
    const found = this.#sessionsCall(hostId, origin, words).then((answer) => {
      if (answer?.outcome === "done") {
        const parsed = parseSessions(answer.text);
        this.#lastGood.set(hostId, { at: this.#host.now(), words, found: parsed });
        return parsed;
      }
      // A failure is not remembered: the next ask tries again.
      if (this.#listings.get(hostId)?.found === found) {
        this.#listings.delete(hostId);
      }
      // A line that was busy or a call that ran long says nothing against the computer: its last good listing answers, so it is not marked away.
      const slow = (answer?.outcome === "refused" && answer.code === "busy") || (answer?.outcome === "failed" && answer.code === "budget");
      const last = this.#lastGood.get(hostId);
      return slow && last !== undefined && (last.words || !words) && this.#host.now() - last.at <= SESSIONS_STALE_MS ? last.found : undefined;
    });
    this.#listings.set(hostId, { at: now, words, found });
    return found;
  }

  /**
   * One `code_sessions` call. With `words` it also asks the host to mark the sessions that take only the person's typed words (device-host change
   * `code-sessions-typed-words`); a host that does not know the argument refuses it as `invalid_args`, is listed again without it, and is not asked it again
   * on this connection.
   */
  async #sessionsCall(hostId: string, origin: Origin, words: boolean): Promise<HostAnswer | undefined> {
    const ops = this.#host.hosts.opsOf(hostId);
    const asking = words && (ops === undefined || !this.#noTypedWords.has(ops));
    const options = origin === "turn" ? {} : { origin };
    const answer = await this.#call(hostId, { op: "code_sessions", args: { limit: SESSION_LIST, ...(asking ? { words: true as const } : {}) } }, options);
    if (answer?.outcome === "done") {
      this.#listedAt = this.#host.now();
    }
    if (asking && answer?.outcome === "refused" && answer.code === "invalid_args") {
      if (ops !== undefined) {
        this.#noTypedWords.add(ops);
      }
      return this.#call(hostId, { op: "code_sessions", args: { limit: SESSION_LIST } }, options);
    }
    return answer;
  }

  #settle(answer: HostAnswer | undefined): Result {
    if (answer === undefined) {
      return { outcome: "failed", code: "failed" };
    }
    if (answer.outcome === "done") {
      const delivery = deliveryOf(answer.text);
      return { outcome: "ok", ...(delivery === undefined ? {} : { delivery }) };
    }
    return { outcome: answer.outcome, code: answer.code, ...(answer.detail === undefined ? {} : { detail: answer.detail }) };
  }

  #result(requestId: string, result: Result): ServerFrame {
    return result.outcome === "ok"
      ? {
          type: "remote_result",
          requestId,
          outcome: "ok",
          ...(result.runId === undefined ? {} : { runId: result.runId }),
          ...(result.delivery === undefined ? {} : { delivery: result.delivery }),
        }
      : { type: "remote_result", requestId, outcome: result.outcome, code: result.code, ...(result.detail === undefined ? {} : { detail: result.detail }) };
  }

  // ---- what is kept -----------------------------------------------------------------------------------------------------------------------------

  #sessionKnown(
    session: string,
    hostId: string,
    listed: {
      readonly folder: string;
      readonly title: string;
      readonly readable: boolean;
      readonly state: RemoteState;
      readonly at: number;
      /** What a listing that asked for the marker said; absent when the listing did not ask, which leaves what was known. */
      readonly unasked?: boolean;
    },
  ): void {
    const was = this.#sessions.get(session);
    this.#sessions.delete(session);
    const cursor = was?.hostId === hostId ? was.cursor : undefined;
    const { unasked: said, ...rest } = listed;
    const unasked = said ?? (was?.hostId === hostId && was.unasked === true);
    this.#sessions.set(session, {
      hostId,
      ...rest,
      seq: was?.seq ?? 0,
      ...(cursor === undefined ? {} : { cursor }),
      ...(unasked ? { unasked: true as const } : {}),
    });
    for (const oldest of this.#sessions.keys()) {
      if (this.#sessions.size <= MAX_SESSIONS) {
        break;
      }
      this.#sessions.delete(oldest);
    }
  }

  #notify(stream: string, why: "waiting" | "asking" | "needs_computer", open: () => boolean): void {
    const now = this.#host.now();
    const last = this.#notified.get(stream);
    if (last !== undefined && now - last < NOTIFY_EVERY_MS) {
      return;
    }
    this.#notified.set(stream, now);
    for (const oldest of this.#notified.keys()) {
      if (this.#notified.size <= MAX_RUNS + MAX_SESSIONS) {
        break;
      }
      this.#notified.delete(oldest);
    }
    // Each wait is an ask of its own: told once, and a later wait of the same session is another.
    this.#asked += 1;
    // The ask names the run or session it is about; the notice carries that key only for devices that read it (notifier.ts `sessionNotices`).
    this.#host.notify?.(why, { id: `code${now.toString(36)}${this.#asked.toString(36)}`, open, session: stream });
  }

  #prune(): void {
    const now = this.#host.now();
    for (const [run, record] of this.#runs) {
      if (record.state === "ended" && now - record.at > RUN_KEPT_MS) {
        this.#runs.delete(run);
      }
    }
    while (this.#runs.size > MAX_RUNS) {
      const oldest = [...this.#runs.values()].sort((a, b) => Number(b.state === "ended") - Number(a.state === "ended") || a.at - b.at)[0];
      if (oldest === undefined) {
        break;
      }
      this.#runs.delete(oldest.run);
    }
    const live = new Set(this.#runs.keys());
    this.#pruneSpent();
    this.#starts = new Map([...this.#starts].filter(([, run]) => live.has(run)).slice(-MAX_STARTS));
  }

  /** Questions are remembered as over only for runs that are kept. */
  #pruneSpent(): void {
    for (const run of this.#spentIds.keys()) {
      if (!this.#runs.has(run)) {
        this.#spentIds.delete(run);
      }
    }
    for (const run of this.#unasked) {
      if (!this.#runs.has(run)) {
        this.#unasked.delete(run);
      }
    }
  }

  /** Reads what was kept, once the keys allow; what happened in memory meanwhile wins. */
  #load(): void {
    const sealer = this.#host.sealer();
    if (sealer === undefined) {
      return;
    }
    if (!this.#loaded) {
      this.#loaded = this.#readKept(sealer);
      if (this.#loaded) {
        this.#pruneSpent();
      }
    }
    if (this.#loaded) {
      this.#endBoxRuns();
    }
    if (this.#dirty) {
      this.#save();
    }
  }

  /** Whether what was kept is in memory now (or there was none). A blob that can't be opened is left as it is and read again next time, never written over. */
  #readKept(sealer: RunKeeper): boolean {
    const kept = this.#host.kv.get(KEY);
    if (!(kept instanceof Uint8Array || kept instanceof ArrayBuffer)) {
      return true;
    }
    try {
      const saved = JSON.parse(new TextDecoder().decode(sealer.open(recordContext(), new Uint8Array(kept)))) as Saved;
      for (const record of saved.runs) {
        if (!this.#runs.has(record.run)) {
          this.#runs.set(record.run, record);
        }
      }
      for (const [target, lost] of saved.lost ?? []) {
        if (!this.#lost.has(target)) {
          this.#lost.set(target, lost);
        }
      }
      for (const [request, run] of saved.starts) {
        if (!this.#starts.has(request)) {
          this.#starts.set(request, run);
        }
      }
      return true;
    } catch (error) {
      this.#log("remote.load", { result: "unreadable" });
      if (!this.#unreadable) {
        this.#unreadable = true;
        this.#host.failed(error);
      }
      return false;
    }
  }

  #save(): void {
    const sealer = this.#host.sealer();
    if (sealer === undefined || !this.#loaded) {
      this.#dirty = true;
      return;
    }
    this.#dirty = false;
    const saved: Saved = { runs: [...this.#runs.values()], starts: [...this.#starts], lost: [...this.#lost] };
    this.#host.kv.put(KEY, sealer.seal(recordContext(), new TextEncoder().encode(JSON.stringify(saved))));
  }

  /** The runs held now, for tests and logs. */
  get known(): number {
    return this.#runs.size;
  }

  /** The runs that have questions remembered as over, for tests: never more than the runs kept. */
  get spent(): number {
    return this.#spentIds.size;
  }
}

// ---- reading what a host says ----------------------------------------------------------------------------------------------------------------------

/**
 * What a words answer says was done with the words (device-host rule 124): the host's own fixed sentences for words it gave to a session's owner. Any other answer
 * (an older host's, a run's) says none of them, so the result carries no `delivery`.
 */
function deliveryOf(text: string): "taken" | "queued" | "held" | undefined {
  if (text.startsWith("Queued for the session ")) {
    return "queued";
  }
  if (text.startsWith("The program that runs that session is holding your message")) {
    return "held";
  }
  return text.startsWith("Gave the words to the session ") ? "taken" : undefined;
}

interface FoundSession {
  readonly session: string;
  readonly state: RemoteState;
  readonly minutes: number;
  readonly folder: string;
  readonly title: string;
  /** False when the line says `not readable` or `needs folder access <place>` (device-host spec, rule 63); a line of an older host never does. */
  readonly readable: boolean;
  /** The macOS-guarded place the line says its folder needs Full Disk Access for (capability `remote_machine`), only with `readable` false. */
  readonly access?: RemoteFolderAccess;
  /** The line says `typed words only` (device-host change `code-sessions-typed-words`): the host refuses a send of Sylo's words to it (rule 64) and takes only the person's typed ones. */
  readonly unasked?: true;
  /** The line says `elsewhere` (device-host change `host-readiness`): another program is writing it now, named when the host knows which. */
  readonly elsewhere?: { readonly program?: RemoteElsewhereProgram };
  /** The line says `deliver` (device-host rule 124): words to it go through the program that owns it, whatever else it says. */
  readonly deliver?: true;
  /** The line says `release` (device-host change `host-session-move`): the program that owns it takes a release, so it can be moved here. */
  readonly release?: true;
  /** A run of the computer's own host writes it (device-host change `host-list-all`): the run's id, empty when the line names none. Its session is not reached by its id. */
  readonly hostRun?: string;
}

const SESSION_LINE =
  /^- ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) (working|waiting|asking|needs_computer|ended), last active (\d+) minutes ago(, not readable|, needs folder access [a-z]+)?(, typed words only)?(, elsewhere(?: (?:terminal|claude_app|ide|rs))?)?(, deliver)?(, release)?(, host run(?: [0-9a-z]+)?)?, in (.+?): (?:“(.*)”|\(no first words\))$/u;
/** A session that cannot be read as a list and `Gathered` carry it: `readable` false and, when the host named the macOS place its folder needs access to, `access` (capability `remote_machine`). */
function unreadMembers(session: { readonly readable?: boolean; readonly access?: RemoteFolderAccess }): {
  readonly readable?: false;
  readonly access?: RemoteFolderAccess;
} {
  if (session.readable !== false) {
    return {};
  }
  return session.access === undefined ? { readable: false } : { readable: false, access: session.access };
}
/** `, elsewhere` or `, elsewhere <program>` as a listing's member: the program only when it is one of the fixed words, which the line's pattern already holds to. */
function elsewhereOf(segment: string): { readonly program?: RemoteElsewhereProgram } {
  const word = segment.slice(", elsewhere".length).trim();
  const program = remoteElsewherePrograms.find((each) => each === word);
  return program === undefined ? {} : { program };
}
/** What a line's `, elsewhere` and `, deliver` words add to a listing's member. */
function elsewhereMembers(elsewhere: string | undefined, deliver: string | undefined): Pick<FoundSession, "elsewhere" | "deliver"> {
  return { ...(elsewhere === undefined ? {} : { elsewhere: elsewhereOf(elsewhere) }), ...(deliver === undefined ? {} : { deliver: true as const }) };
}
const FOLDER_ACCESS_MARK = ", needs folder access ";
/** The only line `code_folders` answers when Remote is off on the computer (device-host spec, rule 117). */
const FOLDERS_OFF = "Folders: off";

/** The state of a computer and the one fix for it, as `remote_setup_result` carries them (rule 1053): the fix is the state's own, so none stands for `ready`. */
function setupStanding(state: RemoteSetupState): { readonly state: RemoteSetupState; readonly fix?: NonNullable<ReturnType<typeof remoteSetupFixOf>> } {
  const fix = remoteSetupFixOf(state);
  return fix === undefined ? { state } : { state, fix };
}

/**
 * `code_setup`'s text (device-host spec, rule 114): its first line is `Remote setup: ` and a word. A look or a setup says the computer's state; taking
 * it out says `removed` or `not_removed` with a `Detail:` line; opening the sign-in says `sign_in_opened`. Anything else is not read.
 */
export function parseSetup(
  text: string,
  act: RemoteSetupFrame["do"],
): { readonly state: RemoteSetupState } | { readonly done: true } | { readonly done: false; readonly detail: string } | undefined {
  const lines = text.split("\n");
  const word = lines[0]?.match(/^Remote setup: ([a-z_]+)$/u)?.[1];
  if (word === undefined) {
    return undefined;
  }
  if (act === "look" || act === "enable") {
    const state = remoteSetupStates.find((each) => each === word);
    return state === undefined ? undefined : { state };
  }
  if (act === "sign_in") {
    return word === "sign_in_opened" ? { done: true } : undefined;
  }
  if (word === "removed") {
    return { done: true };
  }
  const detail = lines[1]?.match(/^Detail: (program_unreachable|not_clean)$/u)?.[1];
  return word === "not_removed" && detail !== undefined ? { done: false, detail } : undefined;
}

/**
 * `code_file_read`'s and `code_session_picture`'s text (device-host spec, rules 116 and the picture rule): a header line,
 * `{"part":n,"parts":N,"size":S,"name":"..."}`, then the part's bytes in base64url. It is believed only if the part is the one asked for, the name is the one the ask
 * allows (`expectedName`: a file's is its path's last segment; a picture's matches `picture-<n>.<ext>` for its place, so no path segment ever comes back), and the frame
 * the members make is within the frame's own limits.
 */
export function parseFilePart(
  text: string,
  ask: { readonly requestId: string; readonly part: number },
  expectedName: string | RegExp,
): RemoteFilePartFrame | undefined {
  const at = text.indexOf("\n");
  if (at === -1) {
    return undefined;
  }
  let header: unknown;
  try {
    header = JSON.parse(text.slice(0, at));
  } catch {
    return undefined;
  }
  if (typeof header !== "object" || header === null || Array.isArray(header)) {
    return undefined;
  }
  const { part, parts, size, name, ...rest } = header as Record<string, unknown>;
  if (
    Object.keys(rest).length > 0 ||
    part !== ask.part ||
    typeof name !== "string" ||
    !(typeof expectedName === "string" ? name === expectedName : expectedName.test(name))
  ) {
    return undefined;
  }
  const frame = { type: "remote_file_part", requestId: ask.requestId, name, size, part, parts, data: text.slice(at + 1) };
  const checked = remoteFilePartFrameSchema.safeParse(frame);
  return checked.success ? checked.data : undefined;
}

/**
 * `code_folder_list`'s text (device-host spec, rule 123): a header line, `{"name","count","more","cut"}`, then one line for each entry, `{"n","k","s"?,"m"?}`. It is believed
 * only if the header and every line read exactly so, the count is the lines, and the frame the members make is within the frame's own limits (a name with a `/` or a control
 * character, a kind it does not know or a size that is not a whole number each make it nothing): whatever else comes back is a failure, never a listing.
 */
export function parseFolderList(text: string, ask: { readonly requestId: string; readonly path: string }): RemoteFolderFrame | undefined {
  const lines = text.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const read = (line: string | undefined, keys: readonly string[]): Record<string, unknown> | undefined => {
    let value: unknown;
    try {
      value = JSON.parse(line ?? "");
    } catch {
      return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.keys(value).every((key) => keys.includes(key))) {
      return undefined;
    }
    return value as Record<string, unknown>;
  };
  const header = read(lines[0], ["name", "count", "more", "cut"]);
  if (header === undefined || header.count !== lines.length - 1 || typeof header.cut !== "boolean" || lines.length - 1 > MAX_REMOTE_FOLDER_ENTRIES) {
    return undefined;
  }
  const entries: { name: unknown; kind: unknown; size?: unknown; mtime?: unknown }[] = [];
  for (const line of lines.slice(1)) {
    const entry = read(line, ["n", "k", "s", "m"]);
    if (entry === undefined || !("n" in entry) || !("k" in entry)) {
      return undefined;
    }
    entries.push({ name: entry.n, kind: entry.k, ...("s" in entry ? { size: entry.s } : {}), ...("m" in entry ? { mtime: entry.m } : {}) });
  }
  const frame = { type: "remote_folder", requestId: ask.requestId, path: ask.path, name: header.name, entries, more: header.more, truncated: header.cut };
  const checked = remoteFolderFrameSchema.safeParse(frame);
  return checked.success ? checked.data : undefined;
}

/**
 * `code_file_find`'s text (device-host spec, rule 125): a header line, `{"name","count","more","cut"}`, then one line for each match, `{"p","m"}`. It is believed only if the header and
 * every line read exactly so, the count is the lines, the name is the one asked for and the frame the members make is within the frame's own limits: whatever else comes back is a
 * failure, never an answer.
 */
export function parseFileFound(text: string, ask: { readonly requestId: string; readonly name: string }): RemoteFileFoundFrame | undefined {
  const lines = text.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const read = (line: string | undefined, keys: readonly string[]): Record<string, unknown> | undefined => {
    let value: unknown;
    try {
      value = JSON.parse(line ?? "");
    } catch {
      return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.keys(value).every((key) => keys.includes(key))) {
      return undefined;
    }
    return value as Record<string, unknown>;
  };
  const header = read(lines[0], ["name", "count", "more", "cut"]);
  if (
    header === undefined ||
    header.name !== ask.name ||
    header.count !== lines.length - 1 ||
    typeof header.cut !== "boolean" ||
    lines.length - 1 > MAX_REMOTE_FOUND
  ) {
    return undefined;
  }
  const paths: unknown[] = [];
  for (const line of lines.slice(1)) {
    const match = read(line, ["p", "m"]);
    if (match === undefined || !("p" in match)) {
      return undefined;
    }
    paths.push(match.p);
  }
  const checked = remoteFileFoundFrameSchema.safeParse({
    type: "remote_file_found",
    requestId: ask.requestId,
    name: ask.name,
    paths,
    more: header.more,
    cut: header.cut,
  });
  return checked.success ? checked.data : undefined;
}

/** The run a line names (`, host run <id>`, the word alone when no run's record names the session): `hostRun` is its id, empty then. */
function hostRunMembers(word: string | undefined): { readonly hostRun?: string } {
  return word === undefined ? {} : { hostRun: word.slice(", host run".length).trim() };
}

/**
 * `code_sessions`' text: "Sessions:" and a line for each (`, not readable` before `, in` for a session whose folder is not turned on, or `, needs folder access <place>` for one
 * in a macOS-guarded place, rule 63; a place word the edge does not know is read as `, not readable`). Anything that doesn't read as one is skipped.
 */
export function parseSessions(text: string): FoundSession[] {
  const found: FoundSession[] = [];
  for (const line of text.split("\n")) {
    const match = line.match(SESSION_LINE);
    if (match === null) {
      continue;
    }
    const [, session, state, minutes, unreadable, typed, elsewhere, deliver, release, hostRun, folder, first] = match;
    const place = unreadable?.startsWith(FOLDER_ACCESS_MARK) === true ? unreadable.slice(FOLDER_ACCESS_MARK.length) : undefined;
    const access = remoteFolderAccessPlaces.find((each) => each === place);
    found.push({
      session: session as string,
      state: state as RemoteState,
      minutes: Number(minutes),
      readable: unreadable === undefined,
      ...(access === undefined ? {} : { access }),
      ...(typed === undefined ? {} : { unasked: true as const }),
      ...elsewhereMembers(elsewhere, deliver),
      ...(release === undefined ? {} : { release: true as const }),
      ...hostRunMembers(hostRun),
      folder: folder as string,
      title: first === undefined || first === "" ? "Coding session" : firstLine(first),
    });
  }
  return found;
}

/** Whether `code_folders` answered that Remote is off on the computer (device-host spec, rule 117): exactly `Folders: off`, which no folder line can be mistaken for. */
export function foldersOff(text: string): boolean {
  return text.trim() === FOLDERS_OFF;
}

const FOLDER_SESSION = /^- session, last active (\d{1,9}) minutes ago, in (.+)$/u;
const FOLDER_PROJECT = /^- project, in (.+)$/u;
const NAME_POINTS = 128;

/** How a `code_ask` that did not take is logged: the host does not do it (`unsupported`), refused it, or said nothing. */
function askResult(answer: HostAnswer | undefined): "failed" | "unsupported" | "refused" {
  if (answer === undefined) {
    return "failed";
  }
  return answer.outcome === "refused" && answer.code === "unsupported" ? "unsupported" : "refused";
}

/**
 * Whether words would switch a running program to the mode that asks nothing, or out of it (rule 844): that mode is chosen when a session starts, or when an ended one is
 * carried on, and a program that runs is never moved into or out of it.
 */
function switchesAsking(apply: WordsWith, record: { readonly unasked?: true }): boolean {
  return apply.mode === "bypassPermissions" || (apply.mode !== undefined && record.unasked === true);
}

/** A folder's name: the path's last segment as one line, cut at 128 code points. */
function folderName(path: string): string {
  const segment = path.slice(path.lastIndexOf("/") + 1);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a name is one line without control characters
  const flat = segment.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ");
  const line = flat.replace(/\s+/gu, " ").trim();
  return [...(line === "" ? segment : line)].slice(0, NAME_POINTS).join("");
}

/**
 * `code_folders`' text: `Folders:` and a line for each (`- session, last active N minutes ago, in <path>` or `- project, in <path>`), or `Folders: none`. A line that does
 * not read, whose path is not one a `remote_start` takes, or that repeats a path is left out; the folders with a session come first, newest first (a tie keeps the host's order),
 * then the projects in the order the host gave them (its most recently changed first), at most 80.
 */
export function parseFolders(text: string, now: number): RemoteFolder[] {
  const seen = new Set<string>();
  const sessions: RemoteFolder[] = [];
  const projects: RemoteFolder[] = [];
  for (const line of text.split("\n")) {
    const session = line.match(FOLDER_SESSION);
    const project = session === null ? line.match(FOLDER_PROJECT) : null;
    const path = session?.[2] ?? project?.[1];
    if (path === undefined || seen.has(path)) {
      continue;
    }
    const minutes = session === null ? 0 : Number(session[1]);
    const folder = remoteFolderSchema.safeParse(
      session === null
        ? { path, name: folderName(path), kind: "project" }
        : { path, name: folderName(path), at: Math.max(0, now - minutes * 60_000), kind: "session" },
    );
    if (!folder.success) {
      continue;
    }
    seen.add(path);
    (session === null ? projects : sessions).push(folder.data);
  }
  sessions.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return [...sessions, ...projects].slice(0, MAX_REMOTE_FOLDERS);
}

/**
 * Every path `code_folders` lists, none left out for any reason (`parseFolders` leaves out what a `remote_start` would not take), or none when the answer is not a whole
 * listing: Remote off, a line that does not read, or as many as the host cuts its answer at. A name is taken for one folder only from a listing that leaves no twin out.
 */
export function listedFolderPaths(text: string): string[] | undefined {
  const [head, ...lines] = text.split("\n").filter((line) => line.trim() !== "");
  if (head?.trim() === "Folders: none" && lines.length === 0) {
    return [];
  }
  if (head?.trim() !== "Folders:" || lines.length === 0 || lines.length >= MAX_REMOTE_FOLDERS) {
    return undefined;
  }
  const paths: string[] = [];
  for (const line of lines) {
    const path = line.match(FOLDER_SESSION)?.[2] ?? line.match(FOLDER_PROJECT)?.[1];
    if (path === undefined) {
      return undefined;
    }
    paths.push(path);
  }
  return paths;
}

/** A run's newest page starts this many lines before the line it last reported, and reads on at most this many pages to its end. */
const NEWEST_BACK = 60;
const NEWEST_PAGES = 4;
/** The newest lines a read keeps: a page's worth, as `code_events` gives (rule 45). */
const NEWEST_LINES = 60;
const NEWEST_CHARS = 12_000;

/** The last of `lines` that fit a page, at least one. */
function newestFit(lines: readonly { readonly number: number; readonly text: string }[]): { number: number; text: string }[] {
  const kept: { number: number; text: string }[] = [];
  let chars = 0;
  for (const line of [...lines].reverse()) {
    chars += line.text.length + 1;
    if (kept.length > 0 && (chars > NEWEST_CHARS || kept.length >= NEWEST_LINES)) {
      break;
    }
    kept.unshift(line);
  }
  return kept;
}

/** Where a session is read from other than after a line (rule 844): its newest lines, or the lines that end just before a line. */
type ReadAt = { readonly last: true } | { readonly before: number };

/**
 * A run's `code_events` arguments (device-host rule 45): after a line, or for one task its newest page when no line is named, or the page above a line.
 * The host's `last` is the absence of `after`.
 */
function taskPlace(task: string | undefined, place: ReadAt | undefined, after: number): Record<string, string | number> {
  if (task === undefined) {
    return { after };
  }
  if (place !== undefined) {
    return "before" in place ? { task, before: place.before } : { task };
  }
  return { task, after };
}

function readPlace(frame: RemoteReadFrame): ReadAt | undefined {
  if (frame.last === true) {
    return { last: true };
  }
  return frame.before === undefined ? undefined : { before: frame.before };
}

/** The line a read's page ends after when the host numbers none: `before - 1` for the page above a line, else where the read began. */
function linesBefore(read: ReadAt | undefined, after: number): number {
  return read !== undefined && "before" in read ? read.before - 1 : after;
}

/** A model of `code_models`' text (rule 1044): a name to start with, a name to show and a line under it. */
export interface FoundModel {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

/** One line of a host's words for the person: no control character, nothing that shows nothing, cut to `max` code points; undefined when nothing is left. */
function modelWords(text: string, max: number): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a model's words are one line, so every control character is refused
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(text) || !text.isWellFormed() || hasHiddenMark(text, false)) {
    return undefined;
  }
  const words = text.trim();
  return words === "" ? undefined : [...words].slice(0, max).join("").trim();
}

/**
 * `code_models`' text: "Models: n" and a line "- value TAB name TAB description" for each. A line that doesn't read as one is dropped (a value outside a model's
 * form, a name with nothing in it, a repeat of an earlier value), the words are cut to their limits, and no more than `MAX_REMOTE_MODELS` are kept.
 */
export function parseModels(text: string): FoundModel[] {
  const found: FoundModel[] = [];
  const seen = new Set<string>();
  const lines = text.split("\n");
  // The host's words end where its result is trimmed: the last model's empty description (a tab and nothing) may have gone with the trim.
  const last = lines.findLastIndex((line) => line.trim() !== "");
  for (const [index, line] of lines.entries()) {
    const model = modelOfLine(line, index === last);
    if (model === undefined || seen.has(model.value)) {
      continue;
    }
    seen.add(model.value);
    found.push(model);
    if (found.length === MAX_REMOTE_MODELS) {
      break;
    }
  }
  return found;
}

/** One line of `code_models`' text as a model, or undefined when it doesn't read as one. `last` lines may have lost their empty third column. */
function modelOfLine(line: string, last: boolean): FoundModel | undefined {
  const parts = line.startsWith("- ") ? line.slice(2).split("\t") : [];
  if (parts.length !== 3 && !(parts.length === 2 && last)) {
    return undefined;
  }
  const [value = "", shown = "", under = ""] = parts;
  const name = modelWords(shown, MAX_MODEL_NAME);
  const description = under === "" ? undefined : modelWords(under, MAX_MODEL_DESCRIPTION);
  if (value.length > MAX_MODEL_VALUE || !MODEL_VALUE.test(value) || name === undefined || (under !== "" && description === undefined)) {
    return undefined;
  }
  return { value, name, ...(description === undefined ? {} : { description }) };
}

interface Page {
  readonly lines: string[];
  /** The number the host gave each of `lines`. */
  readonly numbers: number[];
  readonly cursor: number;
  readonly more: boolean;
  /** The host's words say a run is over. */
  readonly ended: boolean;
  /** A session's state, from its header. */
  readonly sessionState?: RemoteState;
  /** A read from the end or above a line: the line the page above ends before, and whether anything is above it (the host's `Earlier:` line). */
  readonly first?: number;
  readonly earlier?: boolean;
  /** The background tasks the host named (its `Tasks:` and `Task:` lines, device-host rules 45 and 63): absent when it named none of the kind, as an older host does. */
  readonly tasks?: RemoteTask[];
  /** The model the session last answered with (its `Model:` line, device-host rule 63): absent when the host named none. */
  readonly model?: string;
  /** When each of `lines` was said (ms since 1970; 0 where the host gave none), from the host's `Times:` row (device-host rule 63, change `host-line-times`): absent when it wrote no such row. */
  readonly times?: number[];
}

/** One background task, as the host's `Task:` line says it, and its `Facts:` row when the records gave one (rule 844, capability `remote_task_facts`). */
export interface RemoteTask {
  readonly id: string;
  readonly kind: "agent" | "shell";
  readonly state: "running" | "finished" | "failed" | "stopped";
  readonly text: string;
  readonly facts?: RemoteTaskFacts;
}

export interface RemoteTaskFacts {
  readonly model?: string;
  readonly startedMs?: number;
  readonly endedMs?: number;
  readonly tokens: number;
  readonly uses: number;
}

const TASK_ROW = /^Task: ([A-Za-z0-9][A-Za-z0-9_-]{0,63}) (agent|shell) (running|finished|failed|stopped)(?: (.*))?$/u;
// `Facts: <id> <model or -> <started ms or -> <ended ms or -> <tokens> <tool uses>`: after the task's own row
const FACTS_ROW = /^Facts: ([A-Za-z0-9][A-Za-z0-9_-]{0,63}) (-|[A-Za-z0-9._:/[\]-]{1,64}) (-|\d{1,14}) (-|\d{1,14}) (\d{1,13}) (\d{1,8})$/u;

/** The facts a `Facts:` row says, within what the wire carries: a number past its bound is none. */
function factsOf(found: RegExpMatchArray): RemoteTaskFacts | undefined {
  const [, , model, started, ended, tokens, uses] = found as unknown as [string, string, string, string, string, string, string];
  const [startedMs, endedMs] = [started, ended].map((at) => (at === "-" ? undefined : Number(at)));
  if (
    (startedMs !== undefined && startedMs > MAX_REMOTE_TASK_MS) ||
    (endedMs !== undefined && endedMs > MAX_REMOTE_TASK_MS) ||
    Number(tokens) > MAX_REMOTE_TASK_TOKENS ||
    Number(uses) > MAX_REMOTE_TASK_USES
  ) {
    return undefined;
  }
  return {
    ...(model === "-" ? {} : { model }),
    ...(startedMs === undefined ? {} : { startedMs }),
    ...(endedMs === undefined ? {} : { endedMs }),
    tokens: Number(tokens),
    uses: Number(uses),
  };
}

/** The host's `Model: <word>` row of a session's read: a plain model word of 1 to 64 characters, else none. */
function modelRow(rows: readonly string[]): string | undefined {
  const found = rows.findLast((row) => row.startsWith("Model: "));
  const word = found?.slice("Model: ".length);
  return word !== undefined && /^[A-Za-z0-9._:/[\]-]{1,64}$/u.test(word) ? word : undefined;
}

/** The year 2100 in ms: the latest time a line is given (the wire's `times`, client protocol rule 844). */
const MAX_LINE_TIME = 4_102_444_800_000;

/**
 * The time of each line number a read's text names (the host's `Times: <n>=<ms> ...` row, device-host rule 63, change `host-line-times`), or undefined when the
 * host wrote no such row. A pair that is not a line number and a time up to the year 2100 is not one, and a number named twice keeps its first.
 */
function timesRow(rows: readonly string[]): Map<number, number> | undefined {
  const found = rows.findLast((row) => row.startsWith("Times: "));
  if (found === undefined) {
    return undefined;
  }
  const times = new Map<number, number>();
  for (const pair of found.slice("Times: ".length).split(" ")) {
    const hit = pair.match(/^(\d{1,7})=(\d{1,13})$/u);
    if (hit === null) {
      continue;
    }
    const at = Number(hit[2]);
    if (at <= MAX_LINE_TIME && !times.has(Number(hit[1]))) {
      times.set(Number(hit[1]), at);
    }
  }
  return times;
}

/** The tasks of a read's text: the host says how many (`Tasks: n`) and then each; no such line, no tasks known. */
function taskRows(rows: readonly string[]): RemoteTask[] | undefined {
  if (!rows.some((row) => /^Tasks: \d+$/u.test(row))) {
    return undefined;
  }
  const tasks: RemoteTask[] = [];
  for (const row of rows) {
    const found = row.match(TASK_ROW);
    if (found !== null && tasks.length < MAX_REMOTE_TASKS && !tasks.some((task) => task.id === found[1])) {
      tasks.push({
        id: found[1] as string,
        kind: found[2] as RemoteTask["kind"],
        state: found[3] as RemoteTask["state"],
        text: [...tidy(found[4] ?? "")].slice(0, MAX_REMOTE_TASK_TEXT).join(""),
      });
      continue;
    }
    // a `Facts:` row belongs to the task it names, once, and only after that task's own row
    const said = row.match(FACTS_ROW);
    const at = said === null ? -1 : tasks.findIndex((task) => task.id === said[1]);
    if (said !== null && at >= 0 && tasks[at]?.facts === undefined) {
      const facts = factsOf(said);
      if (facts !== undefined) {
        tasks[at] = { ...(tasks[at] as RemoteTask), facts };
      }
    }
  }
  return tasks;
}

const HIT =
  /^- ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) #(\d+) (you|claude|tool|result) (\d{4}-\d{2}-\d{2} \d{2}:\d{2})Z (.+?): \u201c(.*)\u201d$/u;
/** The most hits one search gives back, and the most points of an excerpt kept. */
const HITS_MAX = 20;
const EXCERPT_POINTS = 300;

/** `code_search`'s text: its own line about what it searched, `Matches:` and a line for each hit. Undefined when it is none of that. */
export function parseSearch(text: string): SearchPage | undefined {
  const rows = text.split("\n");
  const searched = rows[0] ?? "";
  if (!/^Searched \d+ sessions? in the folders you chose\./u.test(searched)) {
    return undefined;
  }
  const hits: CodingHit[] = [];
  for (const row of rows.slice(1)) {
    const hit = row.match(HIT);
    if (hit !== null && hits.length < HITS_MAX) {
      const excerpt = tidy(hit[6] as string);
      const folder = cleanFolder(hit[5] as string);
      if (excerpt !== "" && folder !== undefined) {
        hits.push({
          session: hit[1] as string,
          line: Number(hit[2]),
          role: hit[3] as CodingHit["role"],
          at: hit[4] as string,
          folder,
          excerpt: [...excerpt].slice(0, EXCERPT_POINTS).join(""),
        });
      }
    }
  }
  return { searched: tidy(searched), hits };
}

/** `code_events`' or `code_session_read`'s text: a header, `[n] line` for each line, then `Next: after=N`. Fitted to what `remote_lines` may carry. */
export function parseRead(text: string, after: number, fromEnd = false): Page | undefined {
  const rows = text.split("\n");
  const header = (rows[0] ?? "").match(/^The (run|session) \S+ is (.+)$/u);
  if (header === null) {
    return undefined;
  }
  const words = header[2] as string;
  const taken = fromEnd ? takeRowsFromEnd(rows.slice(1), after) : takeRows(rows.slice(1), after);
  const ended = header[1] === "run" ? /^(finished|stopped|gone)/u.test(words) : words === "ended";
  const sessionState = header[1] === "session" ? sessionStateOf(words) : undefined;
  const tasks = taskRows(rows);
  const model = header[1] === "session" ? modelRow(rows) : undefined;
  const stamped = header[1] === "session" ? timesRow(rows) : undefined;
  return {
    ...taken,
    ...(stamped === undefined ? {} : { times: taken.numbers.map((number) => stamped.get(number) ?? 0) }),
    ...(model === undefined ? {} : { model }),
    cursor: Math.min(taken.cursor, 1_000_000),
    ended,
    ...(sessionState === undefined ? {} : { sessionState }),
    ...(tasks === undefined ? {} : { tasks }),
  };
}

/** The rows a host's page ends with: after one, an unnumbered row is no more of an event. */
const FOOTER_ROW = /^(?:Next: after=|Earlier: before=|Model: |Times: |Tasks: |Task: |Facts: |The (?:run|session) is over)/u;

/**
 * An event of a host's page: `[n] line`, then the unnumbered rows that follow it before the footer. An event that said several things (`says: ...` and
 * `uses Write: ...`, or a few tool results) is written `[n] block` and then one row for each more block, and they are lines of the same number (rule 45).
 * The program's own words cannot hold a line feed (the host writes them with U+2028), so a row of the program's cannot start one of these.
 */
function eventsOf(rows: readonly string[]): { number: number; lines: string[] }[] {
  const events: { number: number; lines: string[] }[] = [];
  let open: { number: number; lines: string[] } | undefined;
  for (const row of rows) {
    // `[^\n]`, not `.`: a dot does not match U+2028, which the program's own line breaks are written as
    const numbered = row.match(/^\[(\d+)\] ([^\n]*)$/u);
    if (numbered !== null) {
      open = { number: Number(numbered[1]), lines: [tidy(numbered[2] as string)] };
      events.push(open);
    } else if (FOOTER_ROW.test(row)) {
      open = undefined;
    } else if (open !== undefined && row !== "") {
      open.lines.push(tidy(row));
    }
  }
  return events;
}

/** How many of `group`'s lines still fit a page that already holds `held` lines of `total` code points. */
function fitting(group: readonly string[], held: number, total: number): number {
  let fits = 0;
  let size = 0;
  for (const line of group) {
    const points = [...line].length;
    if (held + fits >= LINES_MAX || total + size + points > LINES_POINTS) {
      break;
    }
    fits += 1;
    size += points;
  }
  return fits;
}

/** The numbered lines of a host's page that fit the wire, and where they end. An event whose lines do not all fit ends the page before it. */
function takeRows(rows: readonly string[], after: number): { lines: string[]; numbers: number[]; cursor: number; more: boolean } {
  const lines: string[] = [];
  const numbers: number[] = [];
  let cursor = after;
  let total = 0;
  for (const event of eventsOf(rows)) {
    const group = event.lines.filter((line) => line !== "");
    const fits = fitting(group, lines.length, total);
    // A page ends before an event it cannot carry whole: the cursor stays at the last event given, and more is waiting. The first event is cut to what fits.
    if (fits < group.length && lines.length > 0) {
      return { lines, numbers, cursor, more: true };
    }
    for (const line of group.slice(0, fits)) {
      lines.push(line);
      numbers.push(event.number);
      total += [...line].length;
    }
    cursor = Math.max(cursor, event.number);
  }
  const tail = rows.map((row) => row.match(/^Next: after=(\d+)( \(more to read now\))?$/u)).findLast((hit) => hit !== null);
  const next = tail === null || tail === undefined ? undefined : Number(tail[1]);
  // The host's cursor is where the lines it gave end.
  return { lines, numbers, cursor: Math.max(cursor, next ?? cursor), more: tail?.[2] !== undefined };
}

/**
 * A page read from the end or above a line (device-host rule 63): the newest lines that fit the wire, from the last line back, so a page too long for it gives up
 * its oldest, never its newest. `first` is where the page above ends before: the host's own `Earlier:` line, or the first line kept when the wire dropped older ones;
 * with neither, nothing is above. `cursor` is the host's `Next:` (the end of the file) when it gave one, else the last line given.
 */
function takeRowsFromEnd(rows: readonly string[], base: number): Page {
  const { numbered, next, more, above } = scanRows(rows);
  const described = numbered.filter((entry) => entry.line !== "");
  const kept = newest(described);
  const dropped = kept.length < described.length;
  const first = dropped ? (kept[0]?.number ?? above ?? 1) : Math.min(above ?? Number.MAX_SAFE_INTEGER, kept[0]?.number ?? Number.MAX_SAFE_INTEGER);
  const top = Math.min(Math.max(1, Number.isSafeInteger(first) ? first : base + 1), 1_000_001);
  const last = kept.at(-1)?.number ?? base;
  return {
    lines: kept.map((each) => each.line),
    numbers: kept.map((each) => each.number),
    cursor: Math.min(Math.max(next ?? last, last), 1_000_000),
    more: more && next !== undefined,
    ended: false,
    first: top,
    earlier: dropped || above !== undefined,
  };
}

interface Numbered {
  readonly line: string;
  readonly number: number;
}

/** A read's text rows: its numbered lines, the host's `Next:` cursor and whether more wait, and the line its `Earlier:` footer says the page above ends before. */
function scanRows(rows: readonly string[]): { numbered: Numbered[]; next: number | undefined; more: boolean; above: number | undefined } {
  const numbered: Numbered[] = eventsOf(rows).flatMap((event) => event.lines.map((line) => ({ line, number: event.number })));
  let next: number | undefined;
  let more = false;
  let above: number | undefined;
  for (const row of rows) {
    const tail = row.match(/^Next: after=(\d+)( \(more to read now\))?$/u);
    if (tail !== null) {
      next = Number(tail[1]);
      more = tail[2] !== undefined;
    }
    const earlier = row.match(/^Earlier: before=(\d+)$/u);
    if (earlier !== null) {
      above = Number(earlier[1]);
    }
  }
  return { numbered, next, more, above };
}

/** `lines` grouped by number, in order: the lines of one event together. */
function byEvent(lines: readonly Numbered[]): Numbered[][] {
  const events: Numbered[][] = [];
  for (const each of lines) {
    const last = events.at(-1);
    if (last !== undefined && last[0]?.number === each.number) {
      last.push(each);
    } else {
      events.push([each]);
    }
  }
  return events;
}

/** The last of `event`'s lines that fit a page alone, in their order: the newest event, when it is more than a page. */
function lastThatFit(event: readonly Numbered[]): Numbered[] {
  const kept: Numbered[] = [];
  let total = 0;
  for (const each of [...event].reverse()) {
    const points = [...each.line].length;
    if (kept.length >= LINES_MAX || total + points > LINES_POINTS) {
      break;
    }
    kept.unshift(each);
    total += points;
  }
  return kept;
}

/** The newest of `lines` that fit the wire's count and size, in their order. An event's lines (those of one number) come whole or not at all, but for the newest. */
function newest(lines: readonly Numbered[]): Numbered[] {
  const kept: Numbered[] = [];
  let total = 0;
  for (const event of byEvent(lines).reverse()) {
    const size = event.reduce((sum, each) => sum + [...each.line].length, 0);
    if (kept.length + event.length > LINES_MAX || total + size > LINES_POINTS) {
      return kept.length === 0 ? lastThatFit(event) : kept;
    }
    kept.unshift(...event);
    total += size;
  }
  return kept;
}

function sessionStateOf(words: string): RemoteState | undefined {
  return ["working", "waiting", "needs_computer", "ended", "asking"].includes(words) ? (words as RemoteState) : undefined;
}

/** A run whose host is away: still over if it ended, otherwise out of reach. */
function awayState(state: RemoteState): ListedState {
  return state === "ended" ? "ended" : "offline";
}

/** A line as the wire carries it: no control character but a tab, at most `LINE_POINTS` code points. U+2028, the host's line break in the program's words, stays. */
function tidy(line: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a host's line is cleaned of every control character but a tab, which the wire refuses
  const clean = line.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/gu, "");
  const points = [...clean];
  return (points.length > LINE_POINTS ? points.slice(0, LINE_POINTS).join("") : clean).toWellFormed();
}

/** The first line of some words, at most 80 code points: a session's title. */
export function firstLine(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a title is one line without control characters
  const line = (text.split(/\r?\n/u).find((each) => each.trim() !== "") ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").trim();
  if (line === "") {
    return "Coding session";
  }
  const points = [...line];
  return (points.length > TITLE_POINTS ? `${points.slice(0, TITLE_POINTS - 1).join("")}…` : line).toWellFormed();
}

/** A folder as a session carries it, or undefined when a control character or nothing is left: that one session is left out. */
export function cleanFolder(folder: string): string | undefined {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a host's folder holding a control character is not one the wire can carry
  if (folder === "" || /[\u0000-\u001f\u007f-\u009f]/u.test(folder) || ![...folder].every((point) => point === point.toWellFormed())) {
    return undefined;
  }
  return cutFolder(folder);
}

/** A folder in `~/` form cut to what a session carries: longer ones are `…/` and the last 254 code points. */
export function cutFolder(folder: string): string {
  const points = [...folder];
  return points.length <= FOLDER_POINTS ? folder : `…/${points.slice(-(FOLDER_POINTS - 2)).join("")}`;
}

/** A request's 16 bytes from the host's base64url text, or undefined when the text isn't a canonical encoding of 16 bytes. */
function requestBytes(request: string): Uint8Array | undefined {
  const bytes = decodeBase64url(request);
  return bytes?.length === 16 ? bytes : undefined;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The code of a failed call's error, for logs: a fixed word or "other". */
/** What a call that waited its whole turn without going out answers, and what one that went out and was not answered in time does (as a computer's own budget ends a call). */
const BUSY: HostAnswer = Object.freeze({ outcome: "refused", code: "busy" });
const OVER: HostAnswer = Object.freeze({ outcome: "failed", code: "budget" });

/** What a step of a control came to, from the host's answer alone: only a `done` answer says anything happened, and one that says it found nothing to end is said so. */
function stepCameTo(step: ControlStep, answer: HostAnswer | undefined): ControlOutcome {
  if (answer?.outcome !== "done") {
    return "unreached";
  }
  if (step === "stop") {
    return HOST_WORDS.notRunning.read.test(answer.text) ? "ended" : "stopped";
  }
  return HOST_WORDS.notWorking.read.test(answer.text) ? "idle" : "interrupted";
}

/** The two clocks of a call with no limit of its own: its turn in the computer's line, and the computer's time once the call has gone out. */
interface CallLimit {
  readonly signal: AbortSignal;
  /** The call went out: the line's clock stops and the computer's starts. */
  readonly sent: () => void;
  /** Which clock ended the call, if one did. */
  readonly gaveUp: () => "busy" | "budget" | undefined;
  /** The call is over: no clock runs on. */
  readonly done: () => void;
}

function limited(own?: AbortSignal): CallLimit {
  if (own !== undefined) {
    return { signal: own, sent: () => {}, gaveUp: () => undefined, done: () => {} };
  }
  const controller = new AbortController();
  let gave: "busy" | "budget" | undefined;
  const give = (why: "busy" | "budget"): void => {
    gave = why;
    controller.abort(new Error(why));
  };
  let line: ReturnType<typeof setTimeout> | null = setTimeout(() => give("busy"), REMOTE_LINE_WAIT_MS);
  let call: ReturnType<typeof setTimeout> | null = null;
  return {
    signal: controller.signal,
    sent: () => {
      clearTimeout(line);
      line = null;
      call ??= setTimeout(() => give("budget"), REMOTE_CALL_MS);
    },
    gaveUp: () => gave,
    done: () => {
      clearTimeout(line);
      clearTimeout(call);
    },
  };
}

function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null ? Reflect.get(Reflect.get(error, "error") ?? {}, "code") : undefined;
  return typeof code === "string" && /^[a-z_]{1,32}$/u.test(code) ? code : "other";
}
