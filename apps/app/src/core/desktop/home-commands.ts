// The page's side of the desktop app's commands for your Sylo on this computer, which capabilities/home.json grants the window `main`
// (apps/desktop/src-tauri/src/home/commands.rs): `home_status`, read-only; `home_take_in`, taking your Sylo in on this Mac, and `home_cancel`,
// giving a take-in up before it commits; `home_leave`, the move back to the cloud from this Mac, or without the computer from another Mac
// (home spec, rules 65 to 67), behind its own native sheet and presence check, the page posting the head it is handed; `home_updates`, "Update
// automatically" on a Mac that hosts; and `home_update_needed`, the window's word that it was refused as too old, which has that Mac's agent update
// the app (rule 49); and `home_settings` and `home_keep_awake`, the settings of the Mac that hosts: where your Sylo is stored (read-only) and the
// switch that keeps the Mac awake (a plain switch, applied at once, no sheet). The take-in's sheet goes through a native sheet and the computer's
// presence key on the Mac itself, so nothing the page sends takes the Sylo in by itself: the take-in gets only this device's key set's name and
// the account's chain, both public, which the Mac checks. A computer keeps no backups, so there is no switch of them.
// The answers are read strictly: anything this module doesn't recognise is no answer. Which window has a host to ask is home.ts's to say
// (home.web.ts on the web).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** The page's home commands: exactly the ones capabilities/home.json grants. */
export const HOME_COMMANDS = [
  "home_status",
  "home_take_in",
  "home_cancel",
  "home_leave",
  "home_updates",
  "home_update_needed",
  "home_settings",
  "home_keep_awake",
] as const;
export type HomeCommand = (typeof HOME_COMMANDS)[number];

/** How a home command reaches the native host. Only the desktop window has one. */
export type HomeInvoke = (command: HomeCommand, args: Readonly<Record<string, unknown>>) => Promise<unknown>;

/** The updates of the computer that hosts your Sylo, a Mac or a PC: whether the app installs them by itself at a quiet hour. */
export interface HomeUpdate {
  readonly auto: boolean;
}

/** Where your Sylo is stored on the computer that hosts it, in words (the volume's name, the folder under the person's own folder as `~`), never a full path. */
export interface HomeStoredOn {
  readonly volume: string;
  readonly folder: string;
}

/** `home_settings` while this Mac hosts your Sylo. `canKeepAwake`: this Mac can hold itself awake, so the switch is shown. */
export interface HomeSettings {
  readonly storedOn?: HomeStoredOn;
  readonly keepAwake: boolean;
  readonly canKeepAwake: boolean;
}

/** `home_settings`'s answer: the settings, or why not (`not_home`: this Mac hosts no Sylo; `unavailable`: no host, another system, a failure). */
export type HomeSettingsAnswer = ({ readonly ok: true } & HomeSettings) | { readonly ok: false; readonly code: "not_home" | "unavailable" };

/** The steps of a take-in, in order, as the Mac names them (the onboarding's `MOVE_STEPS`). */
export const TAKE_IN_STEPS = ["space", "keys", "moving", "checking"] as const;
export type TakeInStep = (typeof TAKE_IN_STEPS)[number];

/** Where this Mac's take-in stands: none, getting ready (space, keys), moving in, home, or stopped (`code` says why). */
export const HOME_PLACES = ["none", "preparing", "moving", "home", "failed"] as const;
export type HomePlace = (typeof HOME_PLACES)[number];

/** What `home_status` says of the take-in: where it stands, the step under way and those done, and why it stopped. */
export interface HomeWhere {
  readonly place: HomePlace;
  readonly step?: TakeInStep;
  readonly done: readonly TakeInStep[];
  /** A fixed code: `not_home` for a home whose account no longer names this Mac, else a take-in's reason. */
  readonly code?: string;
}

/** The steps of a move back to the cloud from this computer, as its agent records them (the home spec, rule 65), in order. */
export const LEAVE_STEPS = ["keys", "hold", "package", "commit", "left", "wipe"] as const;
export type LeaveStep = (typeof LEAVE_STEPS)[number];

