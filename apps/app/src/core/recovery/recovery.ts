// Recovery words for the screens (backend API spec, rules 95 to 98): whether the account has them, new ones shown on a device that holds the
// account root key with the step that saves their wrap, and this device joining the account with them. The words live only in what a screen
// holds while it shows or reads them: never stored, logged, put in an error or sent. Only their wrap, which the crypto core seals, leaves.
import type { Custody, JoinInput, JoiningDevice, JoinRefusal } from "../device/app-device.ts";
import type { DevicePlatform, DeviceProblem } from "../device/enroll.ts";
import type { LineReader, LineSource, OnLine, TakenLine } from "../people/own-line.ts";
import { rotationRoutes } from "../rotation/backend.ts";
import { type Commitment, type Committed, type CommittingDevice, canCommit, commitExisting, commitmentOf, commitWords } from "../rotation/commit.ts";
import { placeOf } from "../rotation/standing.ts";
import { commitPrompt } from "../rotation/words.ts";
import { BackendRefused, type BackendTarget, BackendUnreachable, fetchChain, fetchWrap, postHead, registerDevice, storeWrap } from "./backend.ts";
import type { KeepResult, SavedKit } from "./kit-store.ts";
import { readWords, type WordsProblem } from "./words.ts";

/** Whether the account has recovery words: none yet, made at a time, or unknown when the backend couldn't say. */
export type RecoveryStatus = { readonly kind: "none" } | { readonly kind: "made"; readonly at: number } | { readonly kind: "unknown" };

/** Why words weren't saved: the backend couldn't be reached, or it refused them (the account didn't take them, so they don't work). */
export type SaveProblem = "network" | "refused";

export type SaveResult = { readonly ok: true } | { readonly ok: false; readonly problem: SaveProblem };

/** New words on screen, and the step that saves their wrap, after which they are the account's words and the old ones stop working. */
export interface ShownWords {
  readonly words: readonly string[];
  save(): Promise<SaveResult>;
  /**
   * Saves these words in the phone's credential store (`Recovery.kit`) as the account's Emergency Kit, replacing any. Only after `save()` succeeded:
   * the Kit never holds words the account may not have taken, so it answers `{ ok: false }` and writes nothing before then (and after a save the
   * account refused, or one that failed on the network). A save that went through and a keep that then fails leave the Kit as it was (old words,
   * which no longer open the account), and the caller says so.
   */
  keep?(): Promise<KeepResult>;
}

/** Why joining failed, in what the person is told: the words as typed, words that aren't the account's, an account without words, or neither. */
export type JoinProblem =
  | WordsProblem
  | { readonly kind: "mismatch" }
  | { readonly kind: "no-words" }
  | { readonly kind: "network" }
  | { readonly kind: "refused" };

export type JoinResult = { readonly ok: true } | { readonly ok: false; readonly problem: JoinProblem };

export interface Recovery {
  status(): Promise<RecoveryStatus>;
  /** New words for this device's account, or undefined where this device can't make them. */
  show(): Promise<ShownWords | undefined>;
  /** Joins this device to the account the session names, with the words the person typed. */
  join(text: string): Promise<JoinResult>;
  /** Where this device's keys are and what an approval asks for, for the page that shows the words; undefined where it can't say. */
  custody?(): Promise<Custody | undefined>;
  /** Why this phone couldn't make its device, which it needs for words, or undefined when it has one. */
  deviceProblem?(): Promise<DeviceProblem | undefined>;
  /** The Emergency Kit saved for this session's account in the phone's credential store, or undefined where there is no store (the web, the desktop app). */
  kit?: SavedKit;
  /**
   * Where the account's recovery words stand on this device (crypto objects spec, rules 330 and 343): on record, due to be put there by
   * this device, or not on record with nothing here that may sign for them.
   */
  commitment?(): Promise<Commitment>;
  /**
   * Puts on record the words the account already has, from the Emergency Kit saved on this phone, after one check of the person: nothing is
   * shown or typed. `no_kit` where the phone holds none; the words then come from the person, or new ones are made (`show`).
   */
  commitSaved?(): Promise<Committed>;
  /**
   * Why this device shows no new words though it could make them: `elsewhere` when the account's words are on record and nothing here may
   * sign their replacement (a browser, the desktop app, a phone whose key the account doesn't trust), so new ones would be refused. The
   * screen then says where to do it instead of showing words that can't be saved.
   */
  wordsBlock?(): Promise<"elsewhere" | undefined>;
  /** Reads the account's chain again, so what this device says of its words is the newest: another device may have committed them. */
  readChain?(): Promise<void>;
}

