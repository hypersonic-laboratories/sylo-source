// Your Sylo's side of device hosts (the client protocol, section "Device hosts"; the device-host spec): the hosts linked to the person, the
// ones online, and the calls each turn or run sends them, one at a time per host. Portable: the hosts' connections stay behind `HostsHost`.
// A second instance serves the browser box (the browser-box spec), a host your Sylo starts itself, under `BOX_HOSTS`.
import { CommandError } from "@sylo/cli/command";
import type { Hands, HostAnswer, HostArg, HostCall, HostCallOptions, HostNotDone, HostView } from "@sylo/cli/context";
import type { ModelError } from "@sylo/cli/output";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { encodeFromSylo } from "@sylo/protocol/box/frames";
import { boxCallBudgetMs, boxCodes, boxLineOf, boxStillLineOps, boxWindowLine, checkBoxArgs, classifyBoxOp, MAX_ARCHIVE_PARTS } from "@sylo/protocol/box/ops";
import { encodeToHostFrame, FrameError } from "@sylo/protocol/client/codec";
import {
  type ComputerWord,
  type cancelReasons,
  closeCodes,
  computersWord,
  computerWord,
  forComputer,
  type HostCallFrame,
  type HostCancelFrame,
  type HostEventFrame,
  type HostResultFrame,
  hostPlatforms,
  type hostStates,
  isComputerPlatform,
  type ListedHost,
  MAX_HOSTS,
  pcListsNoOp,
  type RemoteReadiness,
} from "@sylo/protocol/client/frames";
import {
  type ActionKind,
  type ArgValue,
  actionMembers,
  callBudgetMs,
  checkArgs,
  classify,
  deviceHostCodes,
  type Origin,
  SIGNED_OPS,
} from "@sylo/protocol/host/ops";
import { fitTokens } from "@sylo/protocol/tokens";

const MAX_HOST_NAME = 40;

/**
 * A computer's name as the model is shown it and as it names it back: one line, no format or control character, no quotation mark to close a
 * quote early, and at most 40 characters. Both ends of a match go through it, so a name the model reads is a name it can use.
 */
export function hostName(name: string): string {
  return Array.from(
    name
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
      .replaceAll('"', "'")
      .trim(),
  )
    .slice(0, MAX_HOST_NAME)
    .join("");
}

/** The most a computer's name weighs in the prompt, in estimated tokens: 24 is 8 characters of Chinese, Japanese or Korean, or 24 digits. */
export const MAX_SHOWN_NAME_TOKENS = 24;
/** What all the paired browsers' names weigh in the prompt together at most, in estimated tokens, however many are paired. */
export const SHOWN_NAMES_TOKENS = 72;
/** The most browsers a person pairs, and the most the prompt names: the most hosts they have linked at once. */
export const MAX_PAIRED_BROWSERS = MAX_HOSTS;

/**
 * A computer's name as the prompt shows it when `paired` browsers are paired: `hostName`, then cut to what a share of the names' 72 estimated
 * tokens holds (24 for up to 3, then fewer: 9 for 8), so a name in any script weighs the same at most and every browser is named. The model
 * writes it back as shown, and a match goes through this too (the commands spec, rule 140).
 */
export function shownName(name: string, paired = 1): string {
  const share = Math.floor(SHOWN_NAMES_TOKENS / Math.min(Math.max(paired, 1), MAX_PAIRED_BROWSERS));
  return fitTokens(hostName(name), Math.min(MAX_SHOWN_NAME_TOKENS, share)).trimEnd();
}

/** What a turn's presence, or a run's `run_update`, says while a call it made waits on the person's answer on their Mac (rule 83). */
export const ASKING_LABEL = "Waiting for you on your Mac";
/** What a task's `run_update` says while it waits for a Mac to connect. */
export const WAITING_FOR_MAC_LABEL = "Waiting for your Mac";

/** `ASKING_LABEL` for the person's computers, a PC's or any other's. */
export function askingLabel(computer: ComputerWord): string {
  return forComputer(ASKING_LABEL, computer);
}

/** `WAITING_FOR_MAC_LABEL` for the person's computers, a PC's or any other's. */
export function waitingForComputerLabel(computer: ComputerWord): string {
  return forComputer(WAITING_FOR_MAC_LABEL, computer);
}
/** How long past a call's budget the server waits for its result before it stops waiting (rule 82). */
export const BUDGET_GRACE_MS = 5000;
/** How long a call out as its Mac's connection dropped waits for the Mac to come back before it answers: a look as not connected, anything that could change something as one that may have run. */
export const DROP_BOUND_MS = 30_000;
/** The ops that give words under a key (device-host change `host-send-once`): a drop ends one at once, as one that may have run. */
const KEYED_WORDS_OPS: ReadonlySet<string> = new Set(["code_send", "code_session_send", "code_session_type"]);
/** A call ends at least this long before the end of the alarm slice its work runs in (the device-host spec, rule 11). */
export const SLICE_ROOM_MS = 60_000;
/** Calls that wait for a host behind the one it carries out. */
export const MAX_WAITING_CALLS = 256;
/** The longest a task waits for a Mac to connect. */
export const MAX_WAIT_MINUTES = 24 * 60;
/** Unlinked hosts' ids are kept for good, so none links again on trust: once this many are, no new host links. */
export const MAX_UNLINKED_HOSTS = 4096;
const MIN_BUDGET_MS = 1000;
/** The largest action object a prepare carries: 65536 bytes, as an approval card's (rule 975). */
const MAX_HOST_ACTION_BYTES = 65_536;
const MINUTE_MS = 60_000;
// Each work's choice of a Mac and count of calls are kept until it ends: far more than the turn and the runs that can be going at once.
const MAX_WORKS = 64;
/** How often, at most, a line says how many results came that nobody waited for. */
export const DROPPED_LOG_MS = 60_000;
const MAX_KEPT_CANCELS = MAX_WAITING_CALLS + 1;
// Each kept under its policy's prefix, which is none for the person's Macs.
const LINKS_KEY = "hosts";
// Each unlinked id is a key of its own, so a link never reads them all.
const UNLINKED_PREFIX = "hostUnlinked:";
const UNLINKED_COUNT_KEY = "hostsUnlinked";
const CHOICES_KEY = "hostChoices";
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** A device id, 16 bytes in base64url. */
const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;
/** What a host linked by a proof keeps where a secret's hash goes: six characters, never the 43 of a SHA-256 in base64url. */
const PROVEN = "proven";

/** Ready, its screen locked, or paused by the person on it: what a connected host says it is. */
export type HostState = (typeof hostStates)[number];
type CancelReason = (typeof cancelReasons)[number];
type CallArg = string | number | boolean | string[];

/** What a host said of itself that its connection keeps across hibernation, and loses as it closes. */
export interface HostDetails {
  readonly state: HostState;
  /** The ops of the device-host spec it said it can carry out now, those this version defines. */
  readonly ops: readonly string[];
  /** When it entered its state. */
  readonly since: number;
  /** The person's content: kept with the connection only, never in storage (rule 79). */
  readonly label?: string;
  /** Its connection runs the policy's lines beside each other (rule 3), kept with the connection so an object that wakes still has them. */
  readonly lines?: boolean;
  /** How Remote stands on it, as it said (device-host change `host-readiness`): the host's own word, kept with the connection only, never in storage. */
  readonly remote?: RemoteReadiness;
  /** It said it is going to sleep: kept with the connection, and with the link once the connection closes (content-free). */
  readonly away?: "asleep";
}

/** A host whose connection is open, as the object finds it when it wakes. */
export interface ConnectedHost extends HostDetails {
  readonly hostId: string;
}

/** What a host says of itself as it connects or changes. */
export interface HostSaid {
  readonly state: HostState;
  readonly ops?: readonly string[];
  /** The person's content: kept with its connection only (rule 79). */
  readonly label?: string;
  /** How Remote stands on its computer (capability `host_readiness`); a status without it leaves the last word as it was. */
  readonly remote?: RemoteReadiness;
  /** `asleep` when it is about to sleep; a status without it says it is not. */
  readonly away?: "asleep";
}

/** What a `host_hello` says: its state, ops and label in full, and the computer the host runs on when it says so (rule 825). */
export type HostHelloSaid = Required<Pick<HostSaid, "state" | "ops" | "label">> & {
  readonly machine?: string;
  /** Whether this connection carries out a call of another line beside its own (`HostsPolicy.line`): a box from minor 20 does, an older one not. */
  readonly lines?: boolean;
  /** Whether this connection also carries out the ops of `HostsPolicy.stillLineOps` in the line beside its own: a box from minor 23 does, an older one not (browser-box spec, rule 17). */
  readonly stillLine?: boolean;
  /** Whether this connection runs the calls of `HostsPolicy.windowLine` at once when they name different windows: a box from minor 28 does, an older one not (browser-box spec, rule 17). */
  readonly windowLines?: boolean;
  /** Whether its connection is proved and of `HOST_PROOF_MINOR` or more, so its device signs its sends and deletes (rule 975). */
  readonly signs?: boolean;
};