/** A move back to the cloud under way on this computer, as `home_status` says it. */
export interface HomeLeave {
  /** Where it stands: `left` once this computer's keeper verified the head without it (the Sylo is the cloud's), `wipe` as it deletes its copy. */
  readonly step: LeaveStep;
  /** The window already told this computer the cloud has the Sylo back. */
  readonly back: boolean;
  /** When its move statement was signed, in ms: a word of the cloud's from before then is about an earlier move back, not this one. */
  readonly since?: number;
  /** Why it last stopped short: a fixed code (`too_big`, `expired`, `not_home`, `leave_refused`), with `step` back at `keys`. */
  readonly code?: string;
  /** The move's package once stored (base64url of its 16 bytes): the cloud's word must name it before this computer deletes its copy. */
  readonly package?: string;
  /** While it packages: what the move's package sent so far. */
  readonly upload?: HomeLeaveUpload;
}

/**
 * What the move's package sent so far, counts only: the parts the runtime sent, the files and pieces the computer uploaded and its bytes; and, once the
 * runtime answered, how many files there are to upload (`of`) and all the bytes to send (`size`), together.
 */
export interface HomeLeaveUpload {
  readonly parts: number;
  readonly files: number;
  readonly sent: number;
  readonly of?: number;
  readonly size?: number;
}

/**
 * What `home_status` said: where this computer's take-in stands (`where`), a move back to the cloud under way (`leave`), whether this computer
 * hosts your Sylo (`update` then given), or no answer (no host, another system, a failure).
 */
export type HomeStatus =
  | {
      readonly ok: true;
      readonly where?: HomeWhere;
      readonly leave?: HomeLeave;
      /** A leave record is there that this computer can't read: it keeps its copy, as that move may be past its head. */
      readonly leaveUnreadable?: true;
      readonly update?: HomeUpdate;
      /**
       * What the agent running now carries that the window must not assume (home spec, rule 49: the window can update before the agent
       * restarts onto the same build). `rotation_at_home`: its keeper follows a rotation made on this computer as its own.
       */
      readonly carries?: readonly HomeCarried[];
    }
  | { readonly ok: false };

/** The words `home_status`'s `carries` may hold that this build reads: any other is left out. */
export const HOME_CARRIED = ["rotation_at_home"] as const;
export type HomeCarried = (typeof HOME_CARRIED)[number];

/** Why a switch wasn't turned, or a word not taken: `not_home` where this computer hosts no Sylo. */
export const SWITCH_REFUSALS = ["declined", "throttled", "busy", "refused", "not_home", "unavailable", "unsupported"] as const;
export type SwitchRefusal = (typeof SWITCH_REFUSALS)[number];
export type SwitchAnswer = { readonly ok: true } | { readonly ok: false; readonly code: SwitchRefusal };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

/** `home_status`'s take-in members (`state`, `step`, `done`, `code`), or undefined when they are missing or don't read. */
export function readHomeWhere(value: Record<string, unknown>): HomeWhere | undefined {
  const place = oneOf(HOME_PLACES, value.state);
  if (place === undefined || !Array.isArray(value.done)) {
    return undefined;
  }
  const done = value.done.map((name) => oneOf(TAKE_IN_STEPS, name));
  if (done.some((name) => name === undefined)) {
    return undefined;
  }
  const step = value.step === undefined ? undefined : oneOf(TAKE_IN_STEPS, value.step);
  if (value.step !== undefined && step === undefined) {
    return undefined;
  }
  const code = typeof value.code === "string" && /^[a-z_]{1,32}$/.test(value.code) ? value.code : undefined;
  return { place, done: done as TakeInStep[], ...(step === undefined ? {} : { step }), ...(code === undefined ? {} : { code }) };
}

