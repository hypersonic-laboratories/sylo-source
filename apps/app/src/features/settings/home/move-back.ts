/**
 * The move back to the cloud as one set of steps, from the press to the cloud saying it has everything (the home spec, rules 65 to 67; client
 * protocol, rule 997): the computer's steps from its own `home_status` in its own window (the keys, the pause, the package sent with its counts,
 * the hand-over), then the cloud's from `home_back_progress` (importing, putting things back with what is left and set aside, done), read the same
 * way by the window that is leaving and by the person's other devices, which see the computer's part only as the relay's `leaving`. "In the cloud"
 * is said only once the cloud's word is whole for this move's own package, or once a cloud whose copy stayed whole, which tells nothing, has
 * synced with nothing to bring back. Where it can't go on by itself and nothing is lost, it says so
 * (`stuck`). Pure, so it runs against fakes (move-back.test.ts):
 *
 *   moveBack({ leave, steps, back, view, asking })   { now: "upload", done: ["keys", "pause"], upload: {...}, whole: false }
 */
import type { HomeState } from "@sylo/protocol/client/home";
import type { HomeLeave, HomeLeaveUpload } from "../../../core/desktop/home-commands.ts";
import { BACK_WORDS, backStepWords, backStuckLine, leaveRefusedLine, puttingBackWords, uploadWords } from "../../../core/home/copy.ts";
import type { HomeBackSteps, HomeBackWord } from "../../../core/home/transport.ts";

/** The steps of a move back, in order: the computer's four, then the cloud's three. */
export const BACK_STEPS = ["keys", "pause", "upload", "handover", "importing", "putting_back", "done"] as const;
export type BackStep = (typeof BACK_STEPS)[number];

/**
 * Where a move back can't go on by itself, with nothing lost: records set aside the cloud keeps trying (`aside`), an older package taken in place of
 * the move's own (`other`) or none (`none`), so the computer keeps its copy; or this computer can't read its own leave record (`unreadable`).
 */
export type BackStuck = "aside" | "other" | "none" | "unreadable";

export interface MoveBack {
  /** The step under way, or `done` once the cloud's part ended. */
  readonly now: BackStep;
  /** The steps finished: every one before `now`, and `done` too once the cloud has it all. */
  readonly done: readonly BackStep[];
  /** While the computer sends its package: what it sent so far (its own window only). */
  readonly upload?: HomeLeaveUpload;
  /** While the cloud puts things back: what is left and set aside, the scopes it waits on a device for, and whether it tries again by itself. */
  readonly left?: number;
  readonly aside?: number;
  readonly asked?: readonly string[];
  readonly retrying?: true;
  /**
   * The cloud has it all: its word is whole for this move's own package, or it synced with nothing to bring back (`quiet`). Only then is the Sylo
   * said to be in the cloud.
   */
  readonly whole: boolean;
  readonly stuck?: BackStuck;
  /** A move that stopped short before its head, with its reason: nothing moved, and the person may try again. */
  readonly failed?: string;
}

export interface MoveBackInput {
  /** This computer's leave, from `home_status`, in its own window. */
  readonly leave?: HomeLeave;
  /** A leave record there that this computer can't read. */
  readonly leaveUnreadable?: boolean;
  /** The press is being answered here: the sheet, the check and the agent's first steps, before a record says where it stands. */
  readonly asking?: boolean;
  /** Why the window's own run stopped, when it did. */
  readonly refused?: string;
  /** This device's view: where its chain says the Sylo lives, and the relay's state. */
  readonly view?: { readonly where: "cloud" | "home"; readonly state: HomeState };
  /** The cloud's steps, and its word once back. */
  readonly steps?: HomeBackSteps;
  readonly back?: HomeBackWord;
  /**
   * The cloud has synced this device in full, past any hold, and told neither steps nor a word for a while: what a cloud whose copy stayed whole
   * (the computer never took the tail) does, as it brings nothing back.
   */
  readonly quiet?: boolean;
}

/** The computer's step for each of its leave's steps before its head. */
const LEAVE_AT: Readonly<Record<"keys" | "hold" | "package" | "commit", BackStep>> = { keys: "keys", hold: "pause", package: "upload", commit: "handover" };

