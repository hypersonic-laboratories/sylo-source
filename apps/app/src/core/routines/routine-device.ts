// This device's part in routines (key release spec, rules 38, 40, 44, 45 and 61; client protocol, rules 113 and 117): a routine intent signed
// for a card, its deposit put at the backend before the intent goes to your Sylo and its `intent` entry in the Unlock Log, renewals when epochs
// turn, deposits made again, and cancel statements sent to the edge's cancel route and kept for good. While the account's Sylo lives on a
// computer (its last head names a home), no deposit is made at all, at signing, at a renewal or again: the computer's keeper releases its keys,
// and nothing in our cloud may unwrap them. Every signature and seal is the crypto core's; this module picks what to sign and moves bytes.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ListedRoutine, RoutineCardFrame, Schedule } from "@sylo/protocol/client/frames";
import type { RoutineAllowance } from "@sylo/protocol/client/routine-allow";
import type { RoutineAsk, RoutineSigned, TaskAsk } from "../device/app-device.ts";
import { type FetchFn, proveRequest } from "../device/enroll.ts";
import { appendIntent, type LoggingDevice, type UnlockLogTarget } from "../device/unlock-log.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { isLookShaped } from "./look.ts";

/** What routines need from the crypto device: `AppDevice` has all of it, and the tests can stand in for it. */
export interface RoutineSigner extends LoggingDevice {
  signRoutine(card: RoutineAsk): Promise<RoutineSigned>;
  /** A routine card's allowances, decoded here (crypto objects spec, rule 216); undefined for an object this device can't read. */
  readAllowances(allow: string): readonly RoutineAllowance[] | undefined;
  signTask(ask: TaskAsk): Promise<RoutineSigned>;
  signRenewal(listed: ListedRoutine): RoutineSigned;
  needsRenewal(listed: ListedRoutine): boolean;
  deposit(intent: Uint8Array, recipient: Uint8Array): Uint8Array | undefined;
  signCancel(target: { readonly routine: string } | { readonly intent: Uint8Array }): Uint8Array | undefined;
  /**
   * What a kept cancel statement says of itself: whether it is this device's account's, and whether the last head of this device's chain still lists the key
   * that signed it. Undefined for bytes that are no statement.
   */
  readCancel(statement: Uint8Array): { readonly isOwn: boolean; readonly isSignerListed: boolean } | undefined;
  /** The heads of the account's chain this device holds after `seq`, oldest first: what an object whose pin is behind lacks (rule 66). */
  headsAfter(seq: number): readonly Uint8Array[];
  /** Whether the last head of this device's chain lists an epoch of `scope`, which an intent can name (crypto objects spec, rule 24). */
  hasEpoch(scope: string): boolean;
  /** Whether the last head of this device's verified chain names a home (crypto objects spec, rule 265): the Sylo lives on a computer. */
  livesAtHome(): boolean;
}

/** What the grant sheet's Allow signs for one schedule entry of an app: the schedule and scopes the app's own manifest gives (`appRoutineDrafts`). */
export interface AppRoutineDraft {
  readonly schedule: Schedule;
  readonly scopes: readonly string[];
}

/** The scopes an app's routine may name: its own records, and its files when the person allowed them. */
const APP_SCOPES: readonly string[] = ["core", "files"];

export interface RoutineTarget {
  /** The backend's origin, for deposits and the Unlock Log. */
  readonly origin: string;
  /** The person's backend token, renewed as it nears its end. */
  readonly backendToken: () => Promise<string>;
  /** The edge's https origin, whose cancel route takes no credential (backend API spec, rule 90). */
  readonly edgeOrigin: string;
  /**
   * The key-release Worker's newest recipient this build carries (key release spec, rule 5), or undefined where the build carries no key set
   * yet: routines are signed and sent without a deposit then, made once a build carries one and your Sylo says it's missing.
   */
  readonly recipient: Uint8Array | undefined;
  /** Where this device keeps the intents it signed and the cancel statements it sent. */
  readonly store: DeviceStore;
  /** Told the `seq` and hash of each Unlock Log entry the backend took (backend API spec, rule 71). */
  readonly kept?: UnlockLogTarget["kept"];
  /** This device's log pin, which each entry it logs carries (backend API spec, rule 75). */
  readonly pin?: UnlockLogTarget["pin"];
  readonly fetch?: FetchFn;
  readonly now?: () => number;
}

