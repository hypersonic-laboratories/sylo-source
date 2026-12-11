// A scripted stand-in for the Mac's code host (device-host spec, rules 42 to 66), for tests and the end-to-end rig. It runs no program: a run is a
// script of lines, a question before a tool, and an end, advanced by `tick`. It answers the `code_*` calls in the host's own words (the formats the
// real host prints, which the edge reads) and tells `host_code` as the real one does. Pure: no vitest, no workerd, no sockets; the caller moves frames.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { HostCallFrame, HostCodeFrame, HostFrame, HostResultFrame } from "@sylo/protocol/client/frames";

/** One thing a scripted run does when it is ticked. */
export type Step =
  | { readonly say: string }
  /** The run asks before a tool and waits (state `asking`) until the person answers. */
  | { readonly ask: { readonly tool: string; readonly input: string } }
  /** The turn ends and the run waits for words (state `waiting`). */
  | { readonly wait: true }
  | { readonly end: number };

/** The `Times:` row of a page of lines `from` to `to` (device-host rule 63): each line's time, none for a line that has none, no row when no line has one. */
function timesRow(times: readonly number[] | undefined, from: number, to: number): string {
  const pairs: string[] = [];
  for (let number = from; number <= to; number++) {
    const at = times?.[number - 1] ?? 0;
    if (at > 0) {
      pairs.push(`${number}=${at}`);
    }
  }
  return pairs.length === 0 ? "" : `Times: ${pairs.join(" ")}\n`;
}

export interface FakeSession {
  readonly session: string;
  readonly folder: string;
  readonly first: string;
  readonly state: "working" | "waiting" | "needs_computer" | "ended";
  readonly minutes: number;
  readonly lines?: readonly string[];
  /** How many raw transcript lines follow `lines` that the host describes in no words (the program's own bookkeeping): a read counts them, as a real transcript's newest lines often are. */
  readonly bookkeeping?: number;
  /** When each of `lines` was said (ms since 1970, by line number minus one; 0 or short: no time), which a page names in its `Times:` row (device-host rule 63, change `host-line-times`). */
  readonly times?: readonly number[];
  /** The session's background tasks, as the host names them after its page (device-host rule 63, from 1.53). */
  readonly tasks?: readonly FakeTask[];
  /** The model of the session's last answer, which the host's page names in a `Model:` row before the tasks (device-host rule 63). */
  readonly model?: string;
  /** `false`: the session's folder is not one Coding sessions is turned on for, so the host lists it as `not readable` and answers a read or a send to it `not_found` (device-host spec, rules 62 and 63). */
  readonly readable?: false;
  /** The macOS-guarded place the session's folder is in (`~/Documents/...`) without Full Disk Access for the app: with Remote on the host lists it `needs folder access <place>` and refuses a read or a send `folder_access` with the place as its detail (device-host spec, rules 62 and 63). */
  readonly access?: "desktop" | "documents" | "downloads" | "icloud";
  /** The session does not ask before it acts (a mode that skips questions, or one driven by peers alone whose added folders no snapshot tells): `code_session_send` is refused `not_allowed` with the detail `unguarded`, and `code_session_type`, the person's own typed words, is not held to it, nor is a `code_session_send` that names `asked` (device-host spec, rule 64; change `host-send-asked`). */
  readonly unguarded?: true;
  /** Another program on the computer is writing this session now (device-host change `host-readiness`): listed `elsewhere`, with the program's word when the host knows it, and `""` when it cannot name it. */
  readonly elsewhere?: "" | "terminal" | "claude_app" | "ide" | "rs";
  /** Words to the session go through the program that owns it (device-host rule 124): the line says `, deliver`, and a send is forwarded, ended or not. */
  readonly deliver?: true;
  /** The program that owns the session takes a release (device-host change `host-session-move`): the line says `, release`. */
  readonly release?: true;
  /** A run of the host writes this session (device-host change `host-list-all`): the line says `, host run <id>`. */
  readonly hostRun?: string;
  /** What the owner does with words sent to a `deliver` session (the host's fixed sentences, rule 124): `taken` unless set. */
  readonly deliverAs?: "taken" | "queued" | "held" | "refused";
}

/** A background task of a planted session or run, with its own lines. */
export interface FakeTask {
  readonly id: string;
  readonly kind: "agent" | "shell";
  readonly state: "running" | "finished" | "failed" | "stopped";
  readonly text: string;
  readonly lines?: readonly string[];
  /** What the task cost, as a `Facts:` row says it (device-host rules 45 and 63). */
  readonly facts?: { readonly model?: string; readonly startedMs?: number; readonly endedMs?: number; readonly tokens: number; readonly uses: number };
}

/** A host's `Tasks:` and `Task:` rows, each with its `Facts:` row when it has facts. */
function taskRows(tasks: readonly FakeTask[]): string {
  const facts = (task: FakeTask): string =>
    task.facts === undefined
      ? ""
      : `Facts: ${task.id} ${task.facts.model ?? "-"} ${task.facts.startedMs ?? "-"} ${task.facts.endedMs ?? "-"} ${task.facts.tokens} ${task.facts.uses}\n`;
  return `Tasks: ${tasks.length}\n${tasks.map((task) => `Task: ${task.id} ${task.kind} ${task.state}${task.text === "" ? "" : ` ${task.text}`}\n${facts(task)}`).join("")}`;
}

/** One task's own page: its newest lines, or those after a line (device-host rules 45 and 63). */
function taskPage(header: string, task: FakeTask, args: Record<string, unknown>): string {
  const lines = task.lines ?? [];
  const after = args.after === undefined ? undefined : Number(args.after);
  const end = args.before === undefined ? lines.length : Math.min(lines.length, Number(args.before) - 1);
  const first = after === undefined ? Math.max(1, end - PAGE + 1) : after + 1;
  let text = `${header}\n`;
  for (let number = first; number <= end; number++) {
    text += `[${number}] ${lines[number - 1]}\n`;
  }
  if (args.before === undefined) {
    text += `Next: after=${lines.length}\n`;
  }
  return after === undefined && first > 1 ? `${text}Earlier: before=${first}\n` : text;
}

/** One line of a planted transcript, as the host's index holds it: who said it, when (UTC), and the words, which a search finds and quotes whole. */
export interface FakeEntry {
  readonly line: number;
  readonly role: "you" | "claude" | "tool" | "result";
  /** `YYYY-MM-DD HH:MM` */
  readonly at: string;
  readonly text: string;
}

/** A transcript the host's search reaches: any age, in a folder the person chose (the listing of the week need not hold it). */
export interface FakeTranscript {
  readonly session: string;
  readonly folder: string;
  readonly entries: readonly FakeEntry[];
}

/** The `says:` and `you said:` lines of a session as search entries, at the time it was last active. */
function entriesOf(session: FakeSession): readonly FakeEntry[] {
  const at = new Date(Date.now() - session.minutes * 60_000).toISOString().slice(0, 16).replace("T", " ");
  return (session.lines ?? []).map((line, index) => {
    const user = line.startsWith("you said: ");
    return { line: index + 1, role: user ? ("you" as const) : ("claude" as const), at, text: line.replace(/^(you said|says): /u, "") };
  });
}

export interface FakeHostOptions {
  readonly hostId: string;
  readonly secret: string;
  readonly label?: string;
  /** What a run does, in order, after the prompt line. */
  readonly script?: readonly Step[];
  readonly sessions?: readonly FakeSession[];
  /** The most rows `code_sessions` answers: live sessions first, then the rest, as the computer's list does (at most 50), so an ended session can fall off it. */
  readonly listLimit?: number;
  /** A refusal every `code_run` gets before anything else, as a host's folder rules give one (`outside_folders`, `not_allowed`). */
  readonly refuseRun?: { readonly code: string; readonly detail?: string };
  /** What `code_search` searches and `code_session_read` with `at` reads around. */
  readonly transcripts?: readonly FakeTranscript[];
  /**
   * Keep the answer of a call's id and give it again without running the call, as the Mac's `Connection` does for ten minutes (memory only: `restart()` forgets them). Off by
   * default, so a test that does not name it is not changed.
   */
  readonly remembers?: boolean;
  /** Ops it lists; every `code_*` op by default, the copy of a session (`code_session_fork`) too, as a current host does. */
  readonly ops?: readonly string[];
  /**
   * What `code_folders` answers, line by line after `Folders:` (`- session, last active 3 minutes ago, in ~/a`, `- project, in ~/b`), as the real host words them;
   * `Folders: none` when there are none.
   */
  readonly folders?: readonly string[];
  /** Whether Remote is switched on on this computer (default true). Off, `code_folders` answers exactly `Folders: off` and every session is listed `not readable` and refused `not_found`. */
  readonly remote?: boolean;
  /** What `code_ask` answers: it takes the run (default), or refuses it (`unsupported`, as a host does a Codex run in `acceptEdits`). */
  readonly ask?: "done" | "refused";
  /**
   * Whether the start's answer says the run's shell is boxed (the line `Shell: boxed.`, as a current host says it for a run that asks): true by default. False is a host
   * from before the box, or a program too old to box: every shell command of its runs is read as outside.
   */
  readonly shell?: boolean;
  /** A `code_send` that names a mode or a model is refused as a host whose program takes no control request refuses it (`unsupported`, `control`). */
  readonly controlless?: boolean;
  /** What `code_models` says after its first line, when the host lists the op (it is not in `CODE_OPS`: the op is listed by `ops`); a small list of three by default. */
  readonly models?: string;
  /** Word the run's lines as the real host does (`says: `, `you said: `, `uses Tool: input`, `finished (...)`), which the app reads; plain text by default. */
  readonly hostWords?: boolean;
  /** The background tasks every run of the host names (device-host rule 45, from 1.53). */
  readonly runTasks?: readonly FakeTask[];
  /** A host from before device-host 1.39: it reads a session only after a line, and refuses `last` and `before` as `invalid_args` (rule 63). */
  readonly readsFromStart?: boolean;
  /** A host from before device-host change `code-sessions-typed-words`: it refuses a `code_sessions` that names `words` as `invalid_args`. */
  readonly noTypedWords?: boolean;
  /** A host from before device-host change `host-send-asked`: it refuses a `code_session_send` that names `asked` as `invalid_args`, having written nothing. */
  readonly noAsked?: boolean;
  /** A host from before device-host change `start-words-key`: it refuses a `code_run` that names `words-key` as `invalid_args`, having started nothing. */
  readonly noWordsKey?: boolean;
  /** A host from before device-host change `host-words-by-person`: it refuses a `code_session_type` that names `person` as `invalid_args`, having written nothing. */
  readonly noPerson?: boolean;
  /** A run that ended before its program named a session has none to carry on: `code_send` to it is refused `ended`, as a host before 1.49 refuses every ended run's (rule 57). */
  readonly noSession?: boolean;
  /**
   * A host that speaks session-first (device-host change `host-sessions-are-claudes`): `code_run` with `session` starts a session under the id it is given, once for its key (a known id is refused `invalid_args`, detail `session`), and
   * `code_session_type` reaches any session by its id, listed or not, answering as the program that owns it does: `taken`, or `held` when `peerHeld` is set. It lists no run.
   */
  readonly first?: {
    readonly peerHeld?: boolean;
    /** A host before change `host-runs-by-session` (the installed one): a session its own runs write, these and every one `code_run` started under a given id, is refused `not_found` by id, in `code_session_type` and `code_session_read`. */
    readonly ownRunsExcluded?: readonly string[] | true;
  };
  /** `code_attach` is refused with this when it gets this part (of this attachment, else of any) of an attachment, as a host refuses a part it cannot take. */
  readonly refuseAttach?: { readonly part: number; readonly attach?: string; readonly code: string; readonly detail?: string };
  /**
   * The host lists the data kind `attach_put` (change `host-attach-put`): `put` holds a file a channel carries, as the host does. `refuse` is the code the open is refused with (`busy`: it
   * holds all it may); `silent` answers nothing, so the edge waits out its time. A host that lists it answers a send that names a file it no longer holds `not_found`, detail `attach`.
   */
  readonly attachPut?: { readonly refuse?: string; readonly silent?: true };
  /** Holds a call before the host answers it (a slow or stuck op): the call is not run, nor noted in `calls`, until the promise settles. */
  readonly hold?: (call: HostCallFrame) => Promise<void> | undefined;
}