/** `home_status`'s `leave` member, or undefined when it is missing or doesn't read. */
export function readHomeLeave(value: unknown): HomeLeave | undefined {
  if (!isRecord(value) || typeof value.back !== "boolean") {
    return undefined;
  }
  const step = oneOf(LEAVE_STEPS, value.step);
  if (step === undefined) {
    return undefined;
  }
  const since = typeof value.since === "number" && Number.isSafeInteger(value.since) && value.since > 0 ? { since: value.since } : {};
  const code = typeof value.code === "string" && /^[a-z_]{1,32}$/.test(value.code) ? { code: value.code } : {};
  const kept = typeof value.package === "string" && /^[A-Za-z0-9_-]{22}$/.test(value.package) ? { package: value.package } : {};
  const upload = step === "package" ? readLeaveUpload(value.upload) : undefined;
  return { step, back: value.back, ...since, ...code, ...kept, ...(upload === undefined ? {} : { upload }) };
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A leave's `upload` member, or undefined when it is missing or doesn't read: `of` and `size` come together, and never below what was sent. */
export function readLeaveUpload(value: unknown): HomeLeaveUpload | undefined {
  if (!isRecord(value) || !isCount(value.parts) || !isCount(value.files) || !isCount(value.sent)) {
    return undefined;
  }
  const counts = { parts: value.parts, files: value.files, sent: value.sent };
  if (value.of === undefined && value.size === undefined) {
    return counts;
  }
  return isCount(value.of) && isCount(value.size) && value.files <= value.of && value.sent <= value.size
    ? { ...counts, of: value.of, size: value.size }
    : undefined;
}

/**
 * `home_status`'s whole answer. A `leave` member that doesn't read is left out, as a look beside the agent's write of its record is, and the next
 * look reads it again. A `backup` member an earlier Mac build sent is no member of it: a computer keeps no backups.
 */
export function readHomeStatus(value: unknown): HomeStatus {
  if (!isRecord(value) || value.ok !== true) {
    return { ok: false };
  }
  const where = readHomeWhere(value);
  const leave = readHomeLeave(value.leave);
  const unreadable = isRecord(value.leave) && value.leave.unreadable === true && Object.keys(value.leave).length === 1;
  // an update member that doesn't read hides the switch, and says nothing of the rest
  const update = isRecord(value.update) && typeof value.update.auto === "boolean" ? { auto: value.update.auto } : undefined;
  // a word this build doesn't know, or a member that isn't a list, says nothing is carried
  const carries = Array.isArray(value.carries) ? value.carries.flatMap((word) => oneOf(HOME_CARRIED, word) ?? []) : [];
  return {
    ok: true,
    ...(where === undefined ? {} : { where }),
    ...(leave === undefined ? {} : { leave }),
    ...(unreadable ? { leaveUnreadable: true as const } : {}),
    ...(update === undefined ? {} : { update }),
    ...(carries.length === 0 ? {} : { carries }),
  };
}

/** Whether the agent running on this computer says its keeper follows a rotation made here: false for no answer, or one that doesn't say. */
export function carriesRotationAtHome(status: HomeStatus): boolean {
  return status.ok && status.carries?.includes("rotation_at_home") === true;
}

/** A volume's name as a person reads it: short, one line, nothing a path or a control character could smuggle in. */
const PLACE_TEXT = /^[^\p{Cc}\\]{1,255}$/u;
/**
 * A folder as the system writes it, under the person's own folder as `~`: a Mac's with `/`, a PC's with `\` (`~\AppData\Local\...`), one line
 * with no control character. It may be the volume's top (nothing under it), so it may be empty.
 */
const FOLDER_TEXT = /^[^\p{Cc}]{0,255}$/u;

/** `home_settings`'s answer; anything unrecognised is `unavailable`, and a `storedOn` that doesn't read is left out, never guessed. */
export function readHomeSettings(value: unknown): HomeSettingsAnswer {
  if (!isRecord(value)) {
    return { ok: false, code: "unavailable" };
  }
  if (value.ok !== true) {
    return { ok: false, code: value.code === "not_home" ? "not_home" : "unavailable" };
  }
  if (typeof value.keepAwake !== "boolean" || typeof value.canKeepAwake !== "boolean") {
    return { ok: false, code: "unavailable" };
  }
  const stored = value.storedOn;
  const storedOn =
    isRecord(stored) &&
    typeof stored.volume === "string" &&
    PLACE_TEXT.test(stored.volume) &&
    typeof stored.folder === "string" &&
    FOLDER_TEXT.test(stored.folder)
      ? { storedOn: { volume: stored.volume, folder: stored.folder } }
      : {};
  return { ok: true, keepAwake: value.keepAwake, canKeepAwake: value.canKeepAwake, ...storedOn };
}

/**
 * Why a take-in stopped. `offline`: the backend or the download can't be reached now. `refused`: this Mac or the account says no (another
 * account here, a Sylo that lives elsewhere or has history to move, a presence check that failed). `declined`, `throttled`, `busy`: the
 * sheet's (the person said no, three times lately, or a sheet is up). `failed`: it went wrong on this Mac. `unsupported`: this Mac or build
 * can't hold a Sylo.
 */
export const TAKE_IN_REFUSALS = ["offline", "refused", "declined", "throttled", "busy", "failed", "unsupported"] as const;
export type TakeInRefusal = (typeof TAKE_IN_REFUSALS)[number];

/**
 * What `home_take_in` answered: home; a head to post at the backend and ask again; a move to begin with the cloud Sylo (`begin`, its statement,
 * and the statement whose move ends first, `abort`); or why not, with the move to end at the cloud when one began (`abort`).
 */
export type TakeInAnswer =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "commit"; readonly head: Uint8Array }
  | { readonly ok: false; readonly code: "begin"; readonly statement: string; readonly abort?: string }
  | { readonly ok: false; readonly code: TakeInRefusal; readonly abort?: string; readonly reason?: string };