/** A routine intent or renewal ready for your Sylo: its bytes in base64url, its id, its routine, and whether the backend took its deposit. */
export type Prepared =
  | { readonly ok: true; readonly intent: string; readonly id: string; readonly routine: string; readonly deposited: boolean }
  | { readonly ok: false; readonly code: string };

/** How sending a cancel statement went: recorded by your Sylo, sent but not recorded yet (kept, sent again), or not sent. */
export type CancelSent = "recorded" | "kept" | "failed";

/** When the storage of each object that records cancel statements began, as `routines` lists them: the key-release Worker's and your Sylo's own. One not told is absent. */
export interface StorageStarts {
  readonly releases?: number;
  readonly sylo?: number;
}

export interface RoutineDevice {
  /**
   * Signs a routine intent for `card`, puts its deposit and logs it, ready to send: with the presence key, or, for a card that carries `look` and reads as a
   * routine that can only look (`isLookShaped`), with the background key and no check of the person. A `look` card that reads otherwise signs nothing.
   * `lease` adds `logins` to a routine that reads `profile` (client protocol, rule 113): the caller says it only where this device may name it (`mayNameLogins`).
   */
  sign(card: RoutineCardFrame, lease?: boolean): Promise<Prepared>;
  /** What a routine card's allowances object says, read on this device; undefined for one it can't read, or with no device. */
  readAllowances(allow: string): Promise<readonly RoutineAllowance[] | undefined>;
  /**
   * Signs a task intent for a `task_key` request with the presence key (key release spec, rule 69), puts its deposit and logs it, ready to send; `routine` in the result is
   * the task's id. Nothing is sent when the person cancels the check, this device can't make it, or the deposit isn't put (`no_deposit`).
   */
  signTask(ask: TaskAsk): Promise<Prepared>;
  /**
   * Signs the routine an app's grant sheet asks for with the presence key, puts its deposit and logs it, ready to send as `app_routine`: a draft the caller built from the
   * app's verified manifest. Nothing but `core` and `files` is ever named, and no allowances or skills, whatever the draft says.
   */
  signApp(draft: AppRoutineDraft): Promise<Prepared>;
  /** Signs a renewal of `listed`'s root silently, puts its deposit, ready to send. */
  renew(listed: ListedRoutine): Promise<Prepared>;
  /**
   * Signs a new intent for `listed` with the schedule the person set (client protocol, rule 992), puts its deposit and logs it, ready to send: the same routine,
   * scopes and allowances, with the background key and no check of the person when it only looks, and the presence key otherwise. A routine that names skills is
   * signed by no device yet, and one that is `look` and no longer reads as one signs nothing. `lease` is as for `sign`: a listed routine's scopes
   * never include `logins`, so an edit names it again only when asked to.
   */
  signEdit(listed: ListedRoutine, schedule: Schedule, lease?: boolean): Promise<Prepared>;
  /** Whether this device's last head lists newer epochs than `listed`'s newest intent names. */
  needsRenewal(listed: ListedRoutine): boolean;
  /** Makes the deposit of `listed`'s newest intent again, when this device signed it and kept it (rule 38). */
  redeposit(listed: ListedRoutine): Promise<boolean>;
  /** Stops a routine for good, or ends one of its intents, with a cancel statement sent to the edge's cancel route and kept for good. */
  cancel(target: { readonly routine: string } | { readonly intent: string }): Promise<CancelSent>;
  /**
   * Sends again each of this account's kept statements that the key-release Worker and your Sylo haven't both recorded, and that wasn't refused for good (crypto objects
   * spec, rule 98). `starts`, as `routines` lists them, sends every one of them again when one isn't the start this device saw last: that object lost its cancel records
   * (crypto objects spec, rule 100). One runs at a time; asked while one runs, a single one follows it, for the latest starts it was given.
   */
  resendCancels(starts?: StorageStarts): Promise<void>;
  /** Whether this device's chain lists an epoch of `logins` yet: it is added with the first copy of an "On its own" login, so an intent can name `logins` only after. */
  hasLoginsEpoch(): Promise<boolean>;
  /** Whether this device has signed a routine before: the first time, the card says who holds its keys. */
  hasSigned(): Promise<boolean>;
}