/** An attachment the host holds for a run until the `code_send` that names it: the parts put together (device-host change `host-attachments`). */
export interface FakeAttached {
  readonly run: string;
  readonly attach: string;
  readonly kind: string;
  readonly name: string;
  readonly total: number;
  readonly parts: number;
  readonly bytes: Uint8Array;
}

/** The most lines a page of a read gives (the host's own limit, rule 45). */
const PAGE = 60;

/** The op that lists the models the program offers (device host 1.35): a host serves it only when its `ops` name it. */
export const CODE_MODELS_OP = "code_models";

/** What a host's `code_models` says, one model to a line: the value, the name and the description, apart by tabs. */
export const MODELS_TEXT =
  "Models: 3\n- default\tDefault (recommended)\tUse the default model\n- opus[1m]\tOpus (1M context)\tFor long work\n- sonnet\tSonnet\t\n";

/** The op that follows a session (device host, rule 63): a host serves it only when its `ops` name it, so a scripted host follows or not as a test says. */
export const CODE_FOLLOW_OP = "code_session_follow";

/** The op that holds a picture or file for a session or a start (device host, change `host-session-attach`): listed only when a test's `ops` name it. */
export const CODE_SESSION_ATTACH_OP = "code_session_attach";

/** The op that carries a session of the person's on as a copy, a running one too (device-host change `host-fork-session`): served only when `ops` name it. */
export const CODE_FORK_OP = "code_session_fork";

/** The op that carries an ended session of the person's on as itself (device-host change `host-continue-here`): served only when a test's `ops` name it. */
export const CODE_RESUME_OP = "code_session_resume";

/** The op that makes a run ask before every change (device-host change `host-run-asks`): a current host lists it, so a scripted host does by default; a test's `ops` leave it out for an old one. */
export const CODE_ASK_OP = "code_ask";

/** The op that serves one part of one picture of a session's transcript (device-host change `host-transcript-pictures`): a current host lists it, so a scripted host does by default. */
export const CODE_PICTURE_OP = "code_session_picture";

/** The key a scripted host holds a transcript picture under: the session, the transcript's raw line number and the picture's place in the line. */
export const pictureKey = (session: string, line: number, n: number): string => `${session}:${line}:${n}`;

/** The op that says a host takes 8 attachments with a send (device-host change `host-attach-eight`): a current host lists it, so a scripted host does by default; a test's `ops` leave it out for an old one. */
export const CODE_ATTACH_EIGHT_OP = "code_attach_eight";

/** The op that says `code_session_attach` runs beside the host's line, its parts held by index and in any order (device-host change `host-attach-window`): a current host lists it, so a scripted host does by default. */
export const CODE_ATTACH_WINDOW_OP = "code_attach_window";

/** The op that says a host writes the words of a `key` once (device-host change `host-send-once`): a current host lists it, so a scripted host does by default; a test's `ops` leave it out for an old one. */
export const CODE_ONCE_OP = "code_session_once";

/** The op that keeps the person's own name for a session on the computer (device-host change `host-shared-sessions`): listed only where a test's `ops` name it, as a host that has it. */
export const CODE_NAME_OP = "code_session_name";

/** The op that writes the person's name for a session into its own transcript (device-host change `host-session-title`): listed only where a test's `ops` name it. */
export const CODE_TITLE_OP = "code_session_title";

/** The op that ends the program of one of the person's sessions for a move (device-host change `host-session-move`): listed only where a test's `ops` name it. */
export const CODE_RELEASE_OP = "code_session_release";

export const CODE_OPS = [
  "code_status",
  "code_run",
  "code_send",
  "code_interrupt",
  "code_answer",
  "code_events",
  "code_stop",
  "code_sessions",
  "code_session_read",
  "code_session_send",
  "code_session_type",
  "code_command_result",
  "code_search",
  "code_folders",
  "code_file_read",
  "code_folder_list",
  "code_file_find",
  "code_setup",
  "code_attach",
] as const;

/** The bytes in each part the real host hands out (device-host spec, rule 97). */
const FILE_PART = 14_250;

/** Where the person's computer stands in Claude Code (device-host spec, rule 107), in the words `code_setup` puts on its first line. */
export type SetupState = "not_found" | "signed_out" | "not_set_up" | "unclear" | "no_server" | "stale" | "not_connecting" | "failed" | "temporary" | "ready";

const SETUP_FIX = {
  not_found: "get_claude",
  signed_out: "sign_in",
  not_set_up: "set_up",
  unclear: "sign_in",
  no_server: "set_up",
  stale: "set_up",
  not_connecting: "set_up",
  failed: "set_up",
  temporary: "set_up",
  ready: undefined,
} as const satisfies Record<SetupState, string | undefined>;

type RunState = "working" | "waiting" | "asking" | "ended";

interface FakeRun {
  readonly id: string;
  readonly folder: string;
  /** The start's idempotency key and the arguments it was made with, so the same key again is this run (device-host spec, rule 73). */
  readonly key: string | undefined;
  readonly made: string;
  readonly script: Step[];
  /** Numbered lines the run has printed: `lines[0]` is line 1. */
  readonly lines: string[];
  state: RunState;
  exit: number | undefined;
  open: { readonly request: string; readonly tool: string; readonly input: string } | undefined;
  /** The host's own gap-free numbering of its reports for this run, from client protocol 1.91. */
  seq: number;
}

/** A scripted line as the real host words it: what is already a tool line stays, any other is the program saying it. */
const hostSay = (say: string): string => (/^(uses |tool returned:|tool failed:)/.test(say) ? say : `says: ${say}`);

/** How the host words a run's state in `code_events`. */
function stateWords(run: FakeRun): string {
  if (run.state !== "ended") {
    return "running";
  }
  if (run.exit === undefined) {
    return "stopped";
  }
  return run.exit === 0 ? "finished" : `finished with exit code ${run.exit}`;
}

/** The text of a host's result as a `done` frame of a call that changes something (the grant is the person's setting). */
const done = (call: HostCallFrame, text: string): HostResultFrame => ({ type: "host_result", callId: call.callId, outcome: "done", text, grant: "policy" });
const seen = (call: HostCallFrame, text: string): HostResultFrame => ({ type: "host_result", callId: call.callId, outcome: "done", text });
const refused = (call: HostCallFrame, code: string, detail?: string): HostResultFrame => ({
  type: "host_result",
  callId: call.callId,
  outcome: "refused",
  code,
  ...(detail === undefined ? {} : { detail }),
});

/** A refusal made after the host's commit point: the real host reports it `failed`, with the same code and detail. */
const failedAs = (call: HostCallFrame, code: string, detail?: string): HostResultFrame => ({
  type: "host_result",
  callId: call.callId,
  outcome: "failed",
  code,
  ...(detail === undefined ? {} : { detail }),
});