/** This device as recovery needs it: the crypto core's work, behind an interface the tests stand in for. */
export interface WordsDevice extends CommittingDevice {
  account(): Uint8Array;
  recoveryWords(): { readonly words: string; readonly wrap: Uint8Array } | undefined;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array;
}

export interface RecoveryDevices {
  /** This device now, or undefined where the crypto core can't run. */
  current(): Promise<WordsDevice | undefined>;
  /** A device made from the account's chain, the words and the wrap, kept nowhere yet. */
  join(input: JoinInput): Promise<{ readonly ok: true; readonly joining: JoiningDevice } | JoinRefusal>;
  /** Keeps a device whose head the backend stored as this device from now on. */
  joined(joining: JoiningDevice): Promise<void>;
}

/** The core's codes that mean the words don't open this account's wrap (crypto objects spec, rules 30, 41 and 90). */
const MISMATCH: ReadonlySet<string> = new Set(["bad_checksum", "wrong_recipient", "open_failed", "key_mismatch", "wrong_context"]);
/** Another device's head landing between the fetch and the post: fetched again and signed on top of it, this many times at most. */
const ATTEMPTS = 3;

export function createRecovery(input: {
  readonly target: BackendTarget;
  readonly devices: RecoveryDevices;
  readonly platform: DevicePlatform;
  /** Told once this device joined the account. */
  readonly onJoined?: () => void;
  readonly custody?: () => Promise<Custody | undefined>;
  readonly deviceProblem?: () => Promise<DeviceProblem | undefined>;
  readonly kit?: SavedKit;
  /** Told a failed save's code, content-free (`put_ark_wrap:404:no_bundle`, `put_ark_wrap:unreachable`). */
  readonly reportSave?: (code: string) => void;
  /**
   * Whether this build puts recovery words on record (the app's `RELEASE.lockOut`). Off or left out, saving words stores their wrap as
   * it always did, with no head, and nothing asks for words to be committed.
   */
  readonly commits?: boolean;
  /**
   * Where the build reads the account's line (`RELEASE.peers`): `takeLine` takes it, checked against this device's chain, before words are
   * put on record; `joinLine` reads it for a device that is joining by the words and has no chain of its own yet (the core checks it against
   * the chain it joins before anything is signed), or gives the code it wasn't read with. Left out, both are made as they always were.
   */
  readonly takeLine?: (device: LineReader) => Promise<TakenLine>;
  readonly joinLine?: () => Promise<OnLine | { readonly code: string }>;
}): Recovery {
  const { target, devices, platform } = input;
  /** How a commitment by `device` takes the account's served line before it signs; undefined where this build reads none. */
  const lineOf = (device: WordsDevice): { readonly line?: LineSource } => {
    const take = input.takeLine;
    // bound: the device reads its own chain to check the line
    const check = device.checkLine?.bind(device);
    return take === undefined || check === undefined
      ? {}
      : { line: () => take({ account: () => device.account(), checkLine: (statements) => check(statements) }) };
  };
  // every commitment asks this: a build that doesn't commit is, for that, no phone
  const isPhone = input.commits === true && placeOf(platform) === "phone";
  const routes = rotationRoutes(target);
  const chain = () => fetchChain(target).catch(() => undefined);
  /** New words put on record with their wrap, in one head; a failure is told by its content-free code. */
  const commitShown = async (device: WordsDevice, made: { readonly words: string; readonly wrap: Uint8Array }): Promise<SaveResult> => {
    const committed = await commitWords({ device, routes, chain, words: made.words, wrap: made.wrap, prompt: commitPrompt(), ...lineOf(device) });
    if (committed.ok) {
      return { ok: true };
    }
    input.reportSave?.(`commit_words:${committed.code}`);
    return { ok: false, problem: committed.code === "network" ? "network" : "refused" };
  };
  /** Words on record that nothing on this device may replace (crypto objects spec, rule 330): no words are shown here. */
  const isElsewhere = (device: WordsDevice | undefined): boolean => device?.commitsRecovery?.() === true && !canCommit(device, isPhone);
  const readChain = async (): Promise<void> => {
    const [device, heads] = await Promise.all([devices.current(), chain()]);
    if (heads !== undefined) {
      await device?.adoptChain?.(heads);
    }
  };
  return {
    readChain,
    wordsBlock: async () => (isElsewhere(await devices.current()) ? "elsewhere" : undefined),
    commitment: async () => {
      if (input.commits !== true) {
        // nothing asks for words to be put on record in a build that doesn't put them there
        return "unable";
      }
      // the newest chain says: a second phone doesn't ask for words the first already put on record
      await readChain();
      return commitmentOf(await devices.current(), isPhone);
    },
    commitSaved: async () => {
      const device = input.commits === true ? await devices.current() : undefined;
      const words = device === undefined ? undefined : await input.kit?.find();
      if (device === undefined || words === undefined) {
        return { ok: false, code: device === undefined ? "unavailable_here" : "no_kit" };
      }
      return commitExisting({ device, routes, chain, words, prompt: commitPrompt(), ...lineOf(device) });
    },
    ...(input.custody === undefined ? {} : { custody: input.custody }),
    ...(input.deviceProblem === undefined ? {} : { deviceProblem: input.deviceProblem }),
    ...(input.kit === undefined ? {} : { kit: input.kit }),
    status: async () => {
      try {
        const kept = await fetchWrap(target);
        return kept === undefined ? { kind: "none" } : { kind: "made", at: kept.at };
      } catch {
        return { kind: "unknown" };
      }
    },
    show: async () => {
      const device = await devices.current();
      const made = isElsewhere(device) ? undefined : device?.recoveryWords();
      if (device === undefined || made === undefined) {
        return undefined;
      }
      const prove = (request: { readonly method: string; readonly target: string; readonly body: Uint8Array }) =>
        device.requestProof({ ...request, account: device.account() });
      const kit = input.kit;
      // Whether the account took these words' wrap: the Kit is only ever written after it, so it never holds words the account may not have.
      let accountTook = false;
      return {
        words: made.words.split(" "),
        save: async () => {
          // the account already took these words: a retry after the Kit failed is not sent again, so a refusal or a dropped connection on a
          // second try is never read as these words not being saved (they are, and the old ones no longer work)
          if (accountTook) {
            return { ok: true };
          }
          // On a phone whose key the account trusts, the words go on record with their wrap, in one head (crypto objects spec, rule 330):
          // from then on they can sign "Remove and lock out", and no wrap is stored on its own (backend API spec, rule 196).
          if (canCommit(device, isPhone)) {
            const committed = await commitShown(device, made);
            accountTook = committed.ok;
            return committed;
          }
          try {
            await storeWrap(target, made.wrap, prove);
            accountTook = true;
            return { ok: true };
          } catch (error) {
            const failed = saveFailure(error);
            input.reportSave?.(failed.code);
            // A save whose answer was lost may have landed: the account is read, and words whose wrap it serves are the account's, so the
            // Kit is not left on old words that no longer work. Only the exact wrap counts; an unreadable account is still a network failure.
            if (failed.problem === "network" && (await serves(target, made.wrap))) {
              accountTook = true;
              return { ok: true };
            }
            return { ok: false, problem: failed.problem };
          }
        },
        ...(kit === undefined
          ? {}
          : {
              keep: async () => {
                // never a Kit that only stays on this phone: it would replace one that is backed up, and be lost with the phone
                if (!accountTook || (await kit.availability()) !== "synced") {
                  return { ok: false };
                }
                const result = await kit.save(made.words);
                // a store that keeps it on this phone only would lose it with the phone: that is not a saved Kit
                return result.ok && result.keeping !== "synced" ? { ok: false } : result;
              },
            }),
      };
    },
    join: async (text) => {
      const read = readWords(text);
      if (!read.ok) {
        return { ok: false, problem: read.problem };
      }
      let joined: Awaited<ReturnType<typeof joinWith>>;
      try {
        // a build that puts words on record also has a words-join sign for its own head with them (crypto objects spec, rule 334)
        joined = await joinWith(target, devices, read.words, input.commits === true, input.joinLine);
      } catch (error) {
        if (error instanceof BackendUnreachable) {
          return { ok: false, problem: { kind: "network" } };
        }
        throw error;
      }
      if (!joined.ok) {
        return joined;
      }
      // The head is stored and the device kept: it is on the account whatever its registration, which says only what platform it runs on.
      const { joining } = joined;
      await registerDevice(
        target,
        joining.id,
        platform,
        (request) => joining.requestProof({ ...request, account: joining.account() }),
        joining.coreVersion,
      ).catch(() => false);
      input.onJoined?.();
      return { ok: true };
    },
  };
}