const INTENTS_KEY = "sylo.routines.intents";
const CANCELS_KEY = "sylo.routines.cancels";
const SINCE_KEY = "sylo.routines.since";
const SIGNED_KEY = "sylo.routines.signed";
/** The intents kept to make their deposits again: as many as there may be routines, twice over for their renewals. */
const MAX_INTENTS = 64;
/** The statements kept: for good, as the spec asks, within what a device store holds. */
const MAX_CANCELS = 256;
const REQUEST_TIMEOUT_MS = 15_000;

interface KeptCancel {
  readonly statement: string;
  readonly recorded: boolean;
  /** Refused with a code no later try changes (`isRefusedForGood`): kept, and sent again only to an object whose storage began anew. */
  readonly refused?: true;
}

/** What came of sending a statement: whether each object recorded it, and the code it was refused with: the key-release Worker's, or your Sylo's once that Worker has it. */
interface Delivered {
  readonly sylo: boolean;
  readonly keyrelease: boolean;
  readonly refusal?: string;
}

/** The storage starts this device saw last, the key-release Worker's (`since`) and your Sylo's own (`began`), and whose objects they are. */
interface SeenStarts {
  readonly account?: string;
  readonly since?: number;
  readonly began?: number;
}

/**
 * The scopes a routine intent names: the routine's own, and `logins` when asked for and the routine reads `profile` and does not only look (client protocol,
 * rule 113). `vault` is never named: a routine's scopes are the card's five names, and `logins` the one other the edge takes with them.
 */
function withLease(scopes: readonly string[], lease: boolean, look: boolean): readonly string[] {
  return lease && !look && scopes.includes("profile") && !scopes.includes("logins") ? [...scopes, "logins"] : scopes;
}