/** The object's synchronous key-value storage, as a Durable Object's `storage.kv` is. What the hosts keep there holds no content. */
export interface HostsKv {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

export type HostsLogEvent = "host.call" | "host.link";

/** What the hosts need from the object that holds their connections. */
export interface HostsHost {
  readonly kv: HostsKv;
  now(): number;
  sha256(bytes: Uint8Array): Promise<Uint8Array>;
  randomBytes(count: number): Uint8Array;
  /** Sends a frame's text on the host's open connection; false when it has none. */
  send(hostId: string, text: string): boolean;
  /** Closes the host's connection, if it has one. */
  close(hostId: string, code: number): void;
  /** Keeps what the host's connection holds across hibernation. */
  remember(hostId: string, details: HostDetails): void;
  /** What `hosts` lists changed (rule 79). */
  changed(): void;
  /**
   * A host was unlinked, by whichever way (`host_leave`, `forget_host`, its device removed from the account, its grant ended): what the computer handed over
   * for the Journal goes with it (client protocol rule 1076). Called once, from `unlink`, the one place a link ends.
   */
  unlinked?(hostId: string, by: "host" | "client" | "removed"): void;
  /** A host connected, or said what it can do: work that waits for one carries on. */
  connected(): void;
  /**
   * Whether a call of `op` may go out now: a sealed Sylo sends one only while it holds keys (rule 80). A host may let an op through that
   * carries nothing of the person's, such as the box's home backup, which the box seals with a public key alone.
   */
  keysHeld(op?: string): boolean;
  /** Content-free: ops, codes, grants, sizes and durations, never an argument, a result, a label or a secret (rule 88). */
  log(event: HostsLogEvent, fields: Readonly<Record<string, string | number | boolean>>): void;
  /** How a host's device signs its sends and deletes (rules 975 to 977): absent where nothing is signed, as for the box. */
  readonly signing?: HostSigning;
}

/** The action object a signed op's call is (crypto objects rule 242), before the account, which the object's own keys add. */
export interface HostAction {
  readonly op: string;
  readonly kind: ActionKind;
  readonly members: Readonly<Record<string, ArgValue>>;
  /** The turn's or run's id. */
  readonly run: string;
  /** 16 bytes made from the call's id, so the same call makes the same object. */
  readonly idem: Uint8Array;
  /** The host's id. */
  readonly connection: string;
}

/** What checking an approval came to: its id, or the crypto core's code. */
export type ApprovalChecked = { readonly ok: true; readonly id: Uint8Array } | { readonly ok: false; readonly code: string };

/**
 * A device's signature on a send or a delete through its host (the client protocol, rules 975 to 977; crypto objects rules 242 and 243), as the
 * object holding the keys gives it: the object built, the approval checked with the crypto core, and its use recorded durably. None of it logs.
 */
export interface HostSigning {
  /** Whether every send or delete must be signed: where a proof is required (rule 973). */
  required(): boolean;
  /** The action object's bytes, or undefined when the core refuses it. No key is used. */
  action(action: HostAction): Uint8Array | undefined;
  /** Checks an approval of `action` signed on `device`, the device the host's link is proved by (operation `verify_host_approval`). */
  check(input: {
    readonly approval: Uint8Array;
    readonly action: Uint8Array;
    readonly kind: ActionKind;
    readonly host: string;
    readonly device: Uint8Array;
    readonly run: string;
  }): Promise<ApprovalChecked>;
  /** Records one use of the approval in durable storage, confirmed, before anything acts on it (crypto objects rule 79). */
  recordUse(approval: Uint8Array): Promise<void>;
}

/** What went wrong for the model to read, in the words of the kind of host it is. */
export type HostsErrorKind = "not_connected" | "chosen_offline" | "several" | "unreachable" | "calls_per_work" | "calls_per_minute" | "waiting" | "works";

/**
 * What makes one kind of host what it is: the ops it serves and how their answers read, where its records are kept, and the words the model
 * reads. The person's Macs are `MAC_HOSTS`; the browser box is `BOX_HOSTS`.
 */
export interface HostsPolicy {
  /** Put before every storage key, so a second instance keeps records of its own: none for the Macs. */
  readonly keyPrefix: string;
  /** An op's class, or undefined for an op this kind of host doesn't define. */
  classify(op: string): { readonly class: string; readonly floor?: string; readonly personOnly?: true } | undefined;
  checkArgs(op: string, args: { readonly [name: string]: HostArg }): boolean;
  /** A call's budget before the slice it runs in lowers it. */
  budgetMs(op: string, args: Readonly<Record<string, unknown>>, origin: Origin): number | undefined;
  /** What a result tells the caller, by its op's class and whether its floor is Ask (only the person's yes lets such an op run). */
  answer(frame: HostResultFrame, opClass: string, asks: boolean): HostAnswer;
  /** What a call tells the caller once the server stopped waiting for its result (rule 82). */
  readonly expired: HostAnswer;
  /** An op's base budget, with no Ask allowance: a commit's (rule 976). Absent for a kind of host that is never sent one. */
  readonly baseBudgetMs?: (op: string) => number | undefined;
  /** A call out as the host's connection dropped is sent again, with its id, once the host is back: never to a Mac (rule 80). */
  readonly resend: boolean;
  /** The codes a log may name; any other is logged as `other`. */
  readonly codes: ReadonlySet<string>;
  encode(frame: HostCallFrame | HostCancelFrame): string;
  /** The app a call works in, as `hosts` and `step.app` name it. */
  app(op: string, args: { readonly [name: string]: HostArg }): string | undefined;
  /** The error of `kind`, worded for the person's `computer` where the policy's words name one. */
  error(kind: HostsErrorKind, computer?: ComputerWord): CommandError;
  /** The most calls one work makes, and a host takes a minute: none when absent (a person's Mac is not paced). */
  readonly maxCallsPerWork?: number;
  readonly maxCallsPerMinute?: number;
  /** The line an op goes in beside the host's own, one at a time among its calls and waiting for no other line's; the Macs have only the program's. */
  readonly line?: (op: string) => string | undefined;
  /**
   * The line a call goes in of its own, instead of `line`, on a connection whose host lists `op`: calls that name different lines run at once. A host that does not list `op`
   * keeps the call in `line`, one at a time.
   */
  readonly besideLine?: { readonly op: string; readonly of: (op: string, args: Readonly<Record<string, unknown>>) => string | undefined };
  /** The ops of the line that only a connection that says `stillLine` runs there: to any other they go in the host's own line, as they did before. */
  readonly stillLineOps?: ReadonlySet<string>;
  /**
   * The line a call of the host's own line goes in on a connection that says `windowLines`, by the window it works in: a call of another window waits for
   * none of this one's. Undefined for a call that runs alone, which goes in the host's own line as before.
   */
  readonly windowLine?: (op: string, args: Readonly<Record<string, unknown>>) => string | undefined;
}

/** Whether `work` may be placed a person-only op: a device's own frame any, lab's typed words (`Work.typesWords`) `code_session_type` alone. */
function placesPersonOnly(work: Work, op: string): boolean {
  return work.person === true || (work.typesWords === true && op === "code_session_type");
}

/** A turn or a run, as its calls name it. */
export interface Work {
  /** The turn's or run's id, `host_call.work`. */
  readonly id: string;
  /** What started it: the conversation (`turn`), or a task the person started (`task`). */
  readonly origin: Origin;
  /**
   * The work is a frame the person sent from a full device and nothing a model chose: set by the one place that turns such a frame into a call
   * (Remote's `remote_setup`), never by a turn, a task, a routine or a command. An op the table marks `personOnly` is placed for no other work, whatever
   * its origin says (the device-host spec, rule 8): a host cannot tell the two apart, both arrive as `turn`.
   */
  readonly person?: true;
  /**
   * Lab only (a mode with no gates, which production never runs): your Sylo's own words to a session of the person's go as `code_session_type`, so a session that
   * does not ask before it acts takes them. Set by Remote for that one op of a command's send, and lifts `personOnly` for `code_session_type` alone.
   */
  readonly typesWords?: true;
  /**
   * The work is a timer's own look (a watcher reading a page or the tabs every second or so for as long as the person holds a browser), not a step anyone took: a
   * call of it that is done is not logged, since each would push a step that mattered out of the 500 entries your Sylo's record keeps. One that is refused or fails still is.
   */
  readonly reading?: true;
  /** When the alarm slice it runs in ends, while one drives it. */
  sliceEndsAt(): number | undefined;
  /** A call it made waits on the person's answer on a host, or the last such call stopped waiting. */
  asking(asking: boolean): void;
  /** From a run: it waits, once its step ends, until a host it may call connects or `until` passes. A turn can't wait. */
  readonly waitForHost?: (until: number) => Promise<void>;
  /** For a browser call: the browser it goes to, the cloud box or the person's own Chrome (the commands spec, rule 140); absent is the cloud box. */
  readonly where?: "cloud" | "chrome";
}

interface Link {
  readonly hostId: string;
  readonly platform: ListedHost["platform"];
  /** base64url of the SHA-256 of the host's secret. */
  readonly secretHash: string;
  readonly linkedAt: number;
  /** The opaque id the host last gave for the computer it runs on (rule 825): content-free, so it stays across the host's connections and listings. */
  readonly machine?: string;
  /** When it last went offline. */
  readonly offlineSince?: number;
  /** It said it was going to sleep before its connection closed (device-host change `host-readiness`); gone with its next `host_hello`. Content-free. */
  readonly away?: "asleep";
  /** A client paused it while it was offline: it's told as it next connects (rule 85). */
  readonly pause?: true;
  /** The device its first proof named, base64url, once a proof was taken: the link is proved from then on (rule 972). Content-free. */
  readonly device?: string;
  /** The `at` of the latest proof taken from it, which a later one must pass (crypto objects rule 241). */
  readonly provedAt?: number;
}

interface Online {
  readonly state: HostState;
  readonly ops: ReadonlySet<string>;
  readonly since: number;
  readonly label: string | undefined;
  /** The app of the call it carries out, as `hosts` names it. */
  readonly acting: string | undefined;
  /** Its connection is proved and speaks `HOST_PROOF_MINOR` or more: its sends and deletes go as a prepare and a commit (rule 975). */
  readonly signs?: boolean;
  readonly lines?: boolean;
  readonly remote?: RemoteReadiness;
  readonly away?: "asleep";
}

type Settled = { readonly answer: HostAnswer; readonly result: string } | { readonly error: unknown; readonly result: string };

/** What a log of a call holds: how it went, and counts and durations. */
interface CallLog {
  readonly result: string;
  /** For a signed send or delete, how far it went: its `prepare`, or its `commit` (rules 975 and 976). */
  readonly step?: string;
  readonly code?: string;
  readonly grant?: string;
  readonly chars?: number;
  readonly waited_ms?: number;
  readonly duration_ms?: number;
}

interface Pending {
  /** The id the call is on the wire with; a look cut by a dropped connection is sent once more under a new one (`replay`). */
  callId: string;
  readonly hostId: string;
  readonly op: string;
  readonly opClass: string;
  /** Whether the op's floor is Ask, so only a yes in the Ask lets it run. */
  readonly asks: boolean;
  readonly args: Record<string, CallArg>;
  readonly app: string | undefined;
  readonly work: Work;
  readonly signal: AbortSignal;
  /** The caller's word that the call went out. */
  readonly sent: (() => void) | undefined;
  readonly madeAt: number;
  readonly answered: Promise<HostAnswer>;
  /** The host's line it waits in: "" for the host's own, else the policy's name for it. */
  readonly line: string;
  /** The window line it waits in on a connection that runs windows' lines at once (`HostsPolicy.windowLine`), when it has one. */
  readonly windowLine: string | undefined;
  /** The line it waits in on a host that lists the policy's `besideLine.op`, when it has one. */
  readonly besideLine: string | undefined;
  /** The id on the wire now: the call's own, then its commit's (rule 976). */
  wireId: string;
  /** One call; or a prepare, its approval being checked, then its commit (rules 975 and 976). */
  step: "single" | "prepare" | "checking" | "commit";
  /** A prepare's action object, as sent. */
  readonly action: Uint8Array | undefined;
  sentAt: number | undefined;
  /** Sent on a connection that has since closed and not sent again: it is still awaited (rule 81) but no longer holds its host's line (rule 80). */
  orphaned: boolean;
  /** Ended as one that may have run when its host's connection next opens, rather than waited for to its budget (`CallOnOptions.untilReconnect`). */
  readonly untilReconnect: boolean;
  /** A look that went out on a connection that dropped has been sent once more, on the next: never a second time. */
  replayed: boolean;
  /** Ends a call out as its host's connection dropped if the host is not back by then (`DROP_BOUND_MS`). */
  away: unknown;
  /** The budget it was sent with, which a resend's is what's left of. */
  budgetMs: number;
  asking: boolean;
  timer: unknown;
  settle(settled: Settled): void;
}

/** What `Hosts.callOn` takes beyond a command's call options. */
/** The ops that read or act in a Mac's window: while one command holds that window (`HostCallOptions.alone`), no other command's go. */
const WINDOW_OPS: ReadonlySet<string> = new Set(["look", "click", "type", "key", "scroll", "menu", "open"]);

/** A window held longer than this has outlived any command's own bound (30 s for the longest, `sylo mac do`) by far: it lapses, so a hold never outlasts its command. */
const ALONE_MOST_MS = 5 * 60_000;

/** What a window op answers while another command holds that Mac's window: nothing was done. */
const WINDOW_HELD: ModelError = Object.freeze({
  code: "unavailable",
  message: "Another sylo mac command is still working in a window on that Mac, so this was NOT run: it would act or look between its steps.",
  hint: "If you ran that command, its result comes back here when it ends: wait for it. Otherwise try again in a few seconds. Then look at the window and go on.",
});

export interface CallOnOptions extends HostCallOptions {
  /**
   * The call's answer comes only on the connection it went out on. When that connection is gone and the host connects again (a policy that does not send it again),
   * the call ends at once as one that may have run, and a result it sends later is dropped (client protocol, rule 81). Set by a caller that can settle the call afterwards
   * from a record the host keeps by key; a call without it is waited for to its budget.
   */
  readonly untilReconnect?: true;
  /**
   * A later part of a file or picture. Nothing is counted for a Mac any more, so it changes nothing; callers that still say it (`remote.ts`) keep compiling until that
   * file drops it.
   */
  readonly continues?: true;
}

/** A result without the grant its op needs, or a cancel the server never asked for, is taken as a call that may have run (rule 86). */
export const MAY_HAVE_RUN: HostAnswer = Object.freeze({ outcome: "failed", code: "failed" });

/**
 * The person's hosts and the calls to them. Links, the hosts unlinked, and each live work's chosen Mac and count of calls are kept in storage, all
 * of it content-free; a host's label stays with its connection. A call goes to the host its work chose, or with no choice the only one online,
 * never another (rule 80); each host gets one at a time, in the order they were made (the box one at a time in each of its lines, its rule 17);
 * the server waits for its result until 5 seconds past its budget (rule 82).
 */
export class Hosts {
  readonly #host: HostsHost;
  readonly #policy: HostsPolicy;
  readonly #online = new Map<string, Online>();
  readonly #queues = new Map<string, Pending[]>();
  /**
   * The hosts whose connection runs the policy's lines beside each other; any other runs every call in one line, in order. Kept in memory only:
   * a host the object wakes without hearing a hello from gets one line until its next, the safe way.
   */
  readonly #lined = new Set<string>();
  /** The hosts whose connection also runs the ops of `HostsPolicy.stillLineOps` in the line beside its own: in memory only, as `#lined` is. */
  readonly #stillLined = new Set<string>();
  /** The hosts whose connection runs the calls of `HostsPolicy.windowLine` of different windows at once: in memory only, as `#lined` is. */
  readonly #windowLined = new Set<string>();
  readonly #calls = new Map<string, Pending>();
  /** The calls whose commit went out, by the commit's id (rule 976). */
  readonly #commits = new Map<string, Pending>();
  /** The name each linked host went by last, as `use` matches it: kept while it's away too, in memory only, so lost as your Sylo restarts. */
  readonly #names = new Map<string, string>();
  /** The same names as the hosts gave them, so one that is away can still be named to the person: memory only, like `#names`. */
  readonly #labels = new Map<string, string>();
  /**
   * Each linked host's platform, as the links last read or written say (`#links`, `#putLinks`): the words for a computer are taken from here, so they read
   * nothing. A link keeps its platform for as long as it stands.
   */
  readonly #platforms = new Map<string, ListedHost["platform"]>();
  readonly #recent = new Map<string, number[]>();
  /** The calls each work has made, for a policy that caps them: in memory only. */
  readonly #made = new Map<string, number>();
  readonly #asking = new Map<string, number>();
  /** The paired browsers whose connections are open: listed as online, but never given a call, for they carry the browser box's frames, not a device host's. */
  readonly #browsers = new Map<string, { readonly label: string | undefined; readonly since: number }>();
  /** Cancels sent to a host since its latest `host_hello`, or that couldn't be: sent again after its next, so it withdraws an Ask it still shows. */
  readonly #cancels = new Map<string, HostCancelFrame[]>();
  /** Results dropped since the last line logged of them, and when that was: one line a minute at most (`DROPPED_LOG_MS`). */
  #dropped = { count: 0, loggedAt: Number.NEGATIVE_INFINITY };