/** Whether the account serves exactly this wrap now (false when it serves another, none, or can't be read). */
async function serves(target: BackendTarget, wrap: Uint8Array): Promise<boolean> {
  try {
    const served = await fetchWrap(target);
    return served !== undefined && served.wrap.length === wrap.length && served.wrap.every((byte, index) => byte === wrap[index]);
  } catch {
    return false;
  }
}

/** What a failed save was, and its content-free code: the backend's refusal, no answer from it, or this device unable to prove the request. */
function saveFailure(error: unknown): { readonly problem: SaveProblem; readonly code: string } {
  if (error instanceof BackendRefused) {
    return { problem: "refused", code: error.code };
  }
  if (error instanceof BackendUnreachable) {
    return { problem: "network", code: error.code.startsWith("put_ark_wrap:") ? error.code : `put_ark_wrap:${error.code}` };
  }
  const name = error instanceof Error && /^\w{1,30}$/.test(error.name) ? error.name : "Error";
  return { problem: "refused", code: `put_ark_wrap:device:${name}` };
}

/** The head dropping a lapsed web entry, when one lapsed (crypto objects spec, rule 251), then the head adding the device: the first answer that is not `stored`. */
async function postJoin(target: BackendTarget, joining: JoiningDevice): ReturnType<typeof postHead> {
  const lead = joining.lead === undefined ? "stored" : await postHead(target, joining.lead);
  if (lead !== "stored") {
    return lead;
  }
  // a join the words signed for moves the trusted set: on an account that has a line it goes with its statement, in the one request
  return joining.line === undefined ? postHead(target, joining.head) : postHead(target, joining.head, joining.line);
}