/**
 * What the cloud Sylo answered a move the page began (client protocol, rules 958 and 959), handed back to `home_take_in`: an end with the code
 * the cloud gave it (`timeout`, or why its export couldn't go on), which the Mac reads.
 */
export type Moved =
  | { readonly state: "ready"; readonly manifest: string; readonly storage: number; readonly activation: string }
  | { readonly state: "refused"; readonly code: string }
  | { readonly state: "aborted"; readonly code?: string };

const TOKEN_TEXT = /^[A-Za-z0-9_-]{1,87384}$/;
/** A move statement's id: 32 bytes in base64url. */
const MOVE_ID_TEXT = /^[A-Za-z0-9_-]{43}$/;

/** A stopped or begun take-in's answer (`readTakeInAnswer`): its statement, the move to end first, and the Mac's fixed reason. */
function stoppedOrBegun(value: Readonly<Record<string, unknown>>): TakeInAnswer {
  const abort = typeof value.abort === "string" && TOKEN_TEXT.test(value.abort) ? { abort: value.abort } : {};
  if (value.code === "begin") {
    return typeof value.statement === "string" && TOKEN_TEXT.test(value.statement)
      ? { ok: false, code: "begin", statement: value.statement, ...abort }
      : { ok: false, code: "failed" };
  }
  // The Mac's fixed reason, for the words of a move that can't go on (core/home/copy.ts), never anything of the person's.
  const reason = typeof value.reason === "string" && /^[a-z_]{1,32}$/.test(value.reason) ? { reason: value.reason } : {};
  return { ok: false, code: oneOf(TAKE_IN_REFUSALS, value.code) ?? "failed", ...abort, ...reason };
}

/** `home_take_in`'s answer; anything unrecognised is `failed`. */
export function readTakeInAnswer(value: unknown): TakeInAnswer {
  if (!isRecord(value)) {
    return { ok: false, code: "failed" };
  }
  if (value.ok === true) {
    return { ok: true };
  }
  if (value.code === "commit") {
    const head = typeof value.head === "string" ? decodeBase64url(value.head) : undefined;
    return head !== undefined && head.length > 0 ? { ok: false, code: "commit", head } : { ok: false, code: "failed" };
  }
  return stoppedOrBegun(value);
}