export class FakeCodeHost {
  readonly options: FakeHostOptions;
  readonly runs = new Map<string, FakeRun>();
  /** Every call it took, by op, arguments and origin: what a test asserts a retried start did not repeat. */
  readonly calls: { readonly op: string; readonly args: HostCallFrame["args"]; readonly origin: HostCallFrame["origin"]; readonly work: string }[] = [];
  /** Words the person sent (a run's or a session's), in order. */
  readonly said: { readonly to: string; readonly text: string }[] = [];
  /** The `code_run` (with `session`) and `code_peer_allow` calls that were written (once for a key), for a test that reads what the computer was given. */
  readonly startedSessions: { readonly session: string; readonly key: string; readonly folder: string; readonly text: string }[] = [];
  readonly allowed: { readonly confirmed: unknown }[] = [];
  /** The names `code_session_name` kept, by session: the listing gives each in place of the session's first words, as the real host's index title comes first. */
  readonly names = new Map<string, string>();
  /** The sessions `code_session_release` ended the program of: listed ended from then on, and the only running ones `code_session_resume` takes. */
  readonly released = new Set<string>();
  /** The attachments it holds for the next `code_send` of a run, put together, by run and attachment id. */
  readonly held = new Map<string, FakeAttached>();
  /** The attachments each `code_send` took, in the order it named them (the words and the run beside them). */
  readonly sentWith: { readonly run: string; readonly text: string; readonly attached: readonly FakeAttached[] }[] = [];
  /** What the words of a session, or the prompt of a start, took with them (change `host-session-attach`): the session or the key, as `run` of `sentWith` is the run. */
  readonly sessionSentWith: { readonly session?: string; readonly key?: string; readonly text: string; readonly attached: readonly FakeAttached[] }[] = [];
  /** The part of an attachment being put together: what came and the next part it expects. */
  readonly #assembling = new Map<string, { readonly chunks: (Uint8Array | undefined)[]; held: number }>();
  /** The most `code_session_attach` calls the host had out at once, and how many it has out now. */
  attachPeak = 0;
  /** The attachment ids a `code_session_attach` with `drop` freed, in order. */
  readonly dropped: string[] = [];
  #attachOut = 0;
  /** Answers the person gave to questions, in order. */
  readonly answers: { readonly run: string; readonly request: string; readonly answer: string }[] = [];
  /** The runs `code_ask` took, in order. */
  readonly asked: string[] = [];
  /** What the edge gave back for a command a run's helper made (`code_command_result`), in order. */
  readonly commandResults: { readonly run: string; readonly call: string; readonly text: string }[] = [];
  /** The files it reads for `code_file_read`, by the path a call names: no folder is checked, that is the real host's work (device-host spec, rule 116). */
  readonly files = new Map<string, Uint8Array>();
  /** The paths it names for `code_file_find`, by the bare name a call asks: no folder is walked and nothing is judged, that is the real host's work (device-host spec, rule 125). */
  readonly found = new Map<string, readonly string[]>();
  /** The folders it lists for `code_folder_list`, by the path a call names: no folder is checked, that is the real host's work (device-host spec, rule 123). Each entry is a host line, `{"n","k","s"?,"m"?}`. */
  readonly folders = new Map<
    string,
    readonly { readonly n: string; readonly k: "folder" | "file" | "link" | "guarded"; readonly s?: number; readonly m?: number }[]
  >();
  /** The file each work holds for `code_file_read`, by the work's id. */
  readonly #held = new Map<string, string>();
  /** The pictures of transcript lines it serves for `code_session_picture`, by `pictureKey`, with the extension the host names them by: no folder or hidden place is checked, that is the real host's work. */
  readonly pictures = new Map<string, { readonly bytes: Uint8Array; readonly ext: "png" | "jpg" | "gif" | "webp" }>();
  /** The picture each work holds for `code_session_picture`, by the work's id. */
  readonly #heldPicture = new Map<string, string>();
  /** How the computer stands for `code_setup`: a setup makes a `not_set_up` or `stale` one `ready`, and a taking out makes it `not_set_up`. */
  setup: SetupState = "not_set_up";
  /** A taking out that leaves something, with the `Detail:` it says, until a test clears it. */
  setupStuck: "program_unreachable" | "not_clean" | undefined;
  /** The lines a scripted session grew by after the host started (`grow`), by session; a read gives them after the session's own. */
  readonly #grown = new Map<string, string[]>();
  /** The sessions it was asked to follow (`code_session_follow`), as the real host's follow table holds them (without its lease). */
  readonly #following = new Set<string>();
  /** The answers kept by call id when `remembers` is set (the Mac's per-call result cache). */
  readonly #kept = new Map<string, { readonly result: HostResultFrame; readonly reports: HostFrame[] }>();
  #runs = 0;
  #requests = 0;
  #commands = 0;
  #numbered: boolean = false;

  constructor(options: FakeHostOptions) {
    this.options = options;
  }