  /** `connected` are the hosts whose connections are open, as the object finds them when it wakes: one no longer linked is closed. */
  constructor(host: HostsHost, connected: readonly ConnectedHost[] = [], policy: HostsPolicy = MAC_HOSTS) {
    this.#host = host;
    this.#policy = policy;
    const linked = new Set(this.#links().map((link) => link.hostId));
    for (const { hostId, state, ops, since, label, lines, remote, away } of connected) {
      if (linked.has(hostId)) {
        this.#online.set(hostId, {
          state,
          ops: this.#knownOps(ops),
          since,
          label,
          acting: undefined,
          ...(lines === true ? { lines: true } : {}),
          ...readinessMembers({ remote, away }),
        });
        if (lines === true) {
          this.#lined.add(hostId);
        }
        if (label !== undefined) {
          this.#names.set(hostId, nameKey(label));
          this.#labels.set(hostId, label);
        }
      } else {
        host.close(hostId, closeCodes.policy);
      }
    }
  }

  /**
   * Whether a `host_hello`'s identity passes (rule 78). The first naming an id never linked links it, trusted on first use, unless 8 are linked
   * or 4096 unlinked ids are kept; a linked id needs its secret; an unlinked one never passes again. One that doesn't is closed with 1008 by the
   * caller. A link keeps its platform: an id linked as one platform never passes as another. `firstUse: false` takes only hosts already linked,
   * for a platform whose links come from somewhere else (a pairing), never by trust.
   */
  async admit(hostId: string, secret: string, platform: ListedHost["platform"], options: { readonly firstUse?: boolean } = {}): Promise<boolean> {
    const secretHash = encodeBase64url(await this.#host.sha256(new TextEncoder().encode(secret)));
    // Read after the hash, so nothing linked meanwhile is missed.
    const links = this.#links();
    const link = links.find((each) => each.hostId === hostId);
    if (this.#isUnlinked(hostId)) {
      this.#host.log("host.link", { result: "refused", reason: "unlinked" });
      return false;
    }
    if (link !== undefined) {
      if (link.platform !== platform) {
        this.#host.log("host.link", { result: "refused", reason: "platform" });
        return false;
      }
      const same = sameText(link.secretHash, secretHash);
      if (!same) {
        this.#host.log("host.link", { result: "refused", reason: "secret" });
      }
      return same;
    }
    if (options.firstUse === false) {
      this.#host.log("host.link", { result: "refused", reason: "not_paired" });
      return false;
    }
    if (links.length >= MAX_HOSTS) {
      this.#host.log("host.link", { result: "refused", reason: "full" });
      return false;
    }
    // Letting the oldest unlinked id go would let that host link again by trust, so a full list takes no new host.
    if (this.#unlinkedCount() >= MAX_UNLINKED_HOSTS) {
      this.#host.log("host.link", { result: "refused", reason: "unlinked_full" });
      return false;
    }
    this.#putLinks([...links, { hostId, platform, secretHash, linkedAt: this.#host.now() }]);
    this.#host.log("host.link", { result: "linked", hosts: links.length + 1 });
    return true;
  }

  /**
   * A host whose identity a proof settled already, such as a paired Chrome extension's grant: it links with no secret, and the word kept in place
   * of a secret's hash is not a hash, so no secret can ever pass for it at `admit`. Linked once, under the same limits as `admit`; one unlinked never passes again. True when the host is linked afterwards.
   */
  admitProven(hostId: string, platform: ListedHost["platform"]): boolean {
    const links = this.#links();
    if (this.#isUnlinked(hostId)) {
      this.#host.log("host.link", { result: "refused", reason: "unlinked" });
      return false;
    }
    const existing = links.find((each) => each.hostId === hostId);
    if (existing !== undefined) {
      // Only a link this proof path made: a link of any other platform or one a secret made under this id (trust on first use, before the
      // proof) is not the proven host's, and admits nothing.
      const own = existing.platform === platform && existing.secretHash === PROVEN;
      if (!own) {
        this.#host.log("host.link", { result: "refused", reason: "platform" });
      }
      return own;
    }
    if (links.length >= MAX_HOSTS) {
      this.#host.log("host.link", { result: "refused", reason: "full" });
      return false;
    }
    if (this.#unlinkedCount() >= MAX_UNLINKED_HOSTS) {
      this.#host.log("host.link", { result: "refused", reason: "unlinked_full" });
      return false;
    }
    this.#putLinks([...links, { hostId, platform, secretHash: PROVEN, linkedAt: this.#host.now() }]);
    this.#host.log("host.link", { result: "linked", hosts: links.length + 1 });
    return true;
  }

  /**
   * What a host's link keeps of the proofs taken from it (crypto objects rule 241): the device the first named and the `at` of the latest, both
   * null for a link never proved, or no link.
   */
  proofOf(hostId: string): { readonly device: Uint8Array | null; readonly last: number | null } {
    const link = this.#link(hostId);
    const device = link?.device === undefined ? undefined : decodeBase64url(link.device);
    return { device: device ?? null, last: link?.provedAt ?? null };
  }

  /** Whether a host's link is proved, so every later `host_hello` naming it must carry a proof of its device (rule 972). */
  proved(hostId: string): boolean {
    return this.#link(hostId)?.device !== undefined;
  }

  /** Keeps with a linked host the device its proof named and that proof's `at` (rule 972): content-free. The device never changes once kept. */
  keepProof(hostId: string, device: Uint8Array, at: number): void {
    const link = this.#link(hostId);
    if (link === undefined) {
      return;
    }
    const named = encodeBase64url(device);
    if (link.device !== undefined && link.device !== named) {
      throw new Error("a proved link's device never changes");
    }
    this.#putLink({ ...link, device: named, provedAt: at });
  }

  /**
   * The devices the newest head lists, base64url: every host proved by another device is unlinked as `forget_host` unlinks one, so it comes back
   * only as a new link on a device the bundle lists (rule 974). How many were unlinked.
   */
  keepDevices(listed: ReadonlySet<string>): number {
    const removed = this.#links().filter((link) => link.device !== undefined && !listed.has(link.device));
    for (const link of removed) {
      this.unlink(link.hostId, "removed");
    }
    return removed.length;
  }

  /**
   * A rotation's pin (crypto objects spec, rules 52 and 341): every link ends as a removed device's does, whichever device it names and
   * whether a proof ever named one; a link made on trust alone has no device to be kept by. With `leave`, all but the links of that
   * platform, which end with their own grants. How many were unlinked.
   */
  unlinkAll(leave?: ListedHost["platform"]): number {
    const ended = this.#links().filter((link) => link.platform !== leave);
    for (const link of ended) {
      this.unlink(link.hostId, "removed");
    }
    return ended.length;
  }

  /**
   * A paired browser's connection passed admission: `hosts` lists it online with its label. It takes no call from here, whatever its state: only a
   * device host that said `host_hello` is online for the calls of `sylo mac`.
   */
  browserConnected(hostId: string, label: string | undefined, options: { readonly since?: number; readonly machine?: string | undefined } = {}): void {
    if (this.#link(hostId)?.platform !== "chrome") {
      return;
    }
    this.#keepMachine(hostId, options.machine);
    this.#browsers.set(hostId, { label, since: options.since ?? this.#host.now() });
    this.#host.changed();
  }

  /** A paired browser's connection is gone: it is offline from here. */
  browserClosed(hostId: string): void {
    if (!this.#browsers.delete(hostId)) {
      return;
    }
    const link = this.#link(hostId);
    if (link !== undefined) {
      this.#putLink({ ...link, offlineSince: this.#host.now() });
    }
    this.#host.changed();
  }

  /** Which of the lines this connection runs beside each other, as its hello says (in memory only; `lines` is also kept with the connection, see `detailsOf`). */
  #keepLines(hostId: string, said: HostHelloSaid): void {
    for (const [held, on] of [
      [this.#lined, said.lines],
      [this.#stillLined, said.stillLine],
      [this.#windowLined, said.windowLines],
    ] as const) {
      if (on === true) {
        held.add(hostId);
      } else {
        held.delete(hostId);
      }
    }
  }

  /**
   * A host's `host_hello` passed and its connection is open: it's online, a pause kept for it goes first, then the calls waiting for it. The
   * box's connection opens this way too once its `hello` names the start, though no link stands for it.
   */
  connected(hostId: string, said: HostHelloSaid): void {
    this.#keepMachine(hostId, said.machine);
    this.#keepLines(hostId, said);
    // A call it was carrying out as its last connection dropped may still be going, one in each line at most.
    const outs = (this.#queues.get(hostId) ?? []).filter((pending) => pending.sentAt !== undefined);
    const reconnected = this.#orphan(outs);
    const acting = outs.find((pending) => !pending.orphaned && this.#lineOf(pending) === "")?.app;
    const online: Online = {
      state: said.state,
      ops: this.#knownOps(said.ops),
      since: this.#host.now(),
      label: said.label,
      acting,
      ...(said.signs === true ? { signs: true } : {}),
      ...(said.lines === true ? { lines: true } : {}),
    };
    this.#online.set(hostId, online);
    this.#names.set(hostId, nameKey(said.label));
    this.#labels.set(hostId, said.label);
    this.#host.remember(hostId, detailsOf(online));
    this.#awake(hostId);
    if (this.#link(hostId)?.pause === true && !this.#pauseTaken(hostId, said.state)) {
      this.#host.send(hostId, encodeToHostFrame({ type: "host_pause" }));
    }
    for (const cancel of this.#cancels.get(hostId) ?? []) {
      this.#host.send(hostId, encodeToHostFrame(cancel));
    }
    this.#cancels.delete(hostId);
    if (this.#policy.resend) {
      for (const out of outs) {
        this.#resend(hostId, out);
      }
    }
    this.#host.log("host.link", { result: "connected", state: said.state, ops: online.ops.size });
    for (const out of outs) {
      clearTimeout(out.away);
      out.away = undefined;
    }
    if (!this.#policy.resend) {
      for (const out of outs) {
        this.#replay(out);
      }
    }
    // A call marked to end here went out on the connection that dropped: what it asked may have been done, and its answer will not come on this one.
    for (const out of reconnected) {
      this.#finish(out, { answer: MAY_HAVE_RUN, result: "reconnected" });
    }
    this.#dispatch(hostId);
    this.#host.changed();
    this.#host.connected();
  }

  /**
   * The calls out as a host's connection dropped, when it connects again. A host that doesn't take them again (`resend: false`) has an empty call line of its own after a
   * restart: each call is still awaited, but no longer holds the line. Those marked to end here are returned.
   */
  #orphan(outs: readonly Pending[]): Pending[] {
    if (this.#policy.resend) {
      return [];
    }
    for (const out of outs) {
      out.orphaned = true;
    }
    return outs.filter((out) => out.untilReconnect);
  }

  /**
   * A look (a read that changes nothing) that went out on the connection that dropped may never have reached the Mac, so it is sent once more on the next under a
   * new id, and the old id's late result is dropped (rule 81). Anything that could change something is never sent again: it keeps waiting for its kept result.
   */
  #replay(out: Pending): void {
    if (out.opClass !== "see" || out.step !== "single" || out.replayed || out.untilReconnect || this.#calls.get(out.callId) !== out) {
      return;
    }
    this.#calls.delete(out.callId);
    clearTimeout(out.timer);
    if (out.asking) {
      out.asking = false;
      this.#askingChanged(out.work, -1);
    }
    out.callId = encodeBase64url(this.#host.randomBytes(16));
    out.wireId = out.callId;
    out.sentAt = undefined;
    out.orphaned = false;
    out.replayed = true;
    this.#calls.set(out.callId, out);
    this.#host.log("host.call", { result: "replayed", op: out.op });
  }

  /** A call out as its host's connection closed: a keyed send or check ends at once, as one that may have run, since the computer answers a check from its record of the key; any other waits for the Mac. */
  #linkClosedOn(pending: Pending): void {
    if (pending.sentAt === undefined) {
      return;
    }
    if (KEYED_WORDS_OPS.has(pending.op) && typeof pending.args.key === "string") {
      this.#finish(pending, { answer: MAY_HAVE_RUN, result: "dropped" });
    } else if (pending.away === undefined) {
      pending.away = setTimeout(() => this.#awayEnd(pending), DROP_BOUND_MS);
    }
  }

  /** The Mac is not back within `DROP_BOUND_MS` of its connection closing: a look is told no Mac is connected, and anything else may have run (it is cancelled when the Mac is back). */
  #awayEnd(pending: Pending): void {
    pending.away = undefined;
    if (this.#calls.get(pending.callId) !== pending || pending.sentAt === undefined) {
      return;
    }
    if (pending.opClass === "see" && pending.step === "single") {
      this.#cancel(pending, "stopped");
      this.#finish(pending, { error: this.#error("not_connected", pending.hostId), result: "away" });
    } else {
      this.#cancel(pending, "budget");
      this.#finish(pending, { answer: MAY_HAVE_RUN, result: "away" });
    }
  }

  /** A host connected again: the word that it went to sleep goes from its link. */
  #awake(hostId: string): void {
    const link = this.#link(hostId);
    if (link?.away !== undefined) {
      const { away: _, ...rest } = link;
      this.#putLink(rest);
    }
  }

  /** `host_status`: its state, and its ops and label when given. A host the object woke without hearing from is online again from here. */
  status(hostId: string, said: HostSaid): void {
    const before = this.#online.get(hostId);
    const remote = said.remote ?? before?.remote;
    const online: Online = {
      state: said.state,
      ops: said.ops === undefined ? (before?.ops ?? new Set()) : this.#knownOps(said.ops),
      since: before !== undefined && before.state === said.state ? before.since : this.#host.now(),
      label: said.label ?? before?.label,
      acting: before?.acting,
      ...(before?.signs === true ? { signs: true } : {}),
      ...(before?.lines === true ? { lines: true } : {}),
      ...readinessMembers({ remote, away: said.away }),
    };
    this.#online.set(hostId, online);
    if (said.label !== undefined) {
      this.#names.set(hostId, nameKey(said.label));
      this.#labels.set(hostId, said.label);
    }
    this.#host.remember(hostId, detailsOf(online));
    this.#pauseTaken(hostId, said.state);
    if (before === undefined) {
      this.#dispatch(hostId);
      this.#host.connected();
    }
    if (
      before?.state !== online.state ||
      before.label !== online.label ||
      before.since !== online.since ||
      before.away !== online.away ||
      before.remote?.state !== online.remote?.state ||
      before.remote?.until !== online.remote?.until
    ) {
      this.#host.changed();
    }
  }

  /** The host's connection closed: it's offline. A call it carries out is still waited for, as it may answer on its next connection (rule 81). */
  closed(hostId: string): void {
    const went = this.#online.get(hostId);
    if (!this.#online.delete(hostId)) {
      return;
    }
    const link = this.#link(hostId);
    if (link !== undefined) {
      // `away` stays with the link as the content-free word that this computer went to sleep; `remote` goes with the connection.
      const { away: _, ...rest } = link;
      this.#putLink({ ...rest, offlineSince: this.#host.now(), ...(went?.away === undefined ? {} : { away: went.away }) });
    }
    this.#failWaiting(hostId);
    if (!this.#policy.resend) {
      for (const pending of [...(this.#queues.get(hostId) ?? [])]) {
        this.#linkClosedOn(pending);
      }
    }
    this.#host.log("host.link", { result: "disconnected" });
    this.#host.changed();
  }

  /**
   * `host_leave` from the host, or `forget_host` from a client: the host is unlinked (rule 78). Its secret goes, its id is kept so it's refused
   * from now on, and its connection is closed. A call it carried out counts as one that may have run. False when it wasn't linked.
   */
  unlink(hostId: string, by: "host" | "client" | "removed"): boolean {
    const links = this.#links();
    if (!links.some((link) => link.hostId === hostId)) {
      return false;
    }
    this.#putLinks(links.filter((link) => link.hostId !== hostId));
    // Never more than 4096 and the 8 linked once full, as no host links then.
    if (!this.#isUnlinked(hostId)) {
      this.#host.kv.put(this.#key(`${UNLINKED_PREFIX}${hostId}`), true);
      this.#host.kv.put(this.#key(UNLINKED_COUNT_KEY), this.#unlinkedCount() + 1);
    }
    this.#online.delete(hostId);
    this.#browsers.delete(hostId);
    this.#names.delete(hostId);
    this.#labels.delete(hostId);
    this.#cancels.delete(hostId);
    this.#recent.delete(hostId);
    this.#host.unlinked?.(hostId, by);
    // A host whose device was removed is refused, as one whose identity no longer passes (rule 974); one unlinked by a person is closed as done.
    this.#host.close(hostId, by === "removed" ? closeCodes.policy : closeCodes.normal);
    for (const pending of [...(this.#queues.get(hostId) ?? [])]) {
      this.#finish(
        pending,
        pending.sentAt === undefined
          ? { error: this.#error("not_connected", pending.hostId), result: "not_connected" }
          : { answer: MAY_HAVE_RUN, result: "unlinked" },
      );
    }
    this.#host.log("host.link", { result: "unlinked", by });
    this.#host.changed();
    return true;
  }

  /**
   * `pause_host` (rule 85): sent to the host at once, and kept until it says it's paused, so it's sent again after its next `host_hello`: a
   * pause sent on a connection that dropped without a close yet would otherwise be lost. Kept even for a host your Sylo believes paused, as
   * what it believes may be stale. A host that isn't linked is left alone.
   */
  pause(hostId: string): void {
    const link = this.#link(hostId);
    if (link === undefined) {
      return;
    }
    const online = this.#online.get(hostId);
    if (link.pause !== true) {
      this.#putLink({ ...link, pause: true });
    }
    const sent = online !== undefined && this.#host.send(hostId, encodeToHostFrame({ type: "host_pause" }));
    this.#host.log("host.link", { result: sent ? "paused" : "pause_kept" });
  }

  /** `host_event`: an Ask for one of the host's calls opened or closed (rule 83). Any other is dropped. */
  event(hostId: string, frame: HostEventFrame): void {
    const pending = this.#onWire(frame.callId);
    if (pending === undefined || pending.hostId !== hostId || pending.sentAt === undefined) {
      return;
    }
    const asking = frame.event === "asking";
    if (pending.asking !== asking) {
      pending.asking = asking;
      this.#askingChanged(pending.work, asking ? 1 : -1);
    }
  }

  /** `host_result`: the first for a call the server waits on, from the host it went to, answers it; any other is dropped (rule 81). */
  result(hostId: string, frame: HostResultFrame): void {
    const pending = this.#onWire(frame.callId);
    // A prepare's `approved` sent again after a reconnect, once its check began, finds the call past it and is dropped (rule 976).
    if (pending === undefined || pending.hostId !== hostId || pending.sentAt === undefined || pending.step === "checking") {
      this.#droppedResult();
      return;
    }
    if (pending.step === "prepare" && frame.outcome === "approved" && frame.approval !== undefined) {
      pending.step = "checking";
      void this.#approved(pending, frame.approval);
      return;
    }
    // `approved` answers a prepare alone, and a prepare is never `done`; where signing holds, a send or a delete in one call never counts (rule 977).
    const unsigned = frame.outcome === "approved" || (frame.outcome === "done" && (pending.step === "prepare" || this.#mustSign(pending)));
    if (unsigned) {
      this.#finish(pending, { answer: MAY_HAVE_RUN, result: "unsigned" });
      return;
    }
    const answer = this.#policy.answer(frame, pending.opClass, pending.asks);
    this.#finish(pending, {
      answer,
      result: answer === MAY_HAVE_RUN && frame.outcome === "done" ? "ungranted" : answer.outcome,
    });
  }

  /** The call a frame's `callId` names: the call's own id, or its commit's. */
  #onWire(callId: string): Pending | undefined {
    const pending = this.#calls.get(callId) ?? this.#commits.get(callId);
    return pending?.wireId === callId ? pending : undefined;
  }

  /** Whether a call of this step may only be carried out signed: a send or a delete in one call where signing is required (rule 977). */
  #mustSign(pending: Pending): boolean {
    return pending.step === "single" && SIGNED_OPS.has(pending.op) && this.#host.signing?.required() === true;
  }

  /**
   * A prepare's approval (rule 976): checked with the crypto core against the object sent and the device the host's link is proved by, its use
   * recorded and confirmed, and only then the commit sent, ahead of the calls waiting. A call settled meanwhile (stopped, out of time, unlinked)
   * gets no commit, whatever the check said.
   */
  async #approved(pending: Pending, text: string): Promise<void> {
    const signing = this.#host.signing;
    const device = this.#link(pending.hostId)?.device;
    const kind = actionMembers(pending.op, pending.args)?.kind;
    let checked: ApprovalChecked = { ok: false, code: "wrong_action" };
    const approval = decodeBase64url(text);
    const proved = device === undefined ? undefined : decodeBase64url(device);
    try {
      if (signing !== undefined && approval !== undefined && proved !== undefined && kind !== undefined && pending.action !== undefined) {
        checked = await signing.check({ approval, action: pending.action, kind, host: pending.hostId, device: proved, run: pending.work.id });
      }
      if (this.#calls.get(pending.callId) !== pending) {
        return;
      }
      if (!checked.ok) {
        this.#host.log("host.call", { result: "approval_refused", reason: approvalCode(checked.code) });
        this.#finish(pending, { answer: { outcome: "refused", code: approvalCode(checked.code) }, result: "approval_refused" });
        return;
      }
      await signing?.recordUse(checked.id);
    } catch (error) {
      if (this.#calls.get(pending.callId) === pending) {
        this.#finish(pending, { error, result: "approval_failed" });
      }
      return;
    }
    if (this.#calls.get(pending.callId) !== pending) {
      // Used, and nothing sent: the host lets its approval go unused (the device-host spec, rule 94).
      return;
    }
    this.#commit(pending, checked.id);
  }

  /** Sends a checked prepare's commit, a call of its own (rule 976): the op's base budget, the approval's id, and its own timer. */
  #commit(pending: Pending, approval: Uint8Array): void {
    clearTimeout(pending.timer);
    const commitId = encodeBase64url(this.#host.randomBytes(16));
    const base = this.#policy.baseBudgetMs?.(pending.op) ?? 0;
    const endsAt = pending.work.sliceEndsAt();
    const budgetMs = endsAt === undefined ? base : Math.min(base, Math.floor(endsAt - SLICE_ROOM_MS - this.#host.now()));
    pending.step = "commit";
    pending.wireId = commitId;
    this.#commits.set(commitId, pending);
    if (budgetMs < MIN_BUDGET_MS) {
      this.#finish(pending, { answer: { outcome: "refused", code: "budget" }, result: "refused" });
      return;
    }
    const frame: HostCallFrame = {
      type: "host_call",
      callId: commitId,
      op: pending.op,
      args: pending.args,
      budgetMs,
      origin: pending.work.origin,
      work: pending.work.id,
      commit: encodeBase64url(approval),
    };
    if (!this.#host.send(pending.hostId, this.#policy.encode(frame))) {
      this.#finish(pending, { error: this.#error("not_connected", pending.hostId), result: "not_connected" });
      return;
    }
    pending.sentAt = this.#host.now();
    pending.budgetMs = budgetMs;
    pending.timer = setTimeout(() => this.#expire(pending), budgetMs + BUDGET_GRACE_MS);
  }

  /**
   * A result nobody waits for: the box sends every result it keeps again on each new connection (the browser-box spec, rule 19), which a
   * connection that keeps being replaced turns into hundreds a second. Counted, and logged with the count once a minute at most.
   */
  #droppedResult(): void {
    const now = this.#host.now();
    this.#dropped.count += 1;
    if (now - this.#dropped.loggedAt >= DROPPED_LOG_MS) {
      this.#host.log("host.call", { result: "dropped", count: this.#dropped.count });
      this.#dropped = { count: 0, loggedAt: now };
    }
  }

  /** Every linked host, as `hosts` lists them (rule 79): the oldest link first. */
  listed(): ListedHost[] {
    return this.#links().map((link) => {
      const online = this.#online.get(link.hostId);
      const base = { hostId: link.hostId, platform: link.platform, linkedAt: link.linkedAt, ...(link.machine === undefined ? {} : { machine: link.machine }) };
      const browser = this.#browsers.get(link.hostId);
      if (browser !== undefined) {
        return { ...base, state: "ready", since: browser.since, ...(browser.label === undefined ? {} : { label: browser.label }) };
      }
      if (online === undefined) {
        return { ...base, state: "offline", since: link.offlineSince ?? link.linkedAt, ...readinessMembers({ away: link.away }) };
      }
      return { ...base, state: online.state, since: online.since, ...onlineMembers(online) };
    });
  }

  /** A turn or run ended, so it calls no host again: its choice of a Mac and its count of calls go. */
  ended(workId: string): void {
    this.#keepWorks((each) => each !== workId);
  }

  /**
   * The turn and runs that haven't ended, as your Sylo reads them when it starts: a choice or a count of any other work goes. One whose end a
   * restart cut off would otherwise stay for good, and 64 of those would leave no room for new work.
   */
  keepOnly(live: ReadonlySet<string>): void {
    this.#keepWorks((each) => live.has(each));
  }

  /** Whether `workId` has a host to call: the one it chose, or with no choice any Mac online. */
  reachable(workId: string): boolean {
    const chosen = this.#chosen(workId);
    return chosen === undefined ? this.#macsOnline().length > 0 : this.#online.has(chosen);
  }

  /** The person's Macs as one turn or run reaches them (the commands spec's `Hands`). */
  hands(work: Work): Hands {
    return {
      macs: async () => this.#views(work),
      use: async (name) => this.#use(work, name),
      call: (request, options) => this.call(work, request, options),
      waitForMac: (minutes, signal) => this.#waitForMac(work, minutes, signal),
      othersLinked: () => this.othersLinked(),
      release: (token) => this.#release(token),
    };
  }

  /** The Mac's window a command took for its own run (`HostCallOptions.alone`), by host: the token, and when, so a hold whose command never gave it back lapses. */
  readonly #alone = new Map<string, { readonly token: string; readonly at: number }>();

  /** Gives back every window `token` took. */
  #release(token: string): void {
    for (const [hostId, held] of this.#alone) {
      if (held.token === token) {
        this.#alone.delete(hostId);
      }
    }
  }

  /**
   * Refuses a window op of a command other than the one that holds that Mac's window, and takes the window for a call that brings a token while none holds it
   * (`HostCallOptions.alone`). Per Mac, for every work of the person's: a turn, a task and a routine all go through these hosts.
   */
  #windowHeld(hostId: string, op: string, alone: string | undefined): void {
    if (!WINDOW_OPS.has(op)) {
      return;
    }
    const now = this.#host.now();
    const held = this.#alone.get(hostId);
    if (held !== undefined && now - held.at >= ALONE_MOST_MS) {
      this.#alone.delete(hostId);
    } else if (held !== undefined && held.token !== alone) {
      throw new CommandError(WINDOW_HELD);
    }
    if (alone !== undefined && !this.#alone.has(hostId)) {
      this.#alone.set(hostId, { token: alone, at: now });
    }
  }

  #views(work: Work): HostView[] {
    const chosen = this.#chosen(work.id);
    // A paired browser is no computer of the person's, nor is the box's code host: `sylo mac` neither lists them nor can choose them.
    const views = this.#links()
      .filter((link) => isComputerPlatform(link.platform))
      .map((link): HostView => {
        const online = this.#online.get(link.hostId);
        // A Mac's view is as it always was; any other computer says what it is.
        const platform = link.platform === "macos" ? {} : { platform: link.platform };
        if (online === undefined) {
          return { ...platform, state: "offline", since: link.offlineSince ?? link.linkedAt, ops: [], chosen: chosen === link.hostId };
        }
        return {
          ...(online.label === undefined ? {} : { name: online.label }),
          ...platform,
          state: online.state,
          since: online.since,
          ops: [...online.ops],
          ...(online.acting === undefined ? {} : { acting: online.acting }),
          chosen: chosen === link.hostId,
        };
      });
    return [...views.filter((view) => view.state !== "offline"), ...views.filter((view) => view.state === "offline")];
  }