/**
 * What a join is asked beyond the chain, the words and the wrap: `trust` where the words sign for its head, with the account's served
 * line where the build reads one; the code when the line couldn't be read. Any other join asks nothing more.
 */
async function lineToJoin(
  trust: boolean,
  joinLine: (() => Promise<OnLine | { readonly code: string }>) | undefined,
): Promise<{ readonly trust?: true; readonly line?: OnLine } | { readonly code: string }> {
  if (!trust) {
    return {};
  }
  const line = await joinLine?.();
  if (line !== undefined && "code" in line) {
    return line;
  }
  return line === undefined ? { trust: true } : { trust: true, line };
}

type Joined = { readonly ok: true; readonly joining: JoiningDevice } | { readonly ok: false; readonly problem: JoinProblem };

/**
 * What a join the device didn't make comes to: `again` for a line that doesn't state the chain while tries are left (a head may have
 * landed between the two reads, so both are read again), the words not being the account's, or refused.
 */
function refusedJoin(code: string, isLast: boolean): Joined | "again" {
  if (code === "line_mismatch" && !isLast) {
    return "again";
  }
  return { ok: false, problem: MISMATCH.has(code) ? { kind: "mismatch" } : { kind: "refused" } };
}

/** The joining device's head stored, and the device kept; `again` when another head took its place; dropped when it was refused. */
async function storeJoin(target: BackendTarget, devices: RecoveryDevices, joining: JoiningDevice): Promise<Joined | "again"> {
  const posted = await postJoin(target, joining).catch((error: unknown) => {
    joining.drop();
    throw error;
  });
  if (posted === "stored") {
    await devices.joined(joining);
    return { ok: true, joining };
  }
  joining.drop();
  return posted === "conflict" ? "again" : { ok: false, problem: { kind: "refused" } };
}

// Rule 98's steps 2 to 4: the chain and the wrap, the device the core makes from them, and its head stored; on another device's head landing
// first, all again on the newer chain.
async function joinWith(
  target: BackendTarget,
  devices: RecoveryDevices,
  words: string,
  trust: boolean,
  joinLine?: () => Promise<OnLine | { readonly code: string }>,
): Promise<{ readonly ok: true; readonly joining: JoiningDevice } | { readonly ok: false; readonly problem: JoinProblem }> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const [heads, kept] = await Promise.all([fetchChain(target), fetchWrap(target)]);
    if (kept === undefined) {
      return { ok: false, problem: { kind: "no-words" } };
    }
    // Only a join the words sign for can move the line, so only that one reads it. Not read, nothing is signed: a head made without
    // its statement would be refused, and the person tries again.
    const line = await lineToJoin(trust, joinLine);
    if ("code" in line) {
      return { ok: false, problem: { kind: line.code === "network" ? "network" : "refused" } };
    }
    const made = await devices.join({ heads, words, wrap: kept.wrap, ...line });
    const joined = made.ok ? await storeJoin(target, devices, made.joining) : refusedJoin(made.code, attempt === ATTEMPTS - 1);
    if (joined !== "again") {
      return joined;
    }
  }
  return { ok: false, problem: { kind: "refused" } };
}