/** A move standing at `now`, every step before it done. */
function at(now: BackStep, rest: Omit<MoveBack, "now" | "done" | "whole"> = {}): MoveBack {
  return { now, done: BACK_STEPS.slice(0, BACK_STEPS.indexOf(now)), whole: false, ...rest };
}

/** The computer's part, from its own leave before the head, or the press under way with no record yet. */
function computerPart(input: MoveBackInput): MoveBack | undefined {
  const { leave, asking, refused } = input;
  if (leave?.step === "left" || leave?.step === "wipe") {
    return undefined;
  }
  const step = leave === undefined ? "keys" : LEAVE_AT[leave.step];
  // A record at the keys with its reason is a leave that stopped short: nothing moved. While the person presses again it is under way anew.
  const failed = asking === true ? undefined : (refused ?? (leave?.step === "keys" ? leave.code : undefined));
  if (asking !== true && failed === undefined && step === "keys") {
    return undefined;
  }
  const upload = step === "upload" && leave?.upload !== undefined ? { upload: leave.upload } : {};
  return at(step, { ...upload, ...(failed === undefined ? {} : { failed }) });
}

/**
 * Whether a word with counts names this leave's own package with nothing left or set aside, taken whole: a partial take-in, the package's records
 * alone beside a Sylo that ran meanwhile, isn't (as the agent takes it: core/desktop/home-back.ts).
 */
function wordIsWhole(back: HomeBackWord | undefined, leave: HomeLeave): boolean {
  return back?.left === 0 && back.aside === 0 && back.partial !== true && leave.package !== undefined && back.package === leave.package;
}

/** The cloud's part: from its steps, or from its word alone where its build tells none. `unreadable`: this computer keeps its copy whatever it says. */
function cloudPart(input: MoveBackInput, unreadable: boolean): MoveBack {
  const { leave, back } = input;
  // Steps told before this leave began are an earlier move's, still in the cloud's sync: this one's come later.
  const steps = input.steps !== undefined && leave?.since !== undefined && input.steps.at < leave.since ? undefined : input.steps;
  const kept = unreadable ? { stuck: "unreadable" as const } : {};
  if (steps === undefined) {
    if (back === undefined) {
      // A held cloud sends no sync, so a quiet one has let go of its hold with nothing to put back: it had the Sylo whole all along.
      if (unreadable) {
        return input.quiet === true ? at("done", kept) : at("importing", kept);
      }
      return leave?.back === true || input.quiet === true ? { now: "done", done: [...BACK_STEPS], whole: true } : at("importing");
    }
    const counts = { left: back.left ?? 0, aside: back.aside ?? 0 };
    if (counts.aside > 0 || counts.left > 0) {
      return at("putting_back", { ...counts, ...(counts.aside > 0 ? { stuck: "aside" as const } : kept) });
    }
    // In the leaving window, whole only for this leave's own package; elsewhere, with no steps to say which, any word with nothing left, as before.
    const own = leave === undefined || leave.back || wordIsWhole(back, leave);
    if (unreadable) {
      return at("done", { ...counts, stuck: "unreadable" });
    }
    if (!own) {
      // A time with no package is the copy the cloud kept from a move in (the client protocol, rule 997): an earlier copy, not a fresh start.
      return at("done", { ...counts, stuck: back.package === undefined && back.from === undefined ? "none" : "other" });
    }
    return { now: "done", done: [...BACK_STEPS], ...counts, whole: true };
  }
  const retrying = steps.retrying === true ? { retrying: true as const } : {};
  if (steps.stage === "importing") {
    return at("importing", { ...retrying, ...kept });
  }
  const counts = { left: steps.left ?? 0, aside: steps.aside ?? 0 };
  if (steps.stage === "putting_back" || counts.left > 0 || counts.aside > 0) {
    const asked = steps.asked === undefined ? {} : { asked: steps.asked };
    return at("putting_back", { ...counts, ...asked, ...retrying, ...(counts.aside > 0 ? { stuck: "aside" as const } : kept) });
  }
  if (unreadable) {
    return at("done", { ...counts, stuck: "unreadable" });
  }
  if (steps.taken !== "move") {
    return at("done", { ...counts, stuck: steps.taken === "none" ? "none" : "other" });
  }
  return { now: "done", done: [...BACK_STEPS], ...counts, whole: true };
}