  /**
   * A name is the host's own word, so it chooses a Mac only while no other linked Mac goes by it, went by it last while away, or may: one
   * that hasn't said its name since your Sylo woke. A host can't take the name of a Mac that's away.
   */
  #use(work: Work, name: string): HostView {
    const wanted = nameKey(name);
    const linked = this.#links()
      .filter((link) => link.platform !== "cloud")
      .map((link) => link.hostId);
    const named = linked.filter((each) => this.#names.get(each) === wanted);
    const hostId = named.find((each) => this.#online.has(each));
    if (hostId === undefined) {
      throw new CommandError({ code: "not_found", message: "No Mac online goes by that name.", hint: "sylo mac status lists the Macs online." });
    }
    if (named.length > 1) {
      throw new CommandError({
        code: "several_macs",
        message: "More than one of the person's Macs goes by that name.",
        hint: "Ask the person which one to use.",
      });
    }
    if (linked.some((each) => !this.#names.has(each))) {
      throw new CommandError({
        code: "several_macs",
        message: "One of the person's Macs hasn't said its name lately, and may go by that name too.",
        hint: "Try again once their Macs are online, or the person can unlink one they no longer use.",
      });
    }
    this.#host.kv.put(this.#key(CHOICES_KEY), kept(this.#choices(), work, hostId, this.#policy));
    const view = this.#views(work).find((each) => each.chosen);
    if (view === undefined) {
      throw new Error("a chosen Mac wasn't listed");
    }
    return view;
  }

  async #waitForMac(work: Work, minutes: number, signal: AbortSignal): Promise<"online" | "waiting"> {
    signal.throwIfAborted();
    const wait = work.waitForHost;
    if (wait === undefined) {
      throw new CommandError({
        code: "not_allowed",
        message: forComputer("Only a task can wait for a Mac.", this.#linkedWord()),
        hint: "Start a task that waits for it.",
      });
    }
    if (!Number.isSafeInteger(minutes) || minutes < 1) {
      throw new CommandError({ code: "invalid_flag_value", message: "Waiting takes a whole number of minutes, 1 or more." });
    }
    if (this.reachable(work.id)) {
      return "online";
    }
    await wait(this.#host.now() + Math.min(minutes, MAX_WAIT_MINUTES) * MINUTE_MS);
    return "waiting";
  }

  /**
   * Sends one call to the host a work routes to, once its op is one the host listed and its arguments pass; the host's answer, or the
   * policy's errors. Once `signal` aborts, it rejects with its reason.
   */
  async call(work: Work, request: HostCall, options: HostCallOptions): Promise<HostAnswer> {
    return this.#place(work, request, options, undefined, false);
  }

  /**
   * A call to the host `hostId` itself, for work that names its host (the person's own Remote frames), rather than the one `work` chose. Every
   * other rule of `call` holds: the op listed, its arguments checked, the caps, the line of one call at a time. A host that isn't online is
   * `chosen_offline`, never swapped for another. `first` is for the person's own answer to a host (a yes they signed): it goes ahead of the calls
   * still waiting in its host's line and is held to neither the waiting cap nor the rate, so polling can't make it fail.
   */
  async callOn(hostId: string, work: Work, request: HostCall, options: CallOnOptions, first = false): Promise<HostAnswer> {
    return this.#place(work, request, options, hostId, first);
  }

  /** The ops an online host listed, or undefined when it isn't online. */
  opsOf(hostId: string): ReadonlySet<string> | undefined {
    return this.#online.get(hostId)?.ops;
  }

  /** The name a linked host gave last since your Sylo woke, online or away: the person's content (rule 79), for the person's own words only. */
  labelOf(hostId: string): string | undefined {
    return this.#online.get(hostId)?.label ?? this.#labels.get(hostId);
  }

  /** Whether a computer that isn't a Mac is linked. Read from memory, as are the words below, so a person with Macs alone has nothing read for them. */
  othersLinked(): boolean {
    return [...this.#platforms.values()].some((platform) => isComputerPlatform(platform) && platform !== "macos");
  }

  /** The word for the linked host `hostId` (`computerWord`): a Mac's for one that isn't linked. */
  computerOf(hostId: string): ComputerWord {
    return computerWord(this.#platforms.get(hostId));
  }

  /** The word for the person's computers where no one of them is meant: those online, else every one linked (`computersWord`). */
  computers(): ComputerWord {
    const linked = [...this.#platforms].filter(([, platform]) => isComputerPlatform(platform));
    const online = linked.filter(([hostId]) => this.#online.has(hostId));
    return computersWord((online.length > 0 ? online : linked).map(([, platform]) => platform));
  }

  /** The host a call of `workId` is out to, or waits in the line of, when it has one. */
  hostOf(workId: string): string | undefined {
    for (const [hostId, line] of this.#queues) {
      if (line.some((pending) => pending.work.id === workId)) {
        return hostId;
      }
    }
    return undefined;
  }

  async #place(work: Work, request: HostCall, options: CallOnOptions, on: string | undefined, first: boolean): Promise<HostAnswer> {
    const { signal } = options;
    signal.throwIfAborted();
    if (!this.#host.keysHeld(request.op)) {
      throw this.#error("unreachable");
    }
    const hostId = on === undefined ? this.#route(work) : this.#routeTo(on);
    this.#windowHeld(hostId, request.op, options.alone);
    options.routed?.(this.#platforms.get(hostId));
    const traits = this.#policy.classify(request.op);
    // An op that is the person's own word is placed for a frame of their device alone, before any host is asked or any other answer given.
    if (traits?.personOnly === true && !placesPersonOnly(work, request.op)) {
      this.#logCall(request.op, work, { result: "refused", code: "not_allowed" });
      return { outcome: "refused", code: "not_allowed" };
    }
    // Your Sylo sends a host only an op it listed, with arguments that pass (the device-host spec, rules 1 and 5): what a host would refuse.
    if (traits === undefined || this.#online.get(hostId)?.ops.has(request.op) !== true) {
      this.#logCall(request.op, work, { result: "refused", code: "unsupported" });
      return this.#unsupported(hostId);
    }
    if (!this.#policy.checkArgs(request.op, request.args)) {
      this.#logCall(request.op, work, { result: "refused", code: "invalid_args" });
      return { outcome: "refused", code: "invalid_args" };
    }
    const callId = await this.#callId(options.key);
    signal.throwIfAborted();
    const same = this.#calls.get(callId);
    if (same !== undefined) {
      return untilAborted(same.answered, signal);
    }
    const prepared = await this.#prepared(request, work, hostId, callId);
    signal.throwIfAborted();
    if ("outcome" in prepared) {
      this.#logCall(request.op, work, { result: "refused", code: prepared.code });
      return prepared;
    }
    // The same call may have joined the line while its object was made.
    const joined = this.#calls.get(callId);
    if (joined !== undefined) {
      return untilAborted(joined.answered, signal);
    }
    const { action } = prepared;
    // Counted with nothing awaited before the call joins its host's line, so calls a step makes at once can't all pass the line's cap.
    this.#count(work, hostId, first);
    const settling = Promise.withResolvers<HostAnswer>();
    const onAbort = (): void => this.#abort(pending, signal.reason);
    const pending: Pending = {
      callId,
      hostId,
      op: request.op,
      opClass: traits.class,
      asks: traits.floor === "ask",
      args: Object.fromEntries(Object.entries(request.args).map(([name, value]) => [name, typeof value === "object" ? [...value] : value])),
      app: this.#policy.app(request.op, request.args),
      work,
      signal,
      sent: options.sent,
      madeAt: this.#host.now(),
      answered: settling.promise,
      line: this.#policy.line?.(request.op) ?? "",
      windowLine: this.#policy.windowLine?.(request.op, request.args),
      besideLine: this.#policy.besideLine?.of(request.op, request.args),
      wireId: callId,
      step: action === undefined ? "single" : "prepare",
      action,
      sentAt: undefined,
      orphaned: false,
      replayed: false,
      away: undefined,
      untilReconnect: options.untilReconnect === true,
      budgetMs: 0,
      asking: false,
      timer: undefined,
      settle: (settled) => {
        signal.removeEventListener("abort", onAbort);
        if ("answer" in settled) {
          settling.resolve(settled.answer);
        } else {
          settling.reject(settled.error);
        }
      },
    };
    signal.addEventListener("abort", onAbort, { once: true });
    this.#calls.set(callId, pending);
    const line = this.#queues.get(hostId) ?? [];
    const ahead = first ? line.findIndex((each) => each.sentAt === undefined) : -1;
    this.#queues.set(hostId, ahead < 0 ? [...line, pending] : [...line.slice(0, ahead), pending, ...line.slice(ahead)]);
    this.#dispatch(hostId);
    return settling.promise;
  }

  /**
   * Whether a call goes as a prepare, with its action object (rule 975): a send or a delete to a host whose device signs. Where signing is required
   * and the host's doesn't, it is refused, as it is when the core refuses the object.
   */
  async #prepared(request: HostCall, work: Work, hostId: string, callId: string): Promise<{ readonly action: Uint8Array | undefined } | HostNotDone> {
    const signing = this.#host.signing;
    if (signing === undefined || !SIGNED_OPS.has(request.op)) {
      return { action: undefined };
    }
    if (this.#online.get(hostId)?.signs !== true) {
      return signing.required() ? { outcome: "refused", code: "cannot_sign" } : { action: undefined };
    }
    const action = await this.#actionOf(request, work, hostId, callId);
    return action === undefined ? { outcome: "refused", code: "invalid_args" } : { action };
  }

  /** A signed op's action object (rule 975), its `idem` made from the call's id so the same call makes the same object. */
  async #actionOf(request: HostCall, work: Work, hostId: string, callId: string): Promise<Uint8Array | undefined> {
    const built = actionMembers(request.op, request.args);
    if (built === undefined) {
      return undefined;
    }
    const idem = (await this.#host.sha256(new TextEncoder().encode(`sylo/host-action/${callId}`))).slice(0, 16);
    return this.#host.signing?.action({ op: request.op, kind: built.kind, members: built.members, run: work.id, idem, connection: hostId });
  }

  /** A named host, when it is online. */
  #routeTo(hostId: string): string {
    if (!this.#online.has(hostId)) {
      throw this.#error("chosen_offline", hostId);
    }
    return hostId;
  }

  /** The host a work's call goes to: its choice, or with none the only one online. A choice offline is never swapped for another. */
  #route(work: Work): string {
    const chosen = this.#chosen(work.id);
    if (chosen !== undefined) {
      if (!this.#online.has(chosen)) {
        throw this.#error("chosen_offline", chosen);
      }
      return chosen;
    }
    const [only, ...others] = this.#macsOnline();
    if (only === undefined) {
      throw this.#error("not_connected");
    }
    if (others.length > 0) {
      throw this.#error("several");
    }
    return only;
  }

  /**
   * Counts a call against its host's line, and against the work's and host's caps where the policy names any (the box does; a person's Mac has none). The counts are in
   * memory, never written per call: a cap is a runaway guard, and an object that restarts starts it again.
   */
  #count(work: Work, hostId: string, first: boolean): void {
    const now = this.#host.now();
    const { maxCallsPerWork, maxCallsPerMinute } = this.#policy;
    if (maxCallsPerWork !== undefined) {
      const made = this.#made.get(work.id) ?? 0;
      if (made >= maxCallsPerWork) {
        throw this.#error("calls_per_work", hostId);
      }
      this.#made.set(work.id, made + 1);
    }
    const recent = maxCallsPerMinute === undefined ? [] : (this.#recent.get(hostId) ?? []).filter((at) => now - at < MINUTE_MS);
    if (!first && maxCallsPerMinute !== undefined && recent.length >= maxCallsPerMinute) {
      throw this.#error("calls_per_minute", hostId);
    }
    if (!first && (this.#queues.get(hostId) ?? []).filter((pending) => pending.sentAt === undefined).length >= MAX_WAITING_CALLS) {
      throw this.#error("waiting", hostId);
    }
    if (maxCallsPerMinute === undefined) {
      return;
    }
    // A call that goes first is exempt from the rate, so it is not counted in it either: a picture's hundred parts sent for the person would shut the host's reads out for the minute.
    this.#recent.set(hostId, first ? recent : [...recent, now]);
  }

  /** The call's id: from its idempotency key, so a resumed run makes the same call, which no host runs twice (rule 81); random without one. */
  async #callId(key: string | undefined): Promise<string> {
    if (key === undefined) {
      return encodeBase64url(this.#host.randomBytes(16));
    }
    return encodeBase64url(await this.#host.sha256(new TextEncoder().encode(key)));
  }

  /** Sends the host the next call in each of its lines that has none out: one at a time in a line, in the order they were made (rule 80). */
  #dispatch(hostId: string): void {
    for (const line of new Set((this.#queues.get(hostId) ?? []).map((pending) => this.#lineOf(pending)))) {
      this.#dispatchLine(hostId, line);
    }
  }

  /** The line a call goes in: the policy's, on a connection that runs lines beside each other, and the host's own on any other. */
  #lineOf(pending: Pending): string {
    if (!this.#lined.has(pending.hostId) || (this.#policy.stillLineOps?.has(pending.op) === true && !this.#stillLined.has(pending.hostId))) {
      return "";
    }
    if (
      pending.besideLine !== undefined &&
      this.#policy.besideLine !== undefined &&
      this.#online.get(pending.hostId)?.ops.has(this.#policy.besideLine.op) === true
    ) {
      return pending.besideLine;
    }
    if (pending.line === "" && pending.windowLine !== undefined && this.#windowLined.has(pending.hostId)) {
      return pending.windowLine;
    }
    return pending.line;
  }

  #dispatchLine(hostId: string, line: string): void {
    const head = (): Pending | undefined => this.#queues.get(hostId)?.find((pending) => !pending.orphaned && this.#lineOf(pending) === line);
    for (let next = head(); next !== undefined && next.sentAt === undefined; next = head()) {
      if (!this.#online.has(hostId)) {
        this.#failWaiting(hostId);
        return;
      }
      if (this.#heldForWindows(hostId, next)) {
        return;
      }
      if (this.#sendNext(hostId, next)) {
        return;
      }
    }
  }

  /**
   * On a connection that runs windows' lines at once, whether a call of the task's lines waits for the others (rule 17): a call that runs alone (the host's own
   * line) goes out only when no window's call is out, and a window's call goes out only when no call that runs alone is out or ahead of it. The box would hold
   * the one for the other, its budget running in the box's queue, so a call held there answers `budget` without running.
   */
  #heldForWindows(hostId: string, next: Pending): boolean {
    if (next.line !== "" || !this.#windowLined.has(hostId)) {
      return false;
    }
    const queue = this.#queues.get(hostId) ?? [];
    const tasks = queue.filter((each) => each.line === "");
    if (this.#lineOf(next) === "") {
      return tasks.some((each) => each !== next && each.sentAt !== undefined && !each.orphaned && this.#lineOf(each) !== "");
    }
    const ahead = tasks.slice(0, tasks.indexOf(next));
    return (
      ahead.some((each) => !each.orphaned && this.#lineOf(each) === "") ||
      tasks.some((each) => each.sentAt !== undefined && !each.orphaned && this.#lineOf(each) === "")
    );
  }

  /** Sends the call next in its host's line, or settles it when it can't go: false then, so the one after it is tried. */
  #sendNext(hostId: string, next: Pending): boolean {
    const budgetMs = this.#budgetOf(next);
    const refusal = this.#refusal(next, budgetMs);
    if (refusal !== undefined) {
      this.#finish(next, refusal);
      return false;
    }
    const sent = this.#send(hostId, next, budgetMs);
    if (sent !== "sent") {
      this.#finish(
        next,
        sent === "invalid" || sent === "too_large"
          ? { answer: { outcome: "refused", code: sent === "invalid" ? "invalid_args" : "too_large" }, result: "refused" }
          : { error: this.#error("not_connected", next.hostId), result: "not_connected" },
      );
      return false;
    }
    next.sentAt = this.#host.now();
    next.budgetMs = budgetMs;
    next.timer = setTimeout(() => this.#expire(next), budgetMs + BUDGET_GRACE_MS);
    if (this.#lineOf(next) === "") {
      this.#setActing(hostId, next.app);
    }
    try {
      if (!next.replayed) {
        next.sent?.();
      }
    } catch {
      // the caller's hook is its own: one that throws changes nothing for the call, nor for the calls behind it
    }
    return true;
  }

  /**
   * Why a call whose turn came can't go out: its work stopped (its own abort comes next), the keys went, the host no longer lists its op (it said
   * so while the call waited), or too little time is left.
   */
  #refusal(next: Pending, budgetMs: number): Settled | undefined {
    if (next.signal.aborted) {
      return { error: next.signal.reason, result: "stopped" };
    }
    if (!this.#host.keysHeld(next.op)) {
      return { error: this.#error("unreachable", next.hostId), result: "sealed" };
    }
    if (this.#online.get(next.hostId)?.ops.has(next.op) !== true) {
      return { answer: this.#unsupported(next.hostId), result: "refused" };
    }
    // A prepare goes only to a connection that signs, and where signing is required a send or a delete goes no other way (rule 977).
    const signsNow = this.#online.get(next.hostId)?.signs === true;
    if ((next.step === "prepare" && !signsNow) || this.#mustSign(next)) {
      return { answer: { outcome: "refused", code: "cannot_sign" }, result: "refused" };
    }
    return budgetMs < MIN_BUDGET_MS ? { answer: { outcome: "refused", code: "budget" }, result: "refused" } : undefined;
  }

  #send(hostId: string, pending: Pending, budgetMs: number): "sent" | "invalid" | "too_large" | "offline" {
    // An object past an approval card's limit is no prepare's (rule 975), as one whose frame would pass rule 1's.
    if (pending.step === "prepare" && (pending.action?.length ?? 0) > MAX_HOST_ACTION_BYTES) {
      return "too_large";
    }
    let text: string;
    try {
      text = this.#policy.encode({
        type: "host_call",
        callId: pending.wireId,
        op: pending.op,
        args: pending.args,
        budgetMs,
        origin: pending.work.origin,
        work: pending.work.id,
        ...(pending.action === undefined || pending.step !== "prepare" ? {} : { action: encodeBase64url(pending.action) }),
      });
    } catch (error) {
      // A prepare carries its arguments twice, once in its object: one past a frame's limit is never sent (rule 975).
      return error instanceof FrameError && error.code === "frame_too_large" ? "too_large" : "invalid";
    }
    return this.#host.send(hostId, text) ? "sent" : "offline";
  }

  /**
   * The call out as the host's connection dropped, sent again with what's left of its budget (the browser-box spec, rule 19): a host that
   * answered it answers again from what it kept, and one still running it answers once it ends, so nothing runs twice.
   */
  #resend(hostId: string, out: Pending): void {
    const left = (out.sentAt ?? 0) + out.budgetMs - this.#host.now();
    if (left >= MIN_BUDGET_MS) {
      this.#send(hostId, out, Math.floor(left));
    }
  }

  /** The op's base budget, lowered so the call ends 60 seconds before the slice its work runs in. */
  #budgetOf(pending: Pending): number {
    const full = this.#policy.budgetMs(pending.op, pending.args, pending.work.origin) ?? 0;
    const endsAt = pending.work.sliceEndsAt();
    return endsAt === undefined ? full : Math.min(full, Math.floor(endsAt - SLICE_ROOM_MS - this.#host.now()));
  }

  /** 5 seconds past its budget the server stops waiting, cancels it, and takes it as failed: one that could change something may have (rule 82). */
  #expire(pending: Pending): void {
    if (this.#calls.get(pending.callId) !== pending) {
      return;
    }
    this.#cancel(pending, "budget");
    this.#finish(pending, { answer: this.#policy.expired, result: "budget" });
  }

  /** The work stopped (rule 84): a call out is cancelled, and one waiting is dropped. Its promise rejects with the signal's reason. */
  #abort(pending: Pending, reason: unknown): void {
    if (this.#calls.get(pending.callId) !== pending) {
      return;
    }
    if (pending.sentAt !== undefined) {
      this.#cancel(pending, "stopped");
    }
    this.#finish(pending, { error: reason, result: "stopped" });
  }

  /** Sent now, and again after the host's next `host_hello`: a cancel lost on a connection that dropped without a close yet would leave its Ask open. */
  #cancel(pending: Pending, reason: CancelReason): void {
    const frame: HostCancelFrame = { type: "host_cancel", callId: pending.wireId, reason };
    this.#host.send(pending.hostId, this.#policy.encode(frame));
    // A cancel for a call the host has answered does nothing (rule 84).
    this.#cancels.set(pending.hostId, [...(this.#cancels.get(pending.hostId) ?? []), frame].slice(-MAX_KEPT_CANCELS));
  }

  /** Settles a call once: its host's line moves on, and what it was doing and asking ends. */
  #finish(pending: Pending, settled: Settled): void {
    if (this.#calls.get(pending.callId) !== pending) {
      return;
    }
    this.#calls.delete(pending.callId);
    this.#commits.delete(pending.wireId);
    clearTimeout(pending.timer);
    clearTimeout(pending.away);
    this.#queues.set(
      pending.hostId,
      (this.#queues.get(pending.hostId) ?? []).filter((each) => each !== pending),
    );
    if (pending.asking) {
      pending.asking = false;
      this.#askingChanged(pending.work, -1);
    }
    this.#logCall(pending.op, pending.work, this.#callLogOf(pending, settled));
    pending.settle(settled);
    if (pending.sentAt !== undefined) {
      if (this.#lineOf(pending) === "") {
        // An orphan that ends leaves the app of the call that went out after it, if there is one.
        const live = pending.orphaned
          ? (this.#queues.get(pending.hostId) ?? []).find((each) => each.sentAt !== undefined && !each.orphaned && this.#lineOf(each) === "")
          : undefined;
        this.#setActing(pending.hostId, live?.app);
      }
      this.#dispatch(pending.hostId);
    } else if (this.#windowLined.has(pending.hostId)) {
      // a call that waited and never went may have held calls behind it (rule 17)
      this.#dispatch(pending.hostId);
    }
  }

  /** What a settled call's log says: how it went, its code or grant, its size, and how long it waited and ran. Content-free. */
  #callLogOf(pending: Pending, settled: Settled): CallLog {
    const now = this.#host.now();
    const answer = "answer" in settled ? settled.answer : undefined;
    return {
      result: settled.result,
      ...(pending.step === "single" ? {} : { step: pending.step === "commit" ? "commit" : "prepare" }),
      ...(answer !== undefined && answer.outcome !== "done" ? { code: answer.code } : {}),
      ...(answer?.outcome === "done" && answer.grant !== undefined ? { grant: answer.grant } : {}),
      ...(answer?.outcome === "done" ? { chars: [...answer.text].length } : {}),
      waited_ms: (pending.sentAt ?? now) - pending.madeAt,
      ...(pending.sentAt === undefined ? {} : { duration_ms: now - pending.sentAt }),
    };
  }

  /** The calls waiting for a host that went away can't go: they fail as if made while it was away. The one out is still waited for. */
  #failWaiting(hostId: string): void {
    for (const pending of this.#queues.get(hostId) ?? []) {
      if (pending.sentAt === undefined) {
        this.#finish(pending, { error: this.#error("not_connected", pending.hostId), result: "not_connected" });
      }
    }
  }