export function routineDevice(open: () => Promise<RoutineSigner | undefined>, target: RoutineTarget): RoutineDevice {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const now = target.now ?? Date.now;
  // The device each call opened last, so `needsRenewal` can compare synchronously.
  let opened: RoutineSigner | undefined;
  const signer = async (): Promise<RoutineSigner | undefined> => {
    opened = await open();
    return opened;
  };

  const keepIntent = async (id: string, intent: Uint8Array): Promise<void> => {
    const kept = { ...(await readJson<Record<string, string>>(target.store, INTENTS_KEY, {})), [id]: encodeBase64url(intent) };
    const entries = Object.entries(kept).slice(-MAX_INTENTS);
    await target.store.set(INTENTS_KEY, JSON.stringify(Object.fromEntries(entries)));
  };

  /** Puts a deposit at the backend (backend API spec, rule 100), with a request proof: whether it took it. */
  const putDeposit = async (device: RoutineSigner, intent: Uint8Array, deposit: Uint8Array): Promise<boolean> => {
    const path = "/v1/deposits";
    const body = JSON.stringify({ intent: encodeBase64url(intent), deposit: encodeBase64url(deposit) });
    try {
      const proof = await proveRequest(device, { method: "POST", target: path, body: new TextEncoder().encode(body), account: device.account() });
      const response = await send(`${target.origin}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${await target.backendToken()}`, "content-type": "application/json", "sylo-proof": encodeBase64url(proof) },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.body?.cancel();
      return response.status === 200;
    } catch {
      return false;
    }
  };

  /** Appends the intent's `intent` entry to the Unlock Log (backend API spec, rule 76): best effort, as for sessions. */
  const logIntent = async (device: RoutineSigner, intent: Uint8Array): Promise<void> => {
    const logTarget = {
      origin: target.origin,
      backendToken: target.backendToken,
      fetch: send,
      now,
      ...(target.kept === undefined ? {} : { kept: target.kept }),
      ...(target.pin === undefined ? {} : { pin: target.pin }),
    };
    // The log entry is a record, never a gate: a failure holds nothing back.
    await appendIntent(logTarget, device, intent).catch(() => 0);
  };

  /** Deposit put, then the log entry: the intent goes to your Sylo after its deposit (key release spec, rule 38). */
  const prepare = async (device: RoutineSigner, signed: RoutineSigned): Promise<Prepared> => {
    if (!signed.ok) {
      return signed;
    }
    const id = encodeBase64url(signed.id);
    await keepIntent(id, signed.intent);
    // A home's keeper releases its keys, so nothing is deposited for our cloud to unwrap (key release spec, rule 61).
    const deposit = target.recipient === undefined || device.livesAtHome() ? undefined : device.deposit(signed.intent, target.recipient);
    const deposited = deposit !== undefined && (await putDeposit(device, signed.intent, deposit));
    await logIntent(device, signed.intent);
    return { ok: true, intent: encodeBase64url(signed.intent), id, routine: signed.routine, deposited };
  };

  /** Posts one body to the edge's cancel route; your Sylo's and the key-release Worker's answers (rule 93), or undefined without one. */
  const postCancel = async (
    device: RoutineSigner,
    body: { readonly head?: string; readonly cancel?: string },
  ): Promise<{ readonly sylo?: Record<string, unknown>; readonly keyrelease?: Record<string, unknown> } | undefined> => {
    try {
      const response = await send(`${target.edgeOrigin}/v1/cancel/${encodeBase64url(device.account())}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const json: unknown = await response.json().catch(() => undefined);
      return typeof json === "object" && json !== null ? (json as Record<string, Record<string, unknown>>) : undefined;
    } catch {
      return undefined;
    }
  };

  /** Sends a statement, with the heads an object's pin lacks first when your Sylo or the key-release Worker says it can't place the statement's head (rule 98). */
  const deliver = async (device: RoutineSigner, statement: string): Promise<Delivered | undefined> => {
    let answer = await postCancel(device, { cancel: statement });
    const lacking = [answer?.sylo, answer?.keyrelease].filter((each) => each?.cancel === "unknown_bundle_head");
    if (lacking.length > 0) {
      for (const head of device.headsAfter(Math.min(...lacking.map(pinnedSeq)))) {
        await postCancel(device, { head: encodeBase64url(head) });
      }
      answer = await postCancel(device, { cancel: statement });
    }
    if (answer === undefined) {
      return undefined;
    }
    const [released, own] = [answer.keyrelease?.cancel, answer.sylo?.cancel];
    const refusal = released === "recorded" ? own : released;
    return {
      sylo: own === "recorded",
      keyrelease: released === "recorded",
      ...(typeof refusal === "string" && refusal !== "recorded" ? { refusal } : {}),
    };
  };

  const keptCancels = () => readJson<KeptCancel[]>(target.store, CANCELS_KEY, []);
  // One change at a time: a statement signed while others are being sent again is never written over.
  const changing = inTurn();
  const changeCancels = (change: (cancels: readonly KeptCancel[]) => readonly KeptCancel[]): Promise<void> =>
    changing(async () => target.store.set(CANCELS_KEY, JSON.stringify(change(await keptCancels()).slice(-MAX_CANCELS))));
  const read = (device: RoutineSigner, { statement }: KeptCancel) => device.readCancel(decodeBase64url(statement) ?? new Uint8Array());

  /** What is kept of a statement once `delivered` came back: recorded by both objects, refused for good, or as it was, to be sent again. */
  const standing = (device: RoutineSigner, kept: KeptCancel, delivered: Delivered | undefined): KeptCancel => {
    if (delivered?.keyrelease === true && delivered.sylo) {
      return { statement: kept.statement, recorded: true };
    }
    const isFinal = delivered?.refusal !== undefined && isRefusedForGood(delivered.refusal, read(device, kept)?.isSignerListed ?? true);
    return isFinal ? { ...kept, refused: true } : kept;
  };

  /** Counts every statement of the account as still to send when one of `starts` isn't the storage start seen last, and only then keeps them, so a stop between the two repeats it. */
  const seeStarts = async (device: RoutineSigner, starts: StorageStarts): Promise<void> => {
    const account = encodeBase64url(device.account());
    const saved = await readJson<SeenStarts>(target.store, SINCE_KEY, {});
    const seen: SeenStarts = saved.account === account ? saved : { account };
    const next: SeenStarts = {
      ...seen,
      ...(starts.releases === undefined ? {} : { since: starts.releases }),
      ...(starts.sylo === undefined ? {} : { began: starts.sylo }),
    };
    if (next.since === seen.since && next.began === seen.began) {
      return;
    }
    await changeCancels((cancels) => cancels.map((kept) => (read(device, kept)?.isOwn === true ? { statement: kept.statement, recorded: false } : kept)));
    await target.store.set(SINCE_KEY, JSON.stringify(next));
  };

  const sendUnrecorded = async (device: RoutineSigner): Promise<void> => {
    const settled = new Map<string, KeptCancel>();
    for (const kept of await keptCancels()) {
      // Another account's waits for this device to be on that account again: this one's objects would only refuse it.
      if (!kept.recorded && kept.refused !== true && read(device, kept)?.isOwn === true) {
        const after = standing(device, kept, await deliver(device, kept.statement));
        if (after !== kept) {
          settled.set(kept.statement, after);
        }
      }
    }
    if (settled.size > 0) {
      await changeCancels((cancels) => cancels.map((kept) => settled.get(kept.statement) ?? kept));
    }
  };

  const resend = async (starts: StorageStarts): Promise<void> => {
    const device = await signer();
    if (device === undefined) {
      return;
    }
    await seeStarts(device, starts);
    await sendUnrecorded(device);
  };
  let running: Promise<unknown> = Promise.resolve();
  let waiting: { starts: StorageStarts; readonly run: Promise<void> } | undefined;

  return {
    sign: async (card, lease = false) => {
      const device = await signer();
      if (device === undefined) {
        return { ok: false, code: "no_device" };
      }
      if (card.look === true && !isLookShaped(card)) {
        return { ok: false, code: "not_look" };
      }
      const ask: RoutineAsk = {
        schedule: card.schedule,
        scopes: withLease(card.scopes, lease, card.look === true),
        ...(card.routine === undefined ? {} : { routine: card.routine }),
        ...(card.allow === undefined ? {} : { allow: card.allow }),
        // The background key asks the person for nothing (crypto objects spec, rule 32), so it signs only what this device found look-shaped.
        ...(card.look === true ? { look: true as const } : {}),
      };
      const prepared = await prepare(device, await device.signRoutine(ask));
      if (prepared.ok) {
        await target.store.set(SIGNED_KEY, "1");
      }
      return prepared;
    },
    signApp: async (draft) => {
      const device = await signer();
      if (device === undefined) {
        return { ok: false, code: "no_device" };
      }
      if (!draft.scopes.includes("core") || !draft.scopes.every((scope) => APP_SCOPES.includes(scope))) {
        return { ok: false, code: "invalid_object" };
      }
      const prepared = await prepare(device, await device.signRoutine({ schedule: draft.schedule, scopes: draft.scopes }));
      if (prepared.ok) {
        await target.store.set(SIGNED_KEY, "1");
      }
      return prepared;
    },
    signTask: async (ask) => {
      const device = await signer();
      if (device === undefined) {
        return { ok: false, code: "no_device" };
      }
      const prepared = await prepare(device, await device.signTask(ask));
      // Unlike a routine's, a task's key has no later list to ask for its deposit again, so an intent whose deposit isn't there is not sent.
      return prepared.ok && !prepared.deposited && !device.livesAtHome() ? { ok: false, code: "no_deposit" } : prepared;
    },
    readAllowances: async (allow) => (await signer())?.readAllowances(allow),
    hasLoginsEpoch: async () => (await signer())?.hasEpoch("logins") === true,
    signEdit: async (listed, schedule, lease = false) => {
      const device = await signer();
      if (device === undefined) {
        return { ok: false, code: "no_device" };
      }
      const scopes = [...new Set(listed.scopes.map((named) => named.scope))];
      if (listed.skills !== undefined && listed.skills.length > 0) {
        return { ok: false, code: "skills" };
      }
      if (listed.look === true && !isLookShaped({ allow: listed.allow, scopes })) {
        return { ok: false, code: "not_look" };
      }
      const ask: RoutineAsk = {
        schedule,
        scopes: withLease(scopes, lease, listed.look === true),
        routine: listed.routine,
        ...(listed.allow === undefined ? {} : { allow: listed.allow }),
        ...(listed.look === true ? { look: true as const } : {}),
      };
      return prepare(device, await device.signRoutine(ask));
    },
    renew: async (listed) => {
      const device = await signer();
      return device === undefined ? { ok: false, code: "no_device" } : prepare(device, device.signRenewal(listed));
    },
    needsRenewal: (listed) => {
      // Synchronous: a device not opened yet has nothing to compare, and is asked again at the next list.
      return opened?.needsRenewal(listed) ?? false;
    },
    redeposit: async (listed) => {
      const device = await signer();
      const kept = (await readJson<Record<string, string>>(target.store, INTENTS_KEY, {}))[listed.intent];
      const intent = kept === undefined ? undefined : decodeBase64url(kept);
      const recipient = target.recipient;
      const deposit =
        device === undefined || intent === undefined || recipient === undefined || device.livesAtHome() ? undefined : device.deposit(intent, recipient);
      return device !== undefined && intent !== undefined && deposit !== undefined && (await putDeposit(device, intent, deposit));
    },
    cancel: async (cancelled) => {
      const device = await signer();
      const intent = "intent" in cancelled ? decodeBase64url(cancelled.intent) : undefined;
      const signed = device?.signCancel("routine" in cancelled ? { routine: cancelled.routine } : { intent: intent ?? new Uint8Array() });
      if (device === undefined || signed === undefined) {
        return "failed";
      }
      const statement = encodeBase64url(signed);
      const delivered = await deliver(device, statement);
      const kept = standing(device, { statement, recorded: false }, delivered);
      await changeCancels((cancels) => [...cancels, kept]);
      return delivered?.sylo === true ? "recorded" : "kept";
    },
    resendCancels: (starts = {}) => {
      if (waiting !== undefined) {
        waiting.starts = { ...waiting.starts, ...starts };
        return waiting.run;
      }
      const run = running.then(() => {
        const latest = waiting?.starts ?? {};
        waiting = undefined;
        return resend(latest);
      });
      waiting = { starts, run };
      running = run.catch(() => undefined);
      return run;
    },
    hasSigned: async () => (await target.store.get(SIGNED_KEY)) === "1",
  };
}

/**
 * Whether a statement refused with `code` is refused whenever it is sent: a bad signature stays one, and a signer the account's chain no longer lists stays unknown
 * (a removed device's keys are erased with it). While this device's own chain lists the signer, `unknown_key` is the object's chain being behind or forked, and may pass.
 */
function isRefusedForGood(code: string, isSignerListed: boolean): boolean {
  return code === "bad_signature" || (code === "unknown_key" && !isSignerListed);
}

/** The `seq` of the head an object's answer says it has pinned, or -1 for one with no pin. */
function pinnedSeq(answer: Record<string, unknown> | undefined): number {
  const pin = answer?.pin;
  const seq = typeof pin === "object" && pin !== null ? Reflect.get(pin, "seq") : undefined;
  return typeof seq === "number" ? seq : -1;
}

/** Runs each piece of work given to it after the one before it has ended, however that ended. */
function inTurn(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const run = last.then(work, work);
    last = run.catch(() => undefined);
    return run;
  };
}

async function readJson<T>(store: DeviceStore, key: string, fallback: T): Promise<T> {
  const text = await store.get(key);
  if (text === undefined) {
    return fallback;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