/** What a take-in needs of this device (core/device/this-device.ts `takeIn`), while it is on the session's account. */
export interface TakeInSource {
  /** This device's key set's name and the account's chain as it holds it, both public; undefined for a device that can't host. */
  who(): Promise<{ readonly tag: string; readonly heads: readonly Uint8Array[] } | undefined>;
  /** Posts the head the computer signed (backend API spec, rule 22): stored, refused for another head stored first, out of reach, or refused. */
  post(head: Uint8Array): Promise<"stored" | "conflict" | "offline" | "failed">;
}

/** Why a take-in wasn't cancelled. `committed`: too late, its head is stored or this Mac hosts. */
export const CANCEL_REFUSALS = ["committed", "offline", "busy", "unavailable", "unsupported"] as const;
/** A cancel's answer: with `abort`, the id of the statement whose move the page ends at the cloud (client protocol, rule 959). */
export type CancelAnswer = { readonly ok: true; readonly abort?: string } | { readonly ok: false; readonly code: (typeof CANCEL_REFUSALS)[number] };

/** `home_cancel`'s answer; anything unrecognised is `unavailable`, and an `abort` that isn't a statement's id is left out. */
export function readCancelAnswer(value: unknown): CancelAnswer {
  if (!isRecord(value)) {
    return { ok: false, code: "unavailable" };
  }
  if (value.ok !== true) {
    return { ok: false, code: oneOf(CANCEL_REFUSALS, value.code) ?? "unavailable" };
  }
  return typeof value.abort === "string" && MOVE_ID_TEXT.test(value.abort) ? { ok: true, abort: value.abort } : { ok: true };
}

/** A switch's answer (`home_updates`, `home_keep_awake`, `home_update_needed`); anything unrecognised is `unavailable`. */
export function readSwitchAnswer(value: unknown): SwitchAnswer {
  if (!isRecord(value)) {
    return { ok: false, code: "unavailable" };
  }
  if (value.ok === true) {
    return { ok: true };
  }
  return { ok: false, code: oneOf(SWITCH_REFUSALS, value.code) ?? "unavailable" };
}

/** Why a leave stopped: the sheet's answer, a refusal with the Mac's fixed reason (`too_big`, `expired`, `committed`…), or no host. */
export const LEAVE_REFUSALS = ["declined", "throttled", "busy", "refused", "failed", "unsupported"] as const;

/**
 * `home_leave`'s answer (home spec, rule 65): `ok` once the move is done on the Mac that hosts, or with `head` from another Mac (the head
 * without the home, for the page to post); `commit` with the head the page posts and then asks again; or why it stopped.
 */
export type LeaveAnswer =
  | { readonly ok: true; readonly head?: Uint8Array }
  | { readonly ok: false; readonly code: "commit"; readonly head: Uint8Array }
  | { readonly ok: false; readonly code: (typeof LEAVE_REFUSALS)[number]; readonly reason?: string };

/** `home_leave`'s answer; anything unrecognised is `failed`. */
export function readLeaveAnswer(value: unknown): LeaveAnswer {
  if (!isRecord(value)) {
    return { ok: false, code: "failed" };
  }
  const head = typeof value.head === "string" ? decodeBase64url(value.head) : undefined;
  if (value.ok === true) {
    return head === undefined || head.length === 0 ? { ok: true } : { ok: true, head };
  }
  if (value.code === "commit") {
    return head !== undefined && head.length > 0 ? { ok: false, code: "commit", head } : { ok: false, code: "failed" };
  }
  const reason = typeof value.reason === "string" && /^[a-z_]{1,32}$/.test(value.reason) ? { reason: value.reason } : {};
  return { ok: false, code: oneOf(LEAVE_REFUSALS, value.code) ?? "failed", ...reason };
}