  /** Whether the host took a pause kept for it: once it says it's paused, the flag goes. */
  #pauseTaken(hostId: string, state: HostState): boolean {
    const link = this.#link(hostId);
    if (link?.pause !== true || state !== "paused") {
      return false;
    }
    const { pause: _, ...unpaused } = link;
    this.#putLink(unpaused);
    return true;
  }

  #setActing(hostId: string, app: string | undefined): void {
    const online = this.#online.get(hostId);
    if (online !== undefined && online.acting !== app) {
      this.#online.set(hostId, { ...online, acting: app });
      this.#host.changed();
    }
  }

  #askingChanged(work: Work, change: 1 | -1): void {
    const before = this.#asking.get(work.id) ?? 0;
    const after = Math.max(0, before + change);
    if (after === 0) {
      this.#asking.delete(work.id);
    } else {
      this.#asking.set(work.id, after);
    }
    if ((before === 0) !== (after === 0)) {
      work.asking(after > 0);
    }
  }

  #logCall(op: string, work: Work, fields: CallLog): void {
    if (work.reading === true && fields.result === "done") {
      return;
    }
    const { code, ...rest } = fields;
    this.#host.log("host.call", {
      // An op or a code that isn't the spec's could carry anything, so only the spec's own reach a log.
      op: this.#policy.classify(op) === undefined ? "unknown" : op,
      origin: work.origin,
      ...rest,
      ...(code === undefined ? {} : { code: this.#policy.codes.has(code) ? code : "other" }),
    });
  }

  #key(name: string): string {
    return `${this.#policy.keyPrefix}${name}`;
  }

  #knownOps(ops: readonly string[]): ReadonlySet<string> {
    return new Set(ops.filter((op) => this.#policy.classify(op) !== undefined));
  }

  #links(): Link[] {
    const stored: unknown = this.#host.kv.get(this.#key(LINKS_KEY));
    const links = Array.isArray(stored) ? stored.flatMap((entry: unknown) => linkOf(entry) ?? []) : [];
    this.#keepPlatforms(links);
    return links;
  }

  #putLinks(links: readonly Link[]): void {
    this.#host.kv.put(this.#key(LINKS_KEY), links);
    this.#keepPlatforms(links);
  }

  #keepPlatforms(links: readonly Link[]): void {
    this.#platforms.clear();
    for (const link of links) {
      this.#platforms.set(link.hostId, link.platform);
    }
  }

  /**
   * A call to `hostId` refused as an op it doesn't list. A PC that lists none offers no hands, and the wire doesn't say why (`pcListsNoOp`), so its refusal
   * says that much with a detail of our own, `no_hands`, and guesses no cause.
   */
  #unsupported(hostId: string): HostNotDone {
    return pcListsNoOp(this.#platforms.get(hostId), this.#online.get(hostId)?.ops)
      ? { outcome: "refused", code: "unsupported", detail: "no_hands" }
      : { outcome: "refused", code: "unsupported" };
  }

  /** The policy's error of `kind`, worded for the computer `hostId` it is about, or with none for every computer linked. */
  #error(kind: HostsErrorKind, hostId?: string): CommandError {
    return this.#policy.error(kind, hostId === undefined ? this.#linkedWord() : this.computerOf(hostId));
  }

  /** The word for every computer linked (`computersWord`). */
  #linkedWord(): ComputerWord {
    return computersWord([...this.#platforms.values()].filter((platform) => isComputerPlatform(platform)));
  }

  #link(hostId: string): Link | undefined {
    return this.#links().find((link) => link.hostId === hostId);
  }

  // The hosts online that a work with no choice may reach: every one but the box's code host, which carries out only coding ops for Remote, on
  // a call that names it (the client protocol, rule 887). A host with no link (the box's broker, in its own core) is one of them.
  #macsOnline(): string[] {
    const cloud = new Set(this.#links().flatMap((link) => (link.platform === "cloud" ? [link.hostId] : [])));
    return [...this.#online.keys()].filter((hostId) => !cloud.has(hostId));
  }

  /** A host said which computer it runs on: the latest word replaces the last, and a host that says nothing leaves what it said before (rule 825). */
  #keepMachine(hostId: string, machine: string | undefined): void {
    const link = this.#link(hostId);
    if (machine !== undefined && link !== undefined && link.machine !== machine) {
      this.#putLink({ ...link, machine });
    }
  }

  #putLink(link: Link): void {
    this.#putLinks(this.#links().map((each) => (each.hostId === link.hostId ? link : each)));
  }

  /** Whether the host was unlinked (`host_leave`, `forget_host`, or its grant ended): its id is refused from then on. */
  wasUnlinked(hostId: string): boolean {
    return this.#isUnlinked(hostId);
  }

  #isUnlinked(hostId: string): boolean {
    return this.#host.kv.get(this.#key(`${UNLINKED_PREFIX}${hostId}`)) !== undefined;
  }

  #unlinkedCount(): number {
    const stored: unknown = this.#host.kv.get(this.#key(UNLINKED_COUNT_KEY));
    return typeof stored === "number" && Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
  }

  #choices(): [string, string][] {
    const stored: unknown = this.#host.kv.get(this.#key(CHOICES_KEY));
    return Array.isArray(stored)
      ? stored.flatMap((entry: unknown): [string, string][] =>
          Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string" ? [[entry[0], entry[1]]] : [],
        )
      : [];
  }

  #keepWorks(keeps: (workId: string) => boolean): void {
    const choices = this.#choices();
    const chosen = choices.filter(([workId]) => keeps(workId));
    if (chosen.length < choices.length) {
      this.#host.kv.put(this.#key(CHOICES_KEY), chosen);
    }
    for (const workId of [...this.#made.keys()]) {
      if (!keeps(workId)) {
        this.#made.delete(workId);
      }
    }
  }

  #chosen(workId: string): string | undefined {
    return this.#choices().find(([chosenBy]) => chosenBy === workId)?.[1];
  }
}