/**
 * Where a move back stands, or undefined where none is under way or was told: this computer's leave and the cloud's steps in the leaving window,
 * the relay's `leaving` and the cloud's steps on any other device.
 */
export function moveBack(input: MoveBackInput): MoveBack | undefined {
  const { leave, view } = input;
  const beforeHead = leave === undefined ? input.asking === true || input.refused !== undefined : leave.step !== "left" && leave.step !== "wipe";
  if (beforeHead) {
    return computerPart(input);
  }
  // Another device while the chain still names the computer: the relay says it is leaving, and its own steps aren't seen from here.
  if (leave === undefined && view?.where === "home") {
    return view.state === "leaving" ? at("upload") : undefined;
  }
  const unreadable = input.leaveUnreadable === true && view?.where === "cloud";
  if (leave === undefined && input.steps === undefined && input.back === undefined && !unreadable) {
    return undefined;
  }
  return cloudPart(input, unreadable);
}

/** What this device has seen of its connection since its chain last turned: where the chain says the Sylo lives, and whether its sync is the cloud's. */
export interface CloudSync {
  readonly where: "cloud" | "home" | undefined;
  /** The connection broke off (closed, or not synced in full) since the chain last turned, or since it was first seen. */
  readonly broke: boolean;
  /** A full sync is held now that began after the chain named the cloud. */
  readonly fresh: boolean;
}

/**
 * The next `CloudSync` for one look at the connection: `synced` its sync over, `held` a Sylo that has sent only its presence so far, as a held one
 * does (its hosts list comes with the rest of a sync, which a cloud holding for a move back sends no device). A connection still synced when the
 * chain turns to the cloud is the one before the turn, the computer's: only a sync after a break counts. Seen first, a sync held in the cloud
 * counts, as a turn with the old connection open happens only while the app watches (the move's own window is open across it).
 */
export function nextCloudSync(
  before: CloudSync | undefined,
  heard: { readonly synced: boolean; readonly held: boolean; readonly where: "cloud" | "home" | undefined },
): CloudSync {
  const full = heard.synced && !heard.held;
  let broke = true;
  if (before !== undefined) {
    broke = before.where === heard.where ? before.broke || !full : !full;
  }
  return { where: heard.where, broke, fresh: broke && full && heard.where === "cloud" };
}

/**
 * Whether the cloud has synced this device in full since the chain named it, and says nothing of a move back: what `quiet` waits on, held a few
 * seconds by the page, as the word comes just after the sync.
 */
export function cloudSaysNothing(heard: {
  readonly sync: CloudSync | undefined;
  readonly steps: HomeBackSteps | undefined;
  readonly back: HomeBackWord | undefined;
}): boolean {
  return heard.sync?.fresh === true && heard.steps === undefined && heard.back === undefined;
}

/** Whether the move is past its head: the Sylo is the cloud's, and there is nothing to press. */
export function pastHead(move: MoveBack): boolean {
  return BACK_STEPS.indexOf(move.now) > BACK_STEPS.indexOf("handover");
}

/** What the step under way has to say beside its words: what was sent, what is left, what it waits for. */
export function moveBackDetail(move: MoveBack): string | undefined {
  if (move.now === "upload" && move.upload !== undefined) {
    return uploadWords(move.upload);
  }
  if (move.now === "importing" || move.now === "putting_back") {
    return puttingBackWords(move);
  }
  return undefined;
}

/**
 * The move back in one line, for the Pod page (../PodScreen.tsx): the step under way with what it has to say, why it stopped, what holds it with
 * nothing lost, or, only once the cloud has it all, that your Sylo is in the cloud now.
 */
export function moveBackLine(move: MoveBack, computer: string): string {
  if (move.whole) {
    return BACK_WORDS.left;
  }
  if (move.stuck !== undefined) {
    return backStuckLine(move.stuck, computer);
  }
  if (move.failed !== undefined) {
    return leaveRefusedLine(move.failed) ?? BACK_WORDS.leave;
  }
  const words = backStepWords(computer)[move.now][0];
  const detail = moveBackDetail(move);
  return detail === undefined ? words : `${words} · ${detail}`;
}