/** What the page asks of a leave: this device's key set and the account's chain, both public; `remove` the computer too; or a word on one. */
export interface LeaveAsk {
  readonly tag: string;
  readonly heads: readonly Uint8Array[];
  readonly remove?: boolean;
  /**
   * The cloud's word that it has the Sylo back (client protocol, rule 997): the package it took and what it has left to put back and set aside,
   * which the computer takes only for its own leave's package with neither left (refused `not_back` otherwise); or the person stays before the head.
   */
  readonly back?: { readonly package?: string; readonly left: number; readonly aside: number; readonly partial?: true };
  readonly stay?: boolean;
}

/** The page's home: how it stands, taking your Sylo in and giving that up, and "Update automatically". */
export interface Home {
  status(): Promise<HomeStatus>;
  /**
   * Takes your Sylo in on this Mac for the device whose key set `tag` names, on the account's chain `heads` (public, checked by the Mac), with
   * what the cloud Sylo answered the move this page began, when it began one.
   */
  takeIn(tag: string, heads: readonly Uint8Array[], moved?: Moved): Promise<TakeInAnswer>;
  cancel(): Promise<CancelAnswer>;
  setAutoUpdate(auto: boolean): Promise<SwitchAnswer>;
  /** The settings of the Mac that hosts (`home_settings`): where your Sylo is stored and whether the Mac is held awake. */
  settings(): Promise<HomeSettingsAnswer>;
  /** The switch that keeps this Mac awake while it hosts (`home_keep_awake`): applied at once. */
  setKeepAwake(on: boolean): Promise<SwitchAnswer>;
  /** This window was refused as too old: on the Mac that hosts, its agent updates the app; anywhere else `not_home`. */
  updateNeeded(): Promise<SwitchAnswer>;
  /** The move back to the cloud (`home_leave`): from the Mac that hosts, or without the computer from another Mac. */
  leave(ask: LeaveAsk): Promise<LeaveAnswer>;
}

/** The home over `invoke`; with none (a phone, a browser tab), `status` is no answer and the switch `unsupported`, and nothing is sent. */
export function homeOver(invoke: HomeInvoke | undefined): Home {
  // Without a host there is nothing to send to: the answer is none.
  const send: HomeInvoke = invoke ?? (() => Promise.resolve(undefined));
  const ask = async (command: HomeCommand, args: Readonly<Record<string, unknown>>): Promise<unknown> => {
    try {
      return await send(command, args);
    } catch {
      return undefined;
    }
  };
  return {
    status: async () => readHomeStatus(await ask("home_status", {})),
    takeIn: async (tag, heads, moved) =>
      invoke === undefined
        ? { ok: false, code: "unsupported" }
        : readTakeInAnswer(await ask("home_take_in", { tag, heads: heads.map(encodeBase64url), ...(moved === undefined ? {} : { moved }) })),
    cancel: async () => (invoke === undefined ? { ok: false, code: "unsupported" } : readCancelAnswer(await ask("home_cancel", {}))),
    setAutoUpdate: async (auto) => (invoke === undefined ? { ok: false, code: "unsupported" } : readSwitchAnswer(await ask("home_updates", { auto }))),
    settings: async () => readHomeSettings(await ask("home_settings", {})),
    setKeepAwake: async (on) => (invoke === undefined ? { ok: false, code: "unsupported" } : readSwitchAnswer(await ask("home_keep_awake", { on }))),
    updateNeeded: async () => (invoke === undefined ? { ok: false, code: "unsupported" } : readSwitchAnswer(await ask("home_update_needed", {}))),
    leave: async ({ tag, heads, remove, back, stay }) =>
      invoke === undefined
        ? { ok: false, code: "unsupported" }
        : readLeaveAnswer(
            await ask("home_leave", {
              tag,
              heads: heads.map(encodeBase64url),
              ...(remove === true ? { remove } : {}),
              ...(back === undefined ? {} : { back: { ...(back.package === undefined ? {} : { package: back.package }), left: back.left, aside: back.aside } }),
              ...(stay === true ? { stay } : {}),
            }),
          ),
  };
}