/**
 * A work's entry set in a list kept per work. One of a work that hasn't ended is never dropped for another's: with 64 works holding one, a new
 * work is refused instead, though only a turn and six runs go at once and each lets its entry go as it ends.
 */
function kept<T>(entries: readonly (readonly [string, T])[], work: Work, value: T, policy: HostsPolicy): [string, T][] {
  const others = entries.filter(([workId]) => workId !== work.id);
  if (others.length === entries.length && entries.length >= MAX_WORKS) {
    throw policy.error("works");
  }
  return [...others.map(([workId, each]): [string, T] => [workId, each]), [work.id, value]];
}

/** The crypto core's codes for an approval it refuses (crypto objects rules 78 and 243): a log names one of these, or `other`. */
const APPROVAL_CODES: ReadonlySet<string> = new Set([
  "invalid_object",
  "wrong_type",
  "wrong_account",
  "unknown_bundle_head",
  "unknown_key",
  "wrong_key_role",
  "bad_signature",
  "not_yet_valid",
  "expired",
  "wrong_action",
  "wrong_run",
  "approval_used_up",
  "wrong_host",
  "wrong_device",
  "unknown_critical_extension",
]);

/** An approval's refusal as a call's answer and a log name it: the core's code when it is one of its approval codes, else `other`. */
function approvalCode(code: string): string {
  return APPROVAL_CODES.has(code) ? code : "other";
}