  /** The guarded place a session is in, while Remote is on: with it off the host reads nothing, so none is named. */
  /** What a search reaches: the planted transcripts and every session the host lists (a real host's index holds both, an archived one too: archive is only the person's mark). */
  #searchable(): readonly FakeTranscript[] {
    const planted = this.options.transcripts ?? [];
    const own = (this.options.sessions ?? [])
      .filter((each) => !planted.some((transcript) => transcript.session === each.session))
      .map((each) => ({ session: each.session, folder: each.folder, entries: entriesOf(each) }));
    return [...planted, ...own];
  }

  #guarded(found: FakeSession): NonNullable<FakeSession["access"]> | undefined {
    return this.options.remote === false ? undefined : found.access;
  }

  /** What `code_sessions` puts after a session's age when it cannot be read: `, needs folder access <place>` in a guarded place, `, not readable` for any other, nothing when it can. */
  #unreadMark(found: FakeSession): string {
    const place = this.#guarded(found);
    if (place !== undefined) {
      return `, needs folder access ${place}`;
    }
    return found.readable === false || this.options.remote === false ? ", not readable" : "";
  }

  /** What `code_sessions { words }` puts after a session's age when the session is known to take only the words the person types: a live, readable one that does not ask before it acts. */
  #typedWordsMark(found: FakeSession, words: boolean): string {
    return words && found.unguarded === true && found.state !== "ended" && this.#unreadMark(found) === "" ? ", typed words only" : "";
  }

  /** What a `code_sessions` line carries when another program on the computer is writing the session now (device-host change `host-readiness`). */
  #elsewhereMark(found: FakeSession): string {
    return found.elsewhere === undefined ? "" : `, elsewhere${found.elsewhere === "" ? "" : ` ${found.elsewhere}`}`;
  }

  /** What a `code_sessions` line carries when words to the session go through the program that owns it (device-host rule 124). */
  #deliverMark(found: FakeSession): string {
    return (
      (found.deliver === true ? ", deliver" : "") +
      (found.release === true ? ", release" : "") +
      (found.hostRun === undefined ? "" : `, host run ${found.hostRun}`)
    );
  }

  /** Every channel opened `attach_put` on this host and the bytes it carried, in order. */
  readonly puts: { readonly open: Record<string, unknown>; readonly parts: readonly number[] }[] = [];

  /** The host's side of one `attach_put` channel: the open's checks, then the bytes held under the session's scope; `done`, a refusal's code, or `silent` when it answers nothing. */
  put(
    open: { readonly session: string; readonly folder: string; readonly attach: string; readonly what: string; readonly name: string; readonly total: number },
    parts: readonly Uint8Array[],
  ): string {
    this.puts.push({ open, parts: parts.map((each) => each.length) });
    const stop = this.options.attachPut;
    if (stop?.silent === true) {
      return "silent";
    }
    if (stop?.refuse !== undefined) {
      return stop.refuse;
    }
    const bytes = new Uint8Array(open.total);
    let at = 0;
    for (const each of parts) {
      bytes.set(each, at);
      at += each.length;
    }
    if (at !== open.total) {
      return "invalid_args";
    }
    this.held.set(`session:${open.session}\u0000${open.attach}`, {
      run: `session:${open.session}`,
      attach: open.attach,
      kind: open.what,
      name: open.name,
      total: open.total,
      parts: parts.length,
      bytes,
    });
    return "done";
  }

  /** One part of a picture or file, put together under `scope` (a run, `session:<id>` or `key:<k>`) as the host does. */
  #holdPart(call: HostCallFrame, scope: string): HostResultFrame {
    const arg = (name: string): string | number | undefined => {
      const value = call.args[name];
      return typeof value === "string" || typeof value === "number" ? value : undefined;
    };
    const attach = String(arg("attach"));
    const part = Number(arg("part"));
    const parts = Number(arg("parts"));
    const total = Number(arg("total"));
    const stop = this.options.refuseAttach;
    if (stop !== undefined && stop.part === part && (stop.attach === undefined || stop.attach === attach)) {
      return refused(call, stop.code, stop.detail);
    }
    const key = `${scope}\u0000${attach}`;
    const chunk = decodeBase64url(String(arg("data"))) ?? new Uint8Array(0);
    const last = part === parts;
    // The parts are held by their index, in any order, as a host that lists `code_attach_window` does; a part whose size does not fit its place is refused.
    const building = this.#assembling.get(key) ?? { chunks: new Array<Uint8Array | undefined>(parts).fill(undefined), held: 0 };
    if (parts !== Math.ceil(total / FILE_PART) || chunk.length !== (last ? total - (parts - 1) * FILE_PART : FILE_PART)) {
      this.#assembling.delete(key);
      return refused(call, "invalid_args");
    }
    if (building.chunks[part - 1] === undefined) {
      building.held++;
    }
    building.chunks[part - 1] = chunk;
    this.#assembling.set(key, building);
    if (building.held === parts) {
      this.#assembling.delete(key);
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const each of building.chunks) {
        bytes.set(each ?? new Uint8Array(0), at);
        at += each?.length ?? 0;
      }
      this.held.set(key, { run: scope, attach, kind: String(arg("kind")), name: String(arg("name")), total, parts, bytes });
    }
    return done(call, `Part ${part} of ${parts} held.\n`);
  }

  /** The refusal of a read or a send to a session that cannot be read: `folder_access` and the place for a guarded one, `not_found` for any other. */
  #unreadRefusal(call: HostCallFrame, found: FakeSession | undefined): HostResultFrame {
    const place = found === undefined ? undefined : this.#guarded(found);
    return place === undefined ? refused(call, "not_found") : refused(call, "folder_access", place);
  }

  #w(plain: string, host: string): string {
    return this.options.hostWords === true ? host : plain;
  }

  /** Number every report (client protocol 1.91). Off by default: main's `host_code` has no `seq`. */
  numbered(on = true): this {
    this.#numbered = on;
    return this;
  }

  /** The frames a host sends to say hello and link, or to reconnect. */
  hello(minor = 85): HostFrame[] {
    return [
      { type: "hello", minor, afterSeq: 0, client: "sylo-mac/0.1.0" },
      {
        type: "host_hello",
        hostId: this.options.hostId,
        secret: this.options.secret,
        platform: "macos",
        label: this.options.label ?? "Test Mac",
        app: "sylo-mac/0.1.0",
        ops: [...(this.options.ops ?? [...CODE_OPS, CODE_FORK_OP, CODE_ASK_OP, CODE_PICTURE_OP, CODE_ATTACH_EIGHT_OP, CODE_ONCE_OP])],
        state: "ready",
      },
    ];
  }

  /** What a host tells after its next `host_hello` (rule 61): the state of each run, and every request still open. */
  async reconnect(): Promise<HostFrame[]> {
    const told: HostFrame[] = [];
    for (const run of this.runs.values()) {
      told.push(
        this.#report(run, { event: "state", state: run.state, cursor: run.lines.length, ...(run.exit === undefined ? {} : { exit: run.exit }) }, false),
      );
      if (run.open !== undefined) {
        told.push(await this.#requestFrame(run, run.open, false));
      }
    }
    return told;
  }

  /** The line a current host adds to the answer of a start whose shell is boxed, with its line break; none for a host that says nothing of it (`FakeHostOptions.shell`). */
  #shellLine(): string {
    return this.options.shell === false ? "" : "Shell: boxed.\n";
  }

  /** How many times the person's words reached a session's inbox: what a test asserts a Retry did not repeat. */
  writesTo(session: string): number {
    return this.said.filter((each) => each.to === session).length;
  }

  /** The computer restarts: what it kept only in memory goes (the answers kept by call id), and what it wrote stays written. */
  restart(): void {
    this.#kept.clear();
  }

  /** Answers one call, from the answers kept by call id when it remembers (the call is then not run again). */
  async receive(call: HostCallFrame): Promise<{ readonly result: HostResultFrame; readonly reports: HostFrame[] }> {
    const attaching = call.op === CODE_SESSION_ATTACH_OP;
    if (attaching) {
      this.attachPeak = Math.max(this.attachPeak, ++this.#attachOut);
    }
    try {
      await this.options.hold?.(call);
      return await this.#received(call);
    } finally {
      if (attaching) {
        this.#attachOut--;
      }
    }
  }

  async #received(call: HostCallFrame): Promise<{ readonly result: HostResultFrame; readonly reports: HostFrame[] }> {
    if (this.options.remembers !== true) {
      return this.#answer(call);
    }
    const same = this.#kept.get(call.callId);
    if (same !== undefined) {
      return same;
    }
    const answer = await this.#answer(call);
    this.#kept.set(call.callId, answer);
    return answer;
  }

  /** The ops a session-first host serves in its own way, or undefined for every other call. */
  #firstAnswer(call: HostCallFrame, _reports: HostFrame[]): HostResultFrame | undefined {
    const text = (name: string): string => (typeof call.args[name] === "string" ? call.args[name] : "") as string;
    switch (call.op) {
      case "code_run": {
        if (typeof call.args.session !== "string") {
          return undefined;
        }
        if (this.options.noWordsKey === true && call.args["words-key"] !== undefined) {
          return refused(call, "invalid_args");
        }
        const known = this.startedSessions.find((each) => each.session === text("session"));
        if (known !== undefined) {
          return known.key === text("key")
            ? done(call, `Started run r${"0".repeat(15)}1. Its events come with code_events.\n`)
            : refused(call, "invalid_args", "session");
        }
        this.startedSessions.push({ session: text("session"), key: text("key"), folder: text("folder"), text: text("text") });
        // A host whose runs are refused by id keeps a real run the edge can name, as the installed host does
        if (this.options.first?.ownRunsExcluded !== undefined) {
          return undefined;
        }
        return done(call, `Started run r${"0".repeat(15)}1. Its events come with code_events.\n`);
      }
      case "code_session_type":
      case "code_session_read":
        return this.#byId(call, text);
      case "code_peer_allow":
        if (call.args.confirmed !== "passkey") {
          return refused(call, "invalid_args");
        }
        this.allowed.push({ confirmed: call.args.confirmed });
        return done(call, "Sylo may now send messages to this computer's Claude Code.\n");
      default:
        return undefined;
    }
  }

  /** `code_session_type` and `code_session_read` of a session by its id: refused as the installed host refuses a session its own run writes, where the test says so. */
  #byId(call: HostCallFrame, text: (name: string) => string): HostResultFrame | undefined {
    const excluded = this.options.first?.ownRunsExcluded;
    const session = text("session");
    if (excluded !== undefined && (this.startedSessions.some((each) => each.session === session) || (Array.isArray(excluded) && excluded.includes(session)))) {
      return refused(call, call.origin === "turn" ? "not_found" : "not_allowed");
    }
    return call.op === "code_session_read" ? undefined : this.#typed(call, text);
  }

  #typed(call: HostCallFrame, text: (name: string) => string): HostResultFrame {
    if (call.origin !== "turn") {
      return refused(call, "not_allowed");
    }
    this.said.push({ to: text("session"), text: text("text") });
    return done(
      call,
      this.options.first?.peerHeld === true
        ? "The program that runs that session is holding your message until you approve it there.\n"
        : `Gave the words to the session ${text("session")}.\n`,
    );
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a table of the ops the scripted host serves, one case each
  async #answer(call: HostCallFrame): Promise<{ readonly result: HostResultFrame; readonly reports: HostFrame[] }> {
    this.calls.push({ op: call.op, args: call.args, origin: call.origin, work: call.work });
    const arg = (name: string): string | number | undefined => {
      const value = call.args[name];
      return typeof value === "string" || typeof value === "number" ? value : undefined;
    };
    const reports: HostFrame[] = [];
    // As the real host's step 4 (host-core `policy.rs` `origin_refused`): a person-only op, and `asked`, are refused to any origin but `turn`, whatever the server placed.
    if (
      (call.op === "code_session_type" || call.op === CODE_RELEASE_OP || (call.op === "code_session_send" && call.args.asked !== undefined)) &&
      call.origin !== "turn"
    ) {
      return { result: refused(call, "not_allowed"), reports };
    }
    // A `check` under a key (device-host change `host-send-once`) only looks: the scripted host has no record, and says the words went.
    if (call.args.check === true && (call.op === "code_send" || call.op === "code_session_send" || call.op === "code_session_type")) {
      return { result: done(call, "Sent.\n"), reports };
    }
    if (this.options.first !== undefined) {
      const first = this.#firstAnswer(call, reports);
      if (first !== undefined) {
        return { result: first, reports };
      }
    }
    switch (call.op) {
      case "code_status":
        return { result: seen(call, `Claude Code: found, version 2.0.0, signed in\nRuns: ${this.runs.size}\n`), reports };
      case CODE_MODELS_OP:
        return { result: seen(call, this.options.models ?? MODELS_TEXT), reports };
      case CODE_RELEASE_OP: {
        // As the real host: only a program of Sylo's own (here `elsewhere rs`) is ended, a busy one only with `force`.
        const found = (this.options.sessions ?? []).find((each) => each.session === arg("session"));
        if (found === undefined || found.folder !== arg("folder")) {
          return { result: refused(call, "not_found"), reports };
        }
        // As the real host: a release that already happened leaves its manifest, so the move's retry after a failed resume is answered done and goes on to the resume.
        if (this.released.has(found.session)) {
          return { result: done(call, "Already released.\n"), reports };
        }
        if (found.state === "ended") {
          return { result: refused(call, "not_allowed", "ended"), reports };
        }
        if (found.elsewhere !== "rs") {
          return { result: refused(call, "not_allowed", "not_ours"), reports };
        }
        if ((found.state === "working" || found.tasks?.some((task) => task.state === "running") === true) && call.args.force !== true) {
          return { result: refused(call, "not_allowed", "busy"), reports };
        }
        this.released.add(found.session);
        return { result: done(call, "Released.\n"), reports };
      }
      case CODE_RESUME_OP:
      case CODE_FORK_OP:
      case "code_run": {
        const fork = call.op === CODE_FORK_OP || call.op === CODE_RESUME_OP;
        if (this.options.refuseRun !== undefined) {
          return { result: refused(call, this.options.refuseRun.code, this.options.refuseRun.detail), reports };
        }
        const key = typeof call.args.key === "string" ? call.args.key : undefined;
        const made = JSON.stringify([arg("folder"), arg("text"), arg("mode"), arg("model") ?? null, (fork ? arg("session") : arg("resume")) ?? null]);
        const same = key === undefined ? undefined : [...this.runs.values()].find((each) => each.key === key);
        if (same !== undefined) {
          return same.made === made
            ? { result: done(call, `Started run ${same.id}. Its events come with code_events.\n${this.#shellLine()}`), reports }
            : { result: refused(call, "invalid_args", "key"), reports };
        }
        // As the real host: a session of the person's is carried on only as a copy (`code_session_fork`, ended or running), working in the very folder the
        // call names (device-host rule 43); `code_run`'s `resume` is for a run of the host's own alone, so a session of the person's is not found by it.
        const resume = fork ? arg("session") : arg("resume");
        if (resume !== undefined) {
          const carried = fork ? (this.options.sessions ?? []).find((each) => each.session === resume) : this.runs.get(String(resume));
          if (carried === undefined || carried.folder !== arg("folder")) {
            return { result: refused(call, "not_found"), reports };
          }
          // As the real host: a session whose program runs is never resumed in place.
          if (call.op === CODE_RESUME_OP && (carried as { state?: string }).state !== "ended" && !this.released.has(String(resume))) {
            return { result: refused(call, "not_allowed", "running_elsewhere"), reports };
          }
        }
        const named = arg("attached") === undefined ? [] : String(arg("attached")).split(",");
        if (named.length > 0) {
          const taken = named.map((each) => this.held.get(`key:${String(key)}\u0000${each}`));
          if (key === undefined || taken.some((each) => each === undefined)) {
            return { result: refused(call, "invalid_args", "attached"), reports };
          }
          this.sessionSentWith.push({ key, text: String(arg("text")), attached: taken as FakeAttached[] });
          for (const each of named) {
            this.held.delete(`key:${key}\u0000${each}`);
          }
        }
        const id = `r${(++this.#runs).toString(16).padStart(16, "0")}`;
        const run: FakeRun = {
          id,
          folder: String(arg("folder")),
          key,
          made,
          script: [...(this.options.script ?? [])],
          lines: this.options.hostWords === true ? [] : [`You: ${String(arg("text")).split("\n")[0]}`],
          state: "working",
          exit: undefined,
          open: undefined,
          seq: 0,
        };
        this.runs.set(id, run);
        return {
          result: done(
            call,
            `Started run ${id}. Its events come with code_events; code_send says more to it, and the run goes on if the Mac's window is closed.\n${this.#shellLine()}`,
          ),
          reports,
        };
      }
      case "code_events": {
        const run = this.runs.get(String(arg("run")));
        if (run === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        if (arg("task") !== undefined) {
          const task = (this.options.runTasks ?? []).find((each) => each.id === arg("task"));
          return task === undefined
            ? { result: refused(call, "not_found"), reports }
            : { result: seen(call, taskPage(`The run ${run.id} is ${stateWords(run)}`, task, call.args)), reports };
        }
        return {
          result: seen(call, this.#events(run, Number(arg("after") ?? 0)) + (this.options.runTasks === undefined ? "" : taskRows(this.options.runTasks))),
          reports,
        };
      }
      case "code_send": {
        const run = this.runs.get(String(arg("run")));
        if (run === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        if (run.state === "ended" && this.options.noSession === true) {
          return { result: refused(call, "not_allowed", "ended"), reports };
        }
        if (arg("folder") !== run.folder) {
          return { result: refused(call, "not_allowed", "moved"), reports };
        }
        if (this.options.controlless === true && (arg("mode") !== undefined || arg("model") !== undefined)) {
          return { result: refused(call, "unsupported", "control"), reports };
        }
        const named = arg("attached") === undefined ? [] : String(arg("attached")).split(",");
        const taken = named.map((id) => this.held.get(`${run.id}\u0000${id}`));
        if (taken.some((each) => each === undefined)) {
          return { result: refused(call, "invalid_args", "attached"), reports };
        }
        if (named.length > 0) {
          this.sentWith.push({ run: run.id, text: String(arg("text")), attached: taken as FakeAttached[] });
          for (const id of named) {
            this.held.delete(`${run.id}\u0000${id}`);
          }
        }
        this.said.push({ to: run.id, text: String(arg("text")) });
        if (this.options.hostWords !== true) {
          run.lines.push(`You: ${String(arg("text")).split("\n")[0]}`);
        }
        // The words of an ended run carry its session on, in the same run (rule 57): its exit is no more, and its lines go on from where they were.
        run.exit = undefined;
        run.state = "working";
        // A scripted run with nothing left to do answers the words once and waits again, so a turn that was ended can be picked up.
        if (this.options.hostWords === true && run.script.length === 0) {
          run.script.push({ say: "Picking that up now." }, { wait: true });
        }
        reports.push(this.#report(run, { event: "state", state: "working", cursor: run.lines.length }));
        return { result: done(call, "Sent.\n"), reports };
      }
      case "code_attach": {
        const run = this.runs.get(String(arg("run")));
        if (run === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        if (arg("folder") !== run.folder) {
          return { result: refused(call, "not_allowed", "moved"), reports };
        }
        return { result: this.#holdPart(call, run.id), reports };
      }
      case CODE_SESSION_ATTACH_OP: {
        const session = typeof call.args.session === "string" ? call.args.session : undefined;
        if (call.args.drop === true) {
          if (typeof call.args.folder !== "string") {
            return { result: refused(call, "invalid_args", "folder"), reports };
          }
          const scope = session === undefined ? `key:${String(arg("key"))}` : `session:${session}`;
          this.#assembling.delete(`${scope}\u0000${String(arg("attach"))}`);
          this.held.delete(`${scope}\u0000${String(arg("attach"))}`);
          this.dropped.push(String(arg("attach")));
          return { result: done(call, "Dropped.\n"), reports };
        }
        if (session !== undefined) {
          const found = (this.options.sessions ?? []).find((each) => each.session === session);
          if (found === undefined || found.readable === false || this.options.remote === false) {
            return { result: this.#unreadRefusal(call, found), reports };
          }
          if (arg("folder") !== found.folder) {
            return { result: refused(call, "not_allowed", "moved"), reports };
          }
          return { result: this.#holdPart(call, `session:${session}`), reports };
        }
        return { result: this.#holdPart(call, `key:${String(arg("key"))}`), reports };
      }
      case CODE_ATTACH_WINDOW_OP:
        return { result: done(call, "Parts of an attachment are held beside the line, up to 8 at a time.\n"), reports };
      case CODE_ATTACH_EIGHT_OP:
        return { result: done(call, "Up to 8 pictures and files with a message.\n"), reports };
      case CODE_ONCE_OP:
        return { result: done(call, "Words are sent once for a key.\n"), reports };
      case CODE_ASK_OP: {
        const run = this.runs.get(String(arg("run")));
        if (run === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        if (this.options.ask === "refused") {
          return { result: refused(call, "unsupported"), reports };
        }
        this.asked.push(run.id);
        return { result: done(call, "The run asks before every change.\n"), reports };
      }
      case "code_interrupt": {
        const run = this.runs.get(String(arg("run")));
        if (run === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        if (this.options.hostWords !== true) {
          run.lines.push("The turn was interrupted.");
        }
        run.state = "waiting";
        run.script.length = 0;
        reports.push(...this.#denyOpen(run, "deny"), this.#report(run, { event: "state", state: "waiting", cursor: run.lines.length }));
        return { result: done(call, "The turn was ended.\n"), reports };
      }
      case "code_stop": {
        const run = this.runs.get(String(arg("run")));
        if (run === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        reports.push(...this.#finish(run, 143));
        return { result: done(call, "The run was stopped.\n"), reports };
      }
      case "code_answer": {
        const run = this.runs.get(String(arg("run")));
        if (run?.open === undefined || run.open.request !== arg("request")) {
          return { result: refused(call, "not_found"), reports };
        }
        const answer = String(arg("answer"));
        this.answers.push({ run: run.id, request: run.open.request, answer });
        reports.push(...this.#settle(run, answer === "allow" ? "allow" : "deny"));
        run.lines.push(
          this.#w(
            answer === "allow" ? "Allowed the tool." : "The person said no from their device.",
            answer === "allow" ? "tool returned: done" : "tool failed: The person said no from their device.",
          ),
        );
        run.state = "working";
        reports.push(this.#report(run, { event: "state", state: "working", cursor: run.lines.length }));
        return { result: done(call, "Answered.\n"), reports };
      }
      case "code_command_result": {
        const run = this.runs.get(String(arg("run")));
        if (run === undefined || run.state === "ended") {
          return { result: refused(call, "not_found"), reports };
        }
        this.commandResults.push({ run: run.id, call: String(arg("call")), text: String(arg("text")) });
        return { result: done(call, "Delivered.\n"), reports };
      }
      case "code_setup": {
        const act = String(arg("do"));
        if (act === "enable" && (this.setup === "not_set_up" || this.setup === "stale")) {
          this.setup = "ready";
        }
        if (act === "disable") {
          if (this.setupStuck !== undefined) {
            return { result: done(call, `Remote setup: not_removed\nDetail: ${this.setupStuck}\n`), reports };
          }
          this.setup = "not_set_up";
          return { result: done(call, "Remote setup: removed\n"), reports };
        }
        if (act === "sign_in") {
          return { result: done(call, "Remote setup: sign_in_opened\n"), reports };
        }
        const fix = SETUP_FIX[this.setup];
        return { result: done(call, `Remote setup: ${this.setup}\n${fix === undefined ? "" : `Fix: ${fix}\n`}Words of ${this.setup}.\n`), reports };
      }
      case "code_file_read": {
        const path = String(arg("path"));
        const bytes = this.files.get(path);
        const part = Number(arg("part"));
        const parts = bytes === undefined ? 0 : Math.ceil(bytes.length / FILE_PART);
        // as the real host: part 1 holds the file for the work, a later part reads what the work holds and nothing else, and the last part lets it go
        if (part === 1 && bytes !== undefined && bytes.length > 0) {
          this.#held.set(call.work, path);
        }
        if (bytes === undefined || bytes.length === 0 || this.#held.get(call.work) !== path) {
          return { result: refused(call, "not_found"), reports };
        }
        if (part > parts) {
          return { result: refused(call, "failed"), reports };
        }
        if (part === parts) {
          this.#held.delete(call.work);
        }
        const header = JSON.stringify({ part, parts, size: bytes.length, name: path.slice(path.lastIndexOf("/") + 1) });
        return { result: seen(call, `${header}\n${encodeBase64url(bytes.slice((part - 1) * FILE_PART, part * FILE_PART))}`), reports };
      }
      case "code_folder_list": {
        const path = String(arg("path"));
        const entries = this.folders.get(path);
        if (entries === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        const limit = Number(arg("limit"));
        const shown = entries.slice(0, limit);
        const header = JSON.stringify({ name: path.slice(path.lastIndexOf("/") + 1), count: shown.length, more: entries.length - shown.length, cut: false });
        return { result: seen(call, `${header}\n${shown.map((entry) => `${JSON.stringify(entry)}\n`).join("")}`), reports };
      }
      case "code_file_find": {
        const name = String(arg("name"));
        const all = this.found.get(name) ?? [];
        const shown = all.slice(0, 8);
        const header = JSON.stringify({ name, count: shown.length, more: all.length - shown.length, cut: false });
        return { result: seen(call, `${header}\n${shown.map((path) => `${JSON.stringify({ p: path, m: 1 })}\n`).join("")}`), reports };
      }
      case CODE_PICTURE_OP: {
        const key = pictureKey(String(arg("session")), Number(arg("line")), Number(arg("n")));
        const picture = this.pictures.get(key);
        const part = Number(arg("part"));
        const parts = picture === undefined ? 0 : Math.ceil(picture.bytes.length / FILE_PART);
        // as `code_file_read`: part 1 holds the picture for the work, a later part reads what the work holds and nothing else, and the last part lets it go
        if (part === 1 && picture !== undefined && picture.bytes.length > 0) {
          this.#heldPicture.set(call.work, key);
        }
        if (picture === undefined || picture.bytes.length === 0 || this.#heldPicture.get(call.work) !== key) {
          return { result: refused(call, "not_found"), reports };
        }
        if (part > parts) {
          return { result: refused(call, "failed"), reports };
        }
        if (part === parts) {
          this.#heldPicture.delete(call.work);
        }
        const header = JSON.stringify({ part, parts, size: picture.bytes.length, name: `picture-${arg("n")}.${picture.ext}` });
        return { result: seen(call, `${header}\n${encodeBase64url(picture.bytes.slice((part - 1) * FILE_PART, part * FILE_PART))}`), reports };
      }
      case "code_sessions": {
        const words = call.args.words === true;
        if (words && this.options.noTypedWords === true) {
          return { result: refused(call, "invalid_args"), reports };
        }
        const every = this.options.sessions ?? [];
        const sessions =
          this.options.listLimit === undefined
            ? every
            : [...every.filter((each) => each.state !== "ended"), ...every.filter((each) => each.state === "ended")].slice(0, this.options.listLimit);
        const rows = sessions.map((listed) => {
          const found: FakeSession = this.released.has(listed.session) ? { ...listed, state: "ended" } : listed;
          const first = this.names.get(found.session) ?? found.first;
          return `- ${found.session} ${found.state}, last active ${found.minutes} minutes ago${this.#unreadMark(found)}${this.#typedWordsMark(found, words)}${this.#elsewhereMark(found)}${this.#deliverMark(found)}, in ${found.folder}: ${first === "" ? "(no first words)" : `“${first}”`}\n`;
        });
        return { result: seen(call, `${sessions.length === 0 ? "Sessions: none\n" : "Sessions:\n"}${rows.join("")}`), reports };
      }
      case "code_folders": {
        const folders = this.options.folders ?? [];
        if (this.options.remote === false) {
          return { result: seen(call, "Folders: off\n"), reports };
        }
        return { result: seen(call, folders.length === 0 ? "Folders: none\n" : `Folders:\n${folders.map((line) => `${line}\n`).join("")}`), reports };
      }
      case "code_search": {
        const words =
          String(arg("query"))
            .toLowerCase()
            .match(/[\p{L}\p{N}]+/gu) ?? [];
        const from = arg("from") === undefined ? undefined : String(arg("from"));
        const to = arg("to") === undefined ? undefined : String(arg("to"));
        const within = arg("folder") === undefined ? undefined : String(arg("folder"));
        const limit = Number(arg("limit") ?? 8);
        const rows: string[] = [];
        let searched = 0;
        for (const transcript of this.#searchable()) {
          if (within !== undefined && transcript.folder !== within && !transcript.folder.startsWith(`${within}/`)) {
            continue;
          }
          searched++;
          for (const entry of transcript.entries) {
            const day = entry.at.slice(0, 10);
            const said = entry.text.toLowerCase();
            if ((from !== undefined && day < from) || (to !== undefined && day > to) || !words.every((word) => said.includes(word))) {
              continue;
            }
            rows.push(
              `- ${transcript.session} #${entry.line} ${entry.role} ${entry.at}Z ${transcript.folder}: \u201c${entry.text.replace(/\s+/gu, " ")}\u201d`,
            );
          }
        }
        const head = `Searched ${searched} sessions in the folders you chose.\n`;
        const shown = rows.slice(0, limit);
        return { result: seen(call, shown.length === 0 ? `${head}Matches: none\n` : `${head}Matches:\n${shown.join("\n")}\n`), reports };
      }
      case "code_session_read": {
        if (arg("at") !== undefined) {
          const transcript = (this.options.transcripts ?? []).find((each) => each.session === arg("session"));
          if (transcript === undefined) {
            return { result: refused(call, "not_found"), reports };
          }
          const at = Number(arg("at"));
          const around = transcript.entries.filter((entry) => entry.line >= at - 6 && entry.line <= at + 14);
          const last = around.at(-1)?.line ?? at;
          const text = `The session ${transcript.session} is ended\nAround line ${at}:\n${around.map((entry) => `[${entry.line}] ${entry.text}\n`).join("")}Next: after=${last}\n`;
          return { result: seen(call, text), reports };
        }
        const found = (this.options.sessions ?? []).find((each) => each.session === arg("session"));
        if (found === undefined || found.readable === false || this.#guarded(found) !== undefined || this.options.remote === false) {
          return { result: this.#unreadRefusal(call, found), reports };
        }
        if (arg("task") !== undefined) {
          const task = (found.tasks ?? []).find((each) => each.id === arg("task"));
          return task === undefined
            ? { result: refused(call, "not_found"), reports }
            : { result: seen(call, taskPage(`The session ${found.session} is ${found.state}`, task, call.args)), reports };
        }
        const after = Number(arg("after") ?? 0);
        const lines = [...(found.lines ?? []), ...(this.#grown.get(found.session) ?? [])];
        const tasks = (found.model === undefined ? "" : `Model: ${found.model}\n`) + (found.tasks === undefined ? "" : taskRows(found.tasks));
        let text = `The session ${found.session} is ${found.state}\n`;
        const fromEnd = call.args.last === true || arg("before") !== undefined;
        if (fromEnd && this.options.readsFromStart === true) {
          return { result: refused(call, "invalid_args"), reports };
        }
        if (fromEnd) {
          // The newest page, or the page that ends before a line (device-host rule 63), and where the page above begins.
          const end = arg("before") === undefined ? lines.length : Math.min(lines.length, Number(arg("before")) - 1);
          const first = Math.max(1, end - PAGE + 1);
          for (let number = first; number <= end; number++) {
            text += `[${number}] ${lines[number - 1]}\n`;
          }
          text += timesRow(found.times, first, end);
          if (arg("before") === undefined) {
            text += `Next: after=${lines.length + (found.bookkeeping ?? 0)}\n`;
          }
          text += first > 1 ? `Earlier: before=${first}\n` : "";
          return { result: seen(call, text + tasks), reports };
        }
        for (let number = after + 1; number <= lines.length; number++) {
          text += `[${number}] ${lines[number - 1]}\n`;
        }
        text += timesRow(found.times, after + 1, lines.length);
        text += `Next: after=${Math.max(after, lines.length + (found.bookkeeping ?? 0))}\n`;
        return { result: seen(call, text + tasks), reports };
      }
      case CODE_FOLLOW_OP: {
        // A read in everything but its answer: whatever a read of the session refuses, this refuses (device-host rule 63).
        const found = (this.options.sessions ?? []).find((each) => each.session === arg("session"));
        if (found === undefined || found.readable === false || this.#guarded(found) !== undefined || this.options.remote === false) {
          return { result: this.#unreadRefusal(call, found), reports };
        }
        this.#following.add(found.session);
        return { result: seen(call, "Following the session for 120 s.\n"), reports };
      }
      // The same send, but that `code_session_type` (the person's own typed words) is not held to a session that asks before it acts (rule 64).
      case "code_session_send":
      case "code_session_type": {
        // `asked` is for the model's send alone, and a host from before change `host-send-asked` does not know it: either way, `invalid_args` and nothing written.
        if (call.args.asked !== undefined && (call.op !== "code_session_send" || this.options.noAsked === true)) {
          return { result: refused(call, "invalid_args"), reports };
        }
        // `person` is for the typed words alone, and a host from before change `host-words-by-person` does not know it.
        if (call.args.person !== undefined && (call.op !== "code_session_type" || this.options.noPerson === true)) {
          return { result: refused(call, "invalid_args"), reports };
        }
        const found = (this.options.sessions ?? []).find((each) => each.session === arg("session"));
        if (found === undefined || found.readable === false || this.#guarded(found) !== undefined || this.options.remote === false) {
          return { result: this.#unreadRefusal(call, found), reports };
        }
        // As the real host: a session another program writes that takes no delivery is refused before anything is written; one that does is handed to its owner, ended or not.
        if (found.elsewhere !== undefined && found.deliver !== true) {
          return { result: refused(call, "not_allowed", "running_elsewhere"), reports };
        }
        // The real host passes its commit point first, so it answers `failed`, never `refused`, for an ended session.
        if (found.state === "ended" && found.deliver !== true) {
          return { result: failedAs(call, "not_allowed", "ended"), reports };
        }
        if (found.unguarded === true && call.op === "code_session_send" && call.args.asked !== true) {
          return { result: refused(call, "not_allowed", "unguarded"), reports };
        }
        const named = arg("attached") === undefined ? [] : String(arg("attached")).split(",");
        const taken = named.map((id) => this.held.get(`session:${found.session}\u0000${id}`));
        if (taken.some((each) => each === undefined)) {
          return { result: this.options.attachPut === undefined ? refused(call, "invalid_args", "attached") : refused(call, "not_found", "attach"), reports };
        }
        if (named.length > 0) {
          this.sessionSentWith.push({ session: found.session, text: String(arg("text")), attached: taken as FakeAttached[] });
          for (const id of named) {
            this.held.delete(`session:${found.session}\u0000${id}`);
          }
        }
        this.said.push({ to: found.session, text: String(arg("text")) });
        if (found.deliver === true) {
          const as = found.deliverAs ?? "taken";
          // The owner's rule refuses words from another program: the person's typed words are declined, and a model's are told so in a sentence (as the real host answers).
          if (as === "refused" && call.op === "code_session_type") {
            return { result: failedAs(call, "not_allowed", "declined"), reports };
          }
          const said = {
            queued: `Queued for the session ${found.session}: it is busy, so it reads the words when it is free (they are not delivered yet).\n`,
            held: "The program that runs that session is holding your message until you approve it there.\n",
            refused: "The program that runs that session does not take messages from another program. It was not delivered.\n",
            taken: `Gave the words to the session ${found.session}.\n`,
          }[as];
          return { result: done(call, said), reports };
        }
        return { result: done(call, "The session took the words.\n"), reports };
      }
      case "code_session_name":
      case "code_session_title": {
        const found = (this.options.sessions ?? []).find((each) => each.session === arg("session") && each.folder === arg("folder"));
        if (found === undefined) {
          return { result: refused(call, "not_found"), reports };
        }
        this.names.set(found.session, String(arg("name")));
        return { result: done(call, "Named.\n"), reports };
      }
      default:
        return { result: refused(call, "unsupported"), reports };
    }
  }

  /**
   * A scripted session grew by `lines`. Returns what the host tells meanwhile: one `grew` with the session and nothing else when it was asked to follow the
   * session, and nothing when it was not (device-host rule 65).
   */
  grow(session: string, ...lines: readonly string[]): HostFrame[] {
    const found = (this.options.sessions ?? []).find((each) => each.session === session);
    if (found === undefined) {
      throw new Error("no such session");
    }
    this.#grown.set(session, [...(this.#grown.get(session) ?? []), ...lines]);
    return this.#following.has(session) ? [{ type: "host_code", session, event: "grew" }] : [];
  }

  /** Advances every run by one step and returns what the host tells meanwhile. A run that asks stops until it is answered. */
  async tick(): Promise<HostFrame[]> {
    const told: HostFrame[] = [];
    for (const run of this.runs.values()) {
      if (run.state === "ended" || run.state === "asking") {
        continue;
      }
      const step = run.script[0];
      if (step === undefined) {
        continue;
      }
      if (run.state === "waiting") {
        // Words came in while it waited: a waiting run goes on only once the person said something.
        continue;
      }
      run.script.shift();
      if ("say" in step) {
        run.lines.push(this.#w(step.say, hostSay(step.say)));
      } else if ("ask" in step) {
        const request = encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => (index === 15 ? ++this.#requests : 7)));
        run.open = { request, ...step.ask };
        run.state = "asking";
        run.lines.push(this.#w(`Asks to use ${step.ask.tool}.`, `uses ${step.ask.tool}: ${step.ask.input}`));
        told.push(await this.#requestFrame(run, run.open, true));
      } else if ("wait" in step) {
        run.state = "waiting";
        told.push(this.#report(run, { event: "state", state: "waiting", cursor: run.lines.length }));
      } else {
        told.push(...this.#finish(run, step.end));
      }
    }
    return told;
  }

  /** A run's helper made a `sylo` call: the `command` report the edge answers with `code_command_result`. Returns the call id with the frame. */
  command(runId: string, command: string, call?: string): { readonly call: string; readonly frame: HostFrame } {
    const run = this.runs.get(runId);
    if (run === undefined) {
      throw new Error("no such run");
    }
    const id = call ?? encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => (index === 15 ? ++this.#commands : 9)));
    return { call: id, frame: this.#report(run, { event: "command", call: id, command }) };
  }

  /** The helper stopped waiting for a command (its run ended or the call lapsed). */
  commandOver(runId: string, call: string): HostFrame {
    const run = this.runs.get(runId);
    if (run === undefined) {
      throw new Error("no such run");
    }
    return this.#report(run, { event: "command_over", call });
  }

  #events(run: FakeRun, after: number): string {
    const state = stateWords(run);
    let text = `The run ${run.id} is ${state}\n`;
    let next = after;
    for (let number = after + 1; number <= run.lines.length; number++) {
      text += `[${number}] ${run.lines[number - 1]}\n`;
      next = number;
    }
    text += `Next: after=${next}\n`;
    if (run.state === "ended") {
      text += "The run is over: nothing more will come.\n";
    }
    return text;
  }

  #finish(run: FakeRun, exit: number): HostFrame[] {
    run.state = "ended";
    run.exit = exit;
    run.lines.push(
      this.#w(
        exit === 0 ? "The run finished." : `The run ended with exit code ${exit}.`,
        exit === 0 ? "finished (success): All done.; 3 turns, 12s" : `finished (error_during_execution, error): Ended with exit code ${exit}.; 3 turns, 12s`,
      ),
    );
    return [...this.#denyOpen(run, "lapsed"), this.#report(run, { event: "state", state: "ended", cursor: run.lines.length, exit })];
  }

  #denyOpen(run: FakeRun, answer: "deny" | "lapsed"): HostFrame[] {
    return run.open === undefined ? [] : this.#settle(run, answer);
  }

  #settle(run: FakeRun, answer: "allow" | "deny" | "lapsed"): HostFrame[] {
    const open = run.open;
    run.open = undefined;
    return open === undefined ? [] : [this.#report(run, { event: "settled", request: open.request, answer })];
  }

  async #requestFrame(run: FakeRun, open: { readonly request: string; readonly tool: string; readonly input: string }, fresh: boolean): Promise<HostFrame> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(open.input)));
    const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return this.#report(run, { event: "request", request: open.request, tool: open.tool, input: open.input, hash, waitMs: 600_000 }, fresh);
  }

  /** A `host_code` for a run. A report told again keeps the number it was made with (`fresh` false). */
  #report(run: FakeRun, body: Omit<HostCodeFrame, "type" | "run">, fresh = true): HostFrame {
    if (fresh) {
      run.seq += 1;
    }
    return { type: "host_code", run: run.id, ...body, ...(this.#numbered ? { seq: run.seq } : {}) } as HostFrame;
  }
}

// ---- the data plane (device-host rules 120 and 121) ---------------------------------------------------------------------------------------------------------------

/** What a scripted host sends on the data plane: a frame, or a binary message (a 12-byte header and raw bytes). */
export type DataOut = HostFrame | Uint8Array;

/** One scripted session of the data plane: a transcript of blocks, whose `seq` is the 1-based place in its epoch, and the pictures its blocks name. */
interface DataFile {
  epoch: number;
  blocks: DataBlock[];
  state: "working" | "idle" | "needs_you" | "ended";
  title: string;
}

type DataBlock = Extract<HostFrame, { type: "data_blocks" }>["blocks"][number];

interface OpenChannel {
  readonly chan: number;
  readonly kind: "session" | "list";
  readonly session?: string;
  readonly task?: string;
  /** The seq of the last block pushed on it. */
  pushed: number;
  epoch: number;
  credit: number;
}

/** A block of text for tests: ids and orders sort as the numbers do. */
export function dataBlock(index: number, text: string, role: "user" | "assistant" = "assistant"): DataBlock {
  const id = `b${String(index).padStart(8, "0")}`;
  return { id, order: id, ts: new Date(Date.UTC(2026, 10, 11, 12, 0, 0, index)).toISOString(), role, kind: "text", text };
}

/** A block that names a picture of `bytes` bytes by a ref, which a `blob` channel serves. */
export function pictureBlock(index: number, ref: string, bytes: number): DataBlock {
  const id = `b${String(index).padStart(8, "0")}`;
  return {
    id,
    order: id,
    ts: new Date(Date.UTC(2026, 10, 11, 12, 0, 0, index)).toISOString(),
    role: "assistant",
    kind: "image",
    image: { mediaType: "image/png", ref, bytes },
  };
}

/**
 * A scripted stand-in for a computer's data plane: sessions as transcripts of blocks, channels opened, answered and pushed to as the real host does (`stream/streams.rs`), by
 * plain calls and with no sockets. `receive` takes a frame the server sent; `append` and the other edits say what the files did and give what the host would push.
 * It keeps its session channels across `drop` as a host keeps them across a link drop, and announces them in `hello`.
 */
export class FakeDataHost {
  readonly #files = new Map<string, DataFile>();
  readonly #blobs = new Map<string, Uint8Array>();
  readonly #channels = new Map<number, OpenChannel>();
  /** The channels the server asked for, in order, by kind: what a test counts. */
  readonly opened: { readonly kind: string; readonly since: boolean }[] = [];

  /** Adds a session with its blocks (the first is `seq` 1). */
  session(id: string, blocks: readonly DataBlock[] = [], title = "A session"): this {
    this.#files.set(id, { epoch: 1, blocks: [...blocks], state: "idle", title });
    return this;
  }

  blob(session: string, ref: string, bytes: Uint8Array): this {
    this.#blobs.set(`${session}:${ref}`, bytes);
    return this;
  }

  /** The `host_hello` members for the plane: the advertisement, and the session channels held across a drop. */
  hello(): {
    readonly data: { readonly v: 1; readonly kinds: readonly ("session" | "page" | "blob" | "list")[] };
    readonly streams: readonly { chan: number; session: string; task?: string; epoch: number; seq: number }[];
  } {
    return {
      data: { v: 1, kinds: ["session", "page", "blob", "list"] },
      streams: [...this.#channels.values()].flatMap((open) =>
        open.kind === "session" && open.session !== undefined
          ? [{ chan: open.chan, session: open.session, ...(open.task === undefined ? {} : { task: open.task }), epoch: open.epoch, seq: open.pushed }]
          : [],
      ),
    };
  }

  /** A link drop: the page and blob channels and the list go; the session channels stay, with their cursors. */
  drop(): void {
    for (const [chan, open] of [...this.#channels]) {
      if (open.kind !== "session") {
        this.#channels.delete(chan);
      }
    }
  }

  /** The open session channels, for tests. */
  get channels(): readonly number[] {
    return [...this.#channels.keys()];
  }

  seqOf(session: string): number {
    return this.#files.get(session)?.blocks.length ?? 0;
  }

  epochOf(session: string): number {
    return this.#files.get(session)?.epoch ?? 0;
  }

  /** The whole transcript, for a test to compare a client's blocks with. */
  blocksOf(session: string): readonly DataBlock[] {
    return this.#files.get(session)?.blocks ?? [];
  }

  /** What the server sent. */
  receive(frame: { readonly type: string; readonly chan: number; readonly [member: string]: unknown }): DataOut[] {
    switch (frame.type) {
      case "data_open":
        return this.#open(frame);
      case "data_close":
        this.#channels.delete(frame.chan);
        return [];
      case "data_credit": {
        const open = this.#channels.get(frame.chan);
        if (open === undefined) {
          return [];
        }
        open.credit += Number(frame.bytes ?? 0);
        // An adopted channel pushes from its cursor: what the file grew by while the link was down comes now, with no backfill.
        const file = open.session === undefined ? undefined : this.#files.get(open.session);
        if (file === undefined || open.kind !== "session" || open.epoch !== file.epoch || file.blocks.length <= open.pushed) {
          return [];
        }
        const out = this.#frames(open.chan, file, open.pushed, file.blocks.slice(open.pushed), false);
        open.pushed = file.blocks.length;
        return out;
      }
      default:
        return [];
    }
  }

  #refused(chan: number, code: "not_found" | "unsupported" | "invalid_args" | "stale_ref"): DataOut[] {
    return [{ type: "data_refused", chan, code }];
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch over the channel kinds a scripted host answers
  #open(frame: { readonly chan: number; readonly [member: string]: unknown }): DataOut[] {
    const kind = String(frame.kind);
    const since = frame.since as { epoch: number; seq: number } | undefined;
    this.opened.push({ kind, since: since !== undefined });
    if (this.#channels.has(frame.chan)) {
      return this.#refused(frame.chan, "invalid_args");
    }
    const session = frame.session === undefined ? undefined : String(frame.session);
    const file = session === undefined ? undefined : this.#files.get(session);
    switch (kind) {
      case "list":
        this.#channels.set(frame.chan, { chan: frame.chan, kind: "list", pushed: 0, epoch: 0, credit: Number(frame.credit ?? 0) });
        return [
          { type: "data_ok", chan: frame.chan },
          {
            type: "data_sessions",
            chan: frame.chan,
            full: true,
            upserts: [...this.#files].map(([id, each]) => ({
              session: id,
              folder: "/work/project",
              title: each.title.slice(0, 80),
              state: each.state,
              lastActivityAt: 1_700_000_000_000 + each.blocks.length,
            })),
            removes: [],
          },
        ];
      case "session": {
        if (file === undefined || session === undefined) {
          return this.#refused(frame.chan, "not_found");
        }
        const task = frame.task === undefined ? undefined : String(frame.task);
        const covered = since !== undefined && since.epoch === file.epoch && since.seq <= file.blocks.length;
        const from = covered ? since.seq : Math.max(0, file.blocks.length - Number(frame.tail ?? 40));
        this.#channels.set(frame.chan, {
          chan: frame.chan,
          kind: "session",
          session,
          ...(task === undefined ? {} : { task }),
          pushed: file.blocks.length,
          epoch: file.epoch,
          credit: Number(frame.credit ?? 0),
        });
        const out: DataOut[] = [{ type: "data_ok", chan: frame.chan, epoch: file.epoch, seq: file.blocks.length }];
        const blocks = file.blocks.slice(from);
        if (blocks.length > 0 || !covered) {
          out.push(...this.#frames(frame.chan, file, from, blocks, !covered));
        }
        return out;
      }
      case "page": {
        if (file === undefined) {
          return this.#refused(frame.chan, "not_found");
        }
        const place = (["before", "after", "around"] as const).find((name) => frame[name] !== undefined);
        const anchor = place === undefined ? -1 : file.blocks.findIndex((block) => block.id === frame[place]);
        if (place === undefined || anchor < 0) {
          return this.#refused(frame.chan, "stale_ref");
        }
        const limit = Number(frame.limit ?? 40);
        const starts = { before: Math.max(0, anchor - limit), after: anchor + 1, around: Math.max(0, anchor - Math.floor(limit / 2)) };
        const start = starts[place];
        const end = place === "before" ? anchor : Math.min(file.blocks.length, start + limit);
        return [
          { type: "data_ok", chan: frame.chan },
          ...this.#frames(frame.chan, file, start, file.blocks.slice(start, end), false),
          { type: "data_end", chan: frame.chan },
        ];
      }
      case "blob": {
        const bytes = this.#blobs.get(`${session}:${String(frame.ref)}`);
        if (bytes === undefined) {
          return this.#refused(frame.chan, "stale_ref");
        }
        const out: DataOut[] = [{ type: "data_ok", chan: frame.chan, bytes: bytes.byteLength, mediaType: "image/png" }];
        const Part = 900 * 1024;
        const parts = Math.max(1, Math.ceil(bytes.byteLength / Part));
        for (let part = 1; part <= parts; part++) {
          out.push(dataPartMessage(frame.chan, part, part === parts, bytes.subarray((part - 1) * Part, part * Part)));
        }
        out.push({ type: "data_end", chan: frame.chan });
        return out;
      }
      default:
        return this.#refused(frame.chan, "unsupported");
    }
  }

  /** `blocks` (from index `from` of the file) as frames of at most 900 KiB, `more` on all but the last; the first carries `reset` when asked. */
  #frames(chan: number, file: DataFile, from: number, blocks: readonly DataBlock[], reset: boolean): DataOut[] {
    const out: DataOut[] = [];
    let start = 0;
    do {
      let bytes = 0;
      let end = start;
      while (end < blocks.length && (end === start || bytes + JSON.stringify(blocks[end]).length < 900 * 1024)) {
        bytes += JSON.stringify(blocks[end]).length;
        end += 1;
      }
      const last = end >= blocks.length;
      out.push({
        type: "data_blocks",
        chan,
        epoch: file.epoch,
        seq: from + end,
        ...(reset && start === 0 ? { reset: true as const } : {}),
        ...(last ? { state: { state: file.state, title: file.title } } : {}),
        blocks: blocks.slice(start, end),
        ...(last ? {} : { more: true as const }),
      });
      start = end;
    } while (start < blocks.length);
    return out;
  }

  /** Records were appended to the file: every session channel on it is pushed the new blocks. */
  append(session: string, ...blocks: readonly DataBlock[]): DataOut[] {
    const file = this.#files.get(session);
    if (file === undefined) {
      return [];
    }
    file.blocks.push(...blocks);
    return this.#push(session, file);
  }

  /** The state of a session changed (a turn ended), pushed with no blocks. */
  setState(session: string, state: DataFile["state"]): DataOut[] {
    const file = this.#files.get(session);
    if (file === undefined) {
      return [];
    }
    file.state = state;
    return this.#push(session, file, true);
  }

  /** The file was cut or replaced: a new epoch from `blocks`, and every channel on it is pushed the new beginning with `reset`. */
  replace(session: string, blocks: readonly DataBlock[]): DataOut[] {
    const file = this.#files.get(session);
    if (file === undefined) {
      return [];
    }
    file.epoch += 1;
    file.blocks = [...blocks];
    const out: DataOut[] = [];
    for (const open of this.#channels.values()) {
      if (open.kind === "session" && open.session === session) {
        open.epoch = file.epoch;
        open.pushed = file.blocks.length;
        out.push(...this.#frames(open.chan, file, 0, file.blocks, true));
      }
    }
    return out;
  }

  /** Records appended while no channel was open (the link was down): the cursor moves on, nothing is pushed. */
  appendQuietly(session: string, ...blocks: readonly DataBlock[]): void {
    this.#files.get(session)?.blocks.push(...blocks);
  }

  #push(session: string, file: DataFile, stateOnly = false): DataOut[] {
    const out: DataOut[] = [];
    for (const open of this.#channels.values()) {
      if (open.kind !== "session" || open.session !== session) {
        continue;
      }
      const fresh = file.blocks.slice(open.pushed);
      if (fresh.length === 0 && !stateOnly) {
        continue;
      }
      out.push(...this.#frames(open.chan, file, open.pushed, fresh, false));
      open.pushed = file.blocks.length;
    }
    return out;
  }

  /** A change of the list (a session's activity), pushed to the list channel. */
  listChange(session: string): DataOut[] {
    const file = this.#files.get(session);
    const out: DataOut[] = [];
    for (const open of this.#channels.values()) {
      if (open.kind === "list" && file !== undefined) {
        out.push({
          type: "data_sessions",
          chan: open.chan,
          upserts: [
            { session, folder: "/work/project", title: file.title.slice(0, 80), state: file.state, lastActivityAt: 1_700_000_000_000 + file.blocks.length },
          ],
          removes: [],
        });
      }
    }
    return out;
  }
}

/** A binary data-plane message: version 1, the flags, a zero field, then `chan` and `part` big-endian, then the bytes. */
export function dataPartMessage(chan: number, part: number, last: boolean, bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + bytes.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, 1);
  view.setUint8(1, last ? 1 : 0);
  view.setUint32(4, chan);
  view.setUint32(8, part);
  out.set(bytes, 12);
  return out;
}