/** What a result tells the caller. An op that isn't a `see` needs a grant, and one whose floor is Ask needs `asked`; without it the call may have run (rule 86). */
function answerOf(frame: HostResultFrame, opClass: string, asks: boolean): HostAnswer {
  if (frame.outcome === "done" && frame.text !== undefined) {
    if (opClass === "see") {
      return { outcome: "done", text: frame.text };
    }
    const granted = asks ? frame.grant === "asked" : frame.grant !== undefined;
    return granted && frame.grant !== undefined ? { outcome: "done", text: frame.text, grant: frame.grant } : MAY_HAVE_RUN;
  }
  if ((frame.outcome === "refused" || frame.outcome === "failed") && frame.code !== undefined) {
    return { outcome: frame.outcome, code: frame.code, ...(frame.detail === undefined ? {} : { detail: frame.detail }) };
  }
  return MAY_HAVE_RUN;
}

const BUNDLE_APPS: ReadonlyMap<string, string> = new Map([
  ["com.apple.notes", "notes"],
  ["notes", "notes"],
  ["com.apple.ical", "calendar"],
  ["calendar", "calendar"],
  ["com.apple.mail", "mail"],
  ["mail", "mail"],
  ["com.apple.mobilesms", "messages"],
  ["messages", "messages"],
  ["net.whatsapp.whatsapp", "whatsapp"],
  ["whatsapp", "whatsapp"],
  ["com.apple.addressbook", "contacts"],
  ["contacts", "contacts"],
  ["com.apple.safari", "safari"],
  ["safari", "safari"],
  ["com.google.chrome", "chrome"],
  ["google chrome", "chrome"],
  ["chrome", "chrome"],
]);

const OP_APPS: readonly (readonly [string, string])[] = [
  ["notes_", "notes"],
  ["calendar_", "calendar"],
  ["mail_", "mail"],
  ["messages_", "messages"],
  ["whatsapp_", "whatsapp"],
  ["contacts_", "contacts"],
  ["files_", "files"],
];

/** The app a call works in, as `step.app` and `hosts` name it (the client protocol, rule 87): `other` for one not on the list, none for `status`. */
export function appOfCall(op: string, args: { readonly [name: string]: HostArg }): string | undefined {
  if (op === "status") {
    return undefined;
  }
  const fixed = OP_APPS.find(([prefix]) => op.startsWith(prefix));
  if (fixed !== undefined) {
    return fixed[1];
  }
  const named = op.startsWith("tabs_") ? args.browser : args.app;
  return typeof named === "string" ? (BUNDLE_APPS.get(named.toLowerCase()) ?? "other") : "other";
}

function detailsOf(online: Online): HostDetails {
  return {
    state: online.state,
    ops: [...online.ops],
    since: online.since,
    ...(online.label === undefined ? {} : { label: online.label }),
    ...(online.lines === true ? { lines: true } : {}),
    ...readinessMembers(online),
  };
}

/** How Remote stands on a host and whether it went to sleep, as members: each only when it is known. */
function readinessMembers(from: { readonly remote?: RemoteReadiness | undefined; readonly away?: "asleep" | undefined }): {
  readonly remote?: RemoteReadiness;
  readonly away?: "asleep";
} {
  return { ...(from.remote === undefined ? {} : { remote: from.remote }), ...(from.away === undefined ? {} : { away: from.away }) };
}

/** What `hosts` lists of an online host beyond its state: its label, what it is working in, and how its Remote stands. */
function onlineMembers(online: Online): { readonly label?: string; readonly acting?: string; readonly remote?: RemoteReadiness; readonly first?: true } {
  return {
    // The computer lists `code_session_first` (capability of the same name): a device may start a session by its own id and send to any session by its id.
    ...(online.ops.has("code_session_first") ? { first: true as const } : {}),
    ...(online.label === undefined ? {} : { label: online.label }),
    ...(online.acting === undefined ? {} : { acting: online.acting }),
    ...(online.remote === undefined ? {} : { remote: online.remote }),
  };
}

function linkOf(entry: unknown): Link | undefined {
  if (typeof entry !== "object" || entry === null) {
    return undefined;
  }
  const { hostId, platform, secretHash, linkedAt, offlineSince, pause, machine, device, provedAt, away } = entry as Record<string, unknown>;
  const knownPlatform = hostPlatforms.find((each) => each === platform);
  if (typeof hostId !== "string" || !ID.test(hostId) || knownPlatform === undefined || typeof secretHash !== "string" || !BASE64URL.test(secretHash)) {
    return undefined;
  }
  if (!isTime(linkedAt) || (offlineSince !== undefined && !isTime(offlineSince)) || (pause !== undefined && pause !== true)) {
    return undefined;
  }
  const proof = linkProofOf(device, provedAt);
  if (proof === undefined) {
    return undefined;
  }
  return {
    hostId,
    platform: knownPlatform,
    secretHash,
    linkedAt,
    ...(typeof machine === "string" && ID.test(machine) ? { machine } : {}),
    ...(offlineSince === undefined ? {} : { offlineSince }),
    ...(away === "asleep" ? { away } : {}),
    ...(pause === true ? { pause } : {}),
    ...proof,
  };
}

/** A kept link's proof: its device and time together, or neither. A link with one alone doesn't read, so no half-kept proof is ever taken. */
function linkProofOf(device: unknown, provedAt: unknown): { readonly device?: string; readonly provedAt?: number } | undefined {
  if (device === undefined && provedAt === undefined) {
    return {};
  }
  return typeof device === "string" && DEVICE_ID.test(device) && isTime(provedAt) ? { device, provedAt } : undefined;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Compares two texts in time that depends on their lengths only. */
function sameText(a: string, b: string): boolean {
  let differs = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    differs |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return differs === 0;
}

/** A name as `use` matches it: ignoring case and the white space around it. */
function nameKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase();
}

function untilAborted<T>(answer: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** What more than one Mac online leaves to do: "this computer" is the Mac the message's `[from: ...]` names, and if it names none (the phone, the web), they are asked. */
const SEVERAL_HINT = 'Choose one with sylo mac use. "This computer" is the Mac [from: ...] names; if it names none, ask which.';

function macWords(kind: HostsErrorKind): ModelError {
  switch (kind) {
    case "not_connected":
      return { code: "not_connected", message: "No Mac is connected.", hint: "The person can open Sylo on their Mac." };
    case "chosen_offline":
      return { code: "not_connected", message: "The Mac chosen for this isn't connected.", hint: "The person can open Sylo on their Mac." };
    case "several":
      return { code: "several_macs", message: "More than one Mac is online.", hint: SEVERAL_HINT };
    case "unreachable":
      return { code: "unavailable", message: "The Mac can't be reached right now." };
    case "calls_per_work":
      return { code: "limit_reached", message: "This has asked the Mac the most times it can." };
    case "calls_per_minute":
      return { code: "limit_reached", message: "The Mac has been asked a lot this minute.", hint: "Try again in a minute." };
    case "waiting":
      return { code: "limit_reached", message: "The Mac has too much waiting to do already.", hint: "Try again once it's done." };
    case "works":
      return { code: "limit_reached", message: "Too much is reaching the person's Macs at once.", hint: "Try again once some of it ends." };
  }
}

/** The error of `kind`, in the words of the person's `computer` (a Mac's are as written). */
function macError(kind: HostsErrorKind, computer: ComputerWord = "Mac"): CommandError {
  const { hint, ...words } = macWords(kind);
  return new CommandError({ ...words, message: forComputer(words.message, computer), ...(hint === undefined ? {} : { hint: forComputer(hint, computer) }) });
}

/** The ops that only read a session's or a run's transcript: a line of their own on a Mac that runs lines beside each other (device-host rule 3). */
const MAC_READ_OPS: ReadonlySet<string> = new Set(["code_session_read", "code_session_follow", "code_events"]);

// The list of sessions has a line of its own, so that a thread read that runs long never keeps the list from coming back: a list that waits out its turn is
// a computer shown as away.
function macLineOf(op: string): string | undefined {
  if (op === "code_exec") {
    return "program";
  }
  if (op === "code_sessions") {
    return "list";
  }
  // The person's words and the files that go with them wait for no `code_folders`, `code_models` or start, and one at a time keep the order they were typed in.
  if (MAC_WORDS_OPS.has(op)) {
    return "words";
  }
  return MAC_READ_OPS.has(op) ? "read" : undefined;
}

const MAC_WORDS_OPS: ReadonlySet<string> = new Set(["code_session_type", "code_session_send", "code_session_attach"]);
/** How many parts of an attachment a host that lists `code_attach_window` takes at once. */
export const ATTACH_WINDOW = 8;

/** A part of an attachment goes in a line of its own among `ATTACH_WINDOW`, on a host that lists `code_attach_window`: its parts then run beside each other. */
function macPartLineOf(op: string, args: Readonly<Record<string, unknown>>): string | undefined {
  return op === "code_session_attach" && typeof args.part === "number" ? `attach${(args.part - 1) % ATTACH_WINDOW}` : undefined;
}

/** The person's Macs (the device-host spec): linked by the person, granting what they carry out, never sent a call twice. */
export const MAC_HOSTS: HostsPolicy = Object.freeze({
  keyPrefix: "",
  classify,
  checkArgs: (op: string, args: { readonly [name: string]: HostArg }) => checkArgs(op, args).ok,
  budgetMs: (op: string, _args: Readonly<Record<string, unknown>>, origin: Origin) => callBudgetMs(op, origin),
  answer: answerOf,
  expired: Object.freeze({ outcome: "failed", code: "budget" }),
  baseBudgetMs: (op: string) => classify(op)?.budgetMs,
  resend: false,
  codes: new Set<string>(deviceHostCodes),
  encode: (frame: HostCallFrame | HostCancelFrame) => encodeToHostFrame(frame),
  app: appOfCall,
  // A program runs beside the Mac's own line, so that a send or a look made after it does not wait for it, and a read of a session or a run has a line of its own,
  // so that a slow send or start never keeps a device from reading what is on its screen (the device-host spec, rule 3): on a host that lists `code_exec`, which
  // says so as it connects (`lines`).
  line: macLineOf,
  besideLine: { op: "code_attach_window", of: macPartLineOf },
  error: macError,
});

/** The code of a box's call your Sylo holds no result for (the connection lost or the box gone): not one the box sends. */
export const NO_RESULT = "no_result";

/** The words the model reads when the browser can't take a call (the commands spec, rule 88). */
function boxError(kind: HostsErrorKind): CommandError {
  if (kind === "not_connected" || kind === "chosen_offline" || kind === "several" || kind === "unreachable") {
    return new CommandError({
      code: "browser_unreachable",
      message: "The browser couldn't be reached, so nothing more was done.",
      hint: "Try once more; if it fails again, tell them.",
    });
  }
  return new CommandError({ code: "limit_reached", message: "The browser has been asked too much at once.", hint: "Try again once it's done." });
}

/**
 * The browser box (the browser-box spec): a host your Sylo starts, which is never linked, grants nothing (its rule 2), keeps its results by
 * `callId` and takes a call again after a reconnect (rules 18 and 19). Its records are kept apart from the Macs'.
 */
export const BOX_HOSTS: HostsPolicy = Object.freeze({
  keyPrefix: "box.",
  classify: classifyBoxOp,
  checkArgs: (op: string, args: { readonly [name: string]: HostArg }) => checkBoxArgs(op, args).ok,
  budgetMs: (op: string, args: Readonly<Record<string, unknown>>) => boxCallBudgetMs(op, args),
  answer: (frame: HostResultFrame): HostAnswer => {
    if (frame.outcome === "done" && frame.text !== undefined) {
      return { outcome: "done", text: frame.text };
    }
    if ((frame.outcome === "refused" || frame.outcome === "failed") && frame.code !== undefined) {
      return { outcome: frame.outcome, code: frame.code, ...(frame.detail === undefined ? {} : { detail: frame.detail }) };
    }
    return { outcome: "failed", code: NO_RESULT };
  },
  expired: Object.freeze({ outcome: "failed", code: NO_RESULT }),
  resend: true,
  codes: new Set<string>([...boxCodes, NO_RESULT]),
  encode: (frame: HostCallFrame | HostCancelFrame) => encodeFromSylo(frame),
  app: () => undefined,
  error: boxError,
  // A browser task's 300 commands (`BROWSER_RUN_LIMITS.maxToolCalls`), and the logins' parts moved by your Sylo's own work, which may be over a thousand.
  maxCallsPerWork: 2 * MAX_ARCHIVE_PARTS + 64,
  maxCallsPerMinute: 2 * MAX_ARCHIVE_PARTS,
  // The views' calls go beside a task's, so a view opens while the task's call runs (rule 17), and the computer's beside both (rule 160).
  line: boxLineOf,
  stillLineOps: boxStillLineOps,
  // A task's calls in different windows go beside each other from minor 28 (rule 17); the calls of one window, and any call that works in more than one, wait their turn.
  windowLine: boxWindowLine,
});
