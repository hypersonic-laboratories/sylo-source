/**
 * The attachments staged on the composer, as chips, and the one queue that sends them up.
 *
 * A chip is Queued until its turn, shows its percent while it goes up, is Ready when your Sylo has kept it, or Failed with the reason and a
 * Retry (which starts again from the first part, as a new attachment). Chips go up side by side, up to `UPLOADS_AT_ONCE` at a time, oldest
 * first, each on its own and never blocking the composer: one that fails or stalls does not hold up the others. A picture is staged as the
 * original and shrunk just before its own upload (one at a time, as it is the heavy part for a phone, while the ones shrunk already go up), so
 * adding it is instant. When your Sylo says it is `busy` (it takes in fewer at once than this device tries, or another device is sending),
 * the chip waits for a place and goes again, and this device brings in no more at once than the places it has been given. Taking a chip away
 * stops its upload: the part in flight finishes, then its place goes to the next.
 *
 * Send never waits on the chips: the message takes them off the composer at its tap (`detach`), as a bundle whose uploads go on, and whoever holds the
 * message sends it once they are up, with the attachments' ids in the order of the chips (never the order they landed in). A failed chip is never sent: it
 * stays on the composer, marked with its own reason, until it is retried or taken away, and the rest goes without it.
 */

import { t } from "@lingui/core/macro";
import { ATTACH_LIMITS, type AttachmentRef } from "@sylo/protocol/client/attachments";
import type { AttachEvent, AttachPart } from "@/core/chat/store";

import { type Failure, MAX_ATTACHMENTS, overLimit, roomLeft } from "./limits";
import { Upload, type UploadEnd } from "./uploader";

/** How many chips are brought in side by side (your Sylo takes in as many: `ATTACH_LIMITS.atOnce`, client protocol rule 550). */
export const UPLOADS_AT_ONCE = ATTACH_LIMITS.atOnce;
/** How long a chip that was told `busy` waits for a place before it asks again, doubling each time up to the longest, and how many times it asks. */
export const BUSY_WAIT_MS = 1_500;
export const BUSY_WAIT_MAX_MS = 12_000;
export const BUSY_TRIES = 6;

export type ChipPhase = "queued" | "uploading" | "ready" | "failed";

/** What a picker hands over for one attachment. `source` is the picker's own handle on its bytes, which only `prepare` opens. */
export type Picked = {
  name: string;
  mime: string;
  size: number;
  kind: "image" | "file";
  source: unknown;
  /** Something a picture can be drawn from at once. */
  preview?: string;
  w?: number;
  h?: number;
};

export type Chip = Picked & {
  /** The chip's own key, the same through every try. */
  id: string;
  /** The id of the current try as an attachment (a Retry makes a new one). */
  attach: string;
  phase: ChipPhase;
  percent: number;
  failure?: Failure;
  /** Once kept: the attachment as your Sylo found it. */
  ref?: AttachmentRef;
  /** Where it goes up, as `StagingDeps.via` said when it was staged: every part of it, and every try, goes there, whatever the composer on screen says since. */
  via?: unknown;
};

/** The bytes to send for a chip, and the name and type they go under. */
export type Prepared = { bytes: Uint8Array; name: string; mime: string };

export type StagingDeps = {
  newId: () => string;
  /** Whether your Sylo takes attachments on this connection now, for a chip staged under `via`. */
  takes: (via?: unknown) => boolean;
  /** Sends one part up, over the way the chip was staged under (`via`). */
  put: (part: AttachPart, via?: unknown) => void;
  /** What the composer on screen says of where a chip staged now goes up; read as the chip is staged, and kept with it. */
  via?: () => unknown;
  /** Opens a chip's bytes: a picture shrunk, a file as it is. Rejects when they can't be read. */
  prepare: (chip: Chip) => Promise<Prepared>;
  /** The chips of a message as each is up (those up at the tap at once): where their local pictures are remembered for the bubble. */
  sent: (chips: readonly Chip[]) => void;
  /** Runs `work` after `ms` and hands back what cancels it; setTimeout where left out. */
  after?: (work: () => void, ms: number) => () => void;
};

export type StagingView = {
  chips: readonly Chip[];
  /** How many chips that left the composer with a message are still on their way up (`detach`). */
  leaving: number;
  /** How many more can be added. */
  room: number;
  /** The most one message holds here: `MAX_ATTACHMENTS`, or fewer while the composer sends somewhere that takes fewer (`Staging.setMax`). */
  max: number;
};

/** What a pick came to: how many went in and how many were left out. */
export type Added = { added: number; dropped: number };

/**
 * The chips a message took off the composer at its tap (`Staging.detach`), whose uploads go on: what is up now, and, once every one has ended, which are up and how many
 * failed. The message is the outbox's from the tap; its pictures follow it there.
 */
export type Uploading = {
  /** The chips at the tap, in chip order. */
  readonly chips: readonly Chip[];
  /** The references of the chips that are up now, in chip order. */
  refs(): AttachmentRef[];
  /** Called with each chip's reference as it comes up (at once for one that is up already). Returns what stops the calls. */
  onUp(listener: (ref: AttachmentRef) => void): () => void;
  /** Once every chip has ended: the references of the ones that are up, in chip order, and how many failed. */
  readonly settled: Promise<{ refs: AttachmentRef[]; failed: number }>;
  /** After `settled` with some failed: puts the failed chips up again from their first part and returns the bundle of that new try (undefined when none failed). */
  retryFailed(): Uploading | undefined;
  /** The message is gone: its chips still held (the failed ones kept for `retryFailed`, or any still going up) are let go, and an upload in flight stops. */
  release(): void;
};

type Away = {
  ids: string[];
  chips: Chip[];
  announced: Set<string>;
  listeners: Set<(ref: AttachmentRef) => void>;
  done: boolean;
  resolve: (end: { refs: AttachmentRef[]; failed: number }) => void;
};

/** A chip's place among the uploads going: from the start of its preparing to the end of its upload. */
type Active = { chipId: string; attach: string; upload?: Upload; stopped: boolean; preparing: boolean };

export class Staging {
  readonly #deps: StagingDeps;
  #chips: Chip[] = [];
  /** Chips that left the composer with a message (`detach`): they go on uploading, and are in no view. */
  #away: Chip[] = [];
  readonly #bundles: Away[] = [];
  #max: number = MAX_ATTACHMENTS;
  #active: Active[] = [];
  /** How many may go at once: `UPLOADS_AT_ONCE`, or fewer once your Sylo has said `busy` with that many of ours going. */
  #places: number = UPLOADS_AT_ONCE;
  /** How many times each chip has been told `busy` in this try, and the chips asleep until they ask again, with what wakes them. */
  readonly #told = new Map<string, number>();
  readonly #asleep = new Map<string, () => void>();
  #view: StagingView = { chips: [], leaving: 0, room: MAX_ATTACHMENTS, max: MAX_ATTACHMENTS };
  readonly #listeners = new Set<() => void>();

  constructor(deps: StagingDeps) {
    this.#deps = deps;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): StagingView => this.#view;

  /** Stages what was picked, up to the room left; the rest are dropped and counted. A file over the limit is staged as a failure that says so. */
  add(picked: readonly Picked[]): Added {
    const room = roomLeft(this.#chips.length, this.#max);
    const taken = picked.slice(0, room);
    for (const each of taken) {
      const tooBig = each.kind === "file" && overLimit(each.size);
      this.#chips.push({
        ...each,
        id: this.#deps.newId(),
        attach: this.#deps.newId(),
        phase: tooBig ? "failed" : "queued",
        percent: 0,
        ...(this.#deps.via === undefined ? {} : { via: this.#deps.via() }),
        ...(tooBig ? { failure: "too_big_here" as const } : {}),
      });
    }
    this.#changed();
    this.#pump();
    return { added: taken.length, dropped: picked.length - taken.length };
  }

  /** Takes a chip away; its upload stops once the part in flight has finished. */
  remove(id: string): void {
    const chip = this.#chips.find((each) => each.id === id);
    if (chip === undefined) return;
    this.#chips = this.#chips.filter((each) => each.id !== id);
    this.#unwait(id);
    this.#told.delete(id);
    const active = this.#active.find((each) => each.chipId === id);
    if (active !== undefined) {
      active.stopped = true;
      active.upload?.stop();
    }
    this.#changed();
    this.#pump();
  }

  /** Tries a failed chip again from its first part. */
  retry(id: string): void {
    const chip = this.#chips.find((each) => each.id === id);
    if (chip === undefined || chip.phase !== "failed") return;
    this.#unwait(id);
    this.#told.delete(id);
    this.#replace(id, { phase: "queued", percent: 0, failure: undefined, attach: this.#deps.newId() });
    this.#pump();
  }

  /**
   * The message is being sent now: the chips it carries (all but the failed, which stay on the composer) leave the composer at once, so the field and the "+" are free, and
   * their uploads go on. Nothing waits here: the caller holds the message until `settled`. Nothing to carry: undefined.
   */
  detach(): Uploading | undefined {
    const going = this.#chips.filter((chip) => chip.phase !== "failed");
    if (going.length === 0) return undefined;
    this.#chips = this.#chips.filter((chip) => chip.phase === "failed");
    this.#away.push(...going);
    // a chip already up is the bubble's from the tap; the rest are kept as they come up
    this.#deps.sent(going.filter((chip) => chip.phase === "ready"));
    return this.#bundle(going);
  }

  /** The detached chips `going` as one message's uploads: what is up now, each one as it comes up, and the end of them all. */
  #bundle(going: readonly Chip[]): Uploading {
    const ids = going.map((chip) => chip.id);
    let resolve: Away["resolve"] = () => {};
    const settled = new Promise<{ refs: AttachmentRef[]; failed: number }>((done) => {
      resolve = done;
    });
    const away: Away = {
      ids,
      chips: [...going],
      announced: new Set(going.filter((chip) => chip.phase === "ready").map((chip) => chip.id)),
      listeners: new Set(),
      done: false,
      resolve,
    };
    this.#bundles.push(away);
    const refsNow = () => away.chips.flatMap((chip) => (chip.ref === undefined || chip.phase !== "ready" ? [] : [chip.ref]));
    const bundle: Uploading = {
      chips: going,
      refs: refsNow,
      onUp: (listener) => {
        away.listeners.add(listener);
        for (const ref of refsNow()) listener(ref);
        return () => away.listeners.delete(listener);
      },
      settled,
      retryFailed: () => {
        const failed = this.#away.filter((chip) => ids.includes(chip.id) && chip.phase === "failed");
        if (failed.length === 0) return undefined;
        for (const chip of failed) {
          this.#unwait(chip.id);
          this.#told.delete(chip.id);
          this.#replace(chip.id, { phase: "queued", percent: 0, failure: undefined, attach: this.#deps.newId() });
        }
        return this.#bundle(this.#away.filter((chip) => failed.some((each) => each.id === chip.id)));
      },
      release: () => {
        if (!this.#away.some((chip) => ids.includes(chip.id))) return;
        for (const id of ids) {
          this.#unwait(id);
          this.#told.delete(id);
          const active = this.#active.find((each) => each.chipId === id);
          if (active !== undefined) {
            active.stopped = true;
            active.upload?.stop();
          }
        }
        this.#away = this.#away.filter((chip) => !ids.includes(chip.id));
        this.#changed();
        this.#pump();
      },
    };
    this.#changed();
    this.#pump();
    return bundle;
  }

  /** What your Sylo said of a part that went up. */
  hear(event: AttachEvent): void {
    if (event.kind !== "attach_result") return;
    // each answer goes to the upload it is of: several are going at once
    this.#active.find((each) => each.attach === event.attach)?.upload?.hear(event);
  }

  /** The connection changed: queued chips go up if they can now. */
  poke(): void {
    this.#pump();
  }

  /** Lets go of everything: the connection is another person's, or gone. */
  reset(): void {
    for (const each of this.#active) {
      each.stopped = true;
      each.upload?.stop();
    }
    this.#active = [];
    for (const id of [...this.#asleep.keys()]) this.#unwait(id);
    this.#told.clear();
    this.#places = UPLOADS_AT_ONCE;
    this.#chips = [];
    // a message that left with its pictures still going keeps its words: they settle as failed, never as nothing
    this.#away = this.#away.map((chip) =>
      chip.phase === "ready" || chip.phase === "failed" ? chip : { ...chip, phase: "failed" as const, failure: "offline" as const },
    );
    this.#changed();
  }

  /**
   * The most one message holds from now on (never above `MAX_ATTACHMENTS`): a composer that sends somewhere taking fewer says so while it is on screen, and
   * `MAX_ATTACHMENTS` again when it goes. Chips already staged stay; no more are added past the new limit.
   */
  setMax(max: number): void {
    const next = Math.max(1, Math.min(MAX_ATTACHMENTS, Math.floor(max)));
    if (next === this.#max) return;
    this.#max = next;
    this.#changed();
  }

  /** Starts queued chips, oldest first, while there are places for them: one chip is prepared at a time, and the ones prepared already go up. */
  #pump(): void {
    while (this.#active.length < this.#places && !this.#active.some((each) => each.preparing)) {
      // each chip goes up where it was staged: one that has nowhere to go now waits, and does not hold up the others
      const next = [...this.#away, ...this.#chips].find((chip) => chip.phase === "queued" && !this.#asleep.has(chip.id) && this.#deps.takes(chip.via));
      if (next === undefined) break;
      this.#begin(next);
    }
    // nothing is going: the next burst of chips starts with all its places again
    if (this.#active.length === 0 && this.#asleep.size === 0) this.#places = UPLOADS_AT_ONCE;
  }

  #begin(chip: Chip): void {
    const active: Active = { chipId: chip.id, attach: chip.attach, stopped: false, preparing: true };
    this.#active.push(active);
    this.#replace(chip.id, { phase: "uploading", percent: 0 });
    this.#deps.prepare(chip).then(
      (prepared) => {
        active.preparing = false;
        if (active.stopped || !this.#active.includes(active)) {
          this.#finish(active);
          return;
        }
        const upload = new Upload({
          attach: chip.attach,
          name: prepared.name,
          mime: prepared.mime,
          bytes: prepared.bytes,
          newId: this.#deps.newId,
          put: (part) => this.#deps.put(part, chip.via),
          onProgress: (percent) => this.#replace(chip.id, { percent }),
          onEnd: (end) => this.#ended(active, chip, prepared, end),
        });
        active.upload = upload;
        // the next chip may be prepared now that this one is
        this.#pump();
        upload.start();
      },
      () => {
        active.preparing = false;
        this.#ended(active, chip, undefined, { kind: "failed", failure: "unreadable_here" });
      },
    );
  }

  #ended(active: Active, chip: Chip, prepared: Prepared | undefined, end: UploadEnd): void {
    if (end.kind === "kept" && !active.stopped) {
      const { kept } = end;
      const ref: AttachmentRef = {
        id: chip.attach,
        kind: kept.what,
        name: prepared?.name ?? chip.name,
        mime: kept.mime,
        size: kept.size,
        ...(kept.w === undefined || kept.h === undefined ? {} : { w: kept.w, h: kept.h }),
        ...(kept.pages === undefined ? {} : { pages: kept.pages }),
      };
      this.#told.delete(chip.id);
      this.#replace(chip.id, { phase: "ready", percent: 100, ref });
    } else if (end.kind === "failed" && !active.stopped) {
      if (end.failure === "busy" && this.#busy(active, chip)) {
        this.#finish(active);
        return;
      }
      this.#told.delete(chip.id);
      this.#replace(chip.id, { phase: "failed", failure: end.failure });
    }
    this.#finish(active);
  }

  /**
   * Your Sylo said `busy` to a chip: it has no place for it now. With others of ours going, it takes in no more than that at once, so that many are
   * the places from here on (never fewer than one) and the chip waits Queued for one of them to end. Alone, the places are another device's, so it
   * sleeps a while (doubling) and asks again. True while it will ask again; false after `BUSY_TRIES` times, when it fails as busy, for Retry.
   */
  #busy(active: Active, chip: Chip): boolean {
    const tries = (this.#told.get(chip.id) ?? 0) + 1;
    if (tries > BUSY_TRIES) return false;
    this.#told.set(chip.id, tries);
    const others = this.#active.filter((each) => each !== active && !each.stopped).length;
    if (others > 0) this.#places = Math.min(this.#places, others);
    this.#replace(chip.id, { phase: "queued", percent: 0, attach: this.#deps.newId() });
    if (others === 0) {
      const wait = Math.min(BUSY_WAIT_MAX_MS, BUSY_WAIT_MS * 2 ** (tries - 1));
      const wake = (this.#deps.after ?? afterTimer)(() => {
        this.#asleep.delete(chip.id);
        this.#pump();
      }, wait);
      this.#asleep.set(chip.id, wake);
    }
    return true;
  }

  #unwait(id: string): void {
    this.#asleep.get(id)?.();
    this.#asleep.delete(id);
  }

  #finish(active: Active): void {
    this.#active = this.#active.filter((each) => each !== active);
    this.#pump();
  }

  #replace(id: string, change: Partial<Chip>): void {
    this.#chips = this.#chips.map((chip) => (chip.id === id ? { ...chip, ...change } : chip));
    this.#away = this.#away.map((chip) => (chip.id === id ? { ...chip, ...change } : chip));
    this.#changed();
  }

  /** Follows the detached chips: each one that has come up is announced, and a message whose chips have all ended settles. */
  #follow(): void {
    for (const away of [...this.#bundles]) {
      away.chips = away.ids.flatMap((id) => this.#away.filter((chip) => chip.id === id));
      for (const chip of away.chips) {
        if (chip.phase !== "ready" || chip.ref === undefined || away.announced.has(chip.id)) continue;
        away.announced.add(chip.id);
        // the bubble draws it from the picture the person chose, as for the chips that were up at the tap
        this.#deps.sent([chip]);
        for (const listener of [...away.listeners]) listener(chip.ref);
      }
      if (away.done || away.chips.some((chip) => chip.phase === "queued" || chip.phase === "uploading")) continue;
      away.done = true;
      this.#bundles.splice(this.#bundles.indexOf(away), 1);
      // a failed chip stays, so the message can put it up again (`retryFailed`)
      this.#away = this.#away.filter((chip) => !away.ids.includes(chip.id) || chip.phase === "failed");
      // counted against the chips the bundle was made with: a chip that left the set while failed is still a picture the message did not get
      const refs = away.chips.flatMap((chip) => (chip.phase === "ready" && chip.ref !== undefined ? [chip.ref] : []));
      away.resolve({ refs, failed: away.ids.length - refs.length });
    }
  }

  #changed(): void {
    this.#follow();
    const leaving = this.#away.filter((chip) => chip.phase === "queued" || chip.phase === "uploading").length;
    this.#view = { chips: this.#chips, leaving, room: roomLeft(this.#chips.length, this.#max), max: this.#max };
    for (const listener of this.#listeners) listener();
  }
}

function afterTimer(work: () => void, ms: number): () => void {
  const timer = setTimeout(work, ms);
  return () => clearTimeout(timer);
}

/** The chips a Send would carry: all but the failed ones. */
export function carried(view: StagingView): readonly Chip[] {
  return view.chips.filter((chip) => chip.phase !== "failed");
}

/** Whether Send is offered: words or a chip that has not failed (a failed one is set aside, not a reason to hide Send). Never an upload: a message takes its chips at the tap. */
export function canSend(view: StagingView, hasText: boolean): boolean {
  return hasText || carried(view).length > 0;
}

/**
 * What a composer with a port does with its words when its send is pressed, from what the port carries now (`attaches`: the connection is open and speaks it) and what is
 * staged. `with_chips`: the words go with every staged chip that did not fail, once each is up. `words`: nothing is staged. `hold`: chips are staged that the port cannot
 * carry now (a connection that dropped or changed, a session that stopped taking them), so nothing goes: a send of the words alone would leave the chips staged and they
 * would ride the next message, the one staging being shared by every composer. They stay shown, with the reason, and Send waits until they are taken away or the port
 * takes them. The one place that decides it: the composer's send, its button and its Enter all read it.
 */
export function portSendPlan(attaches: boolean, view: StagingView): "hold" | "with_chips" | "words" {
  if (carried(view).length === 0) return "words";
  return attaches ? "with_chips" : "hold";
}

/** Whether `portSendPlan` holds the send: chips are staged that the port cannot carry now. */
export function chipsHeldBack(attaches: boolean, view: StagingView): boolean {
  return portSendPlan(attaches, view) === "hold";
}

/** What a composer says under chips it cannot send now (`chipsHeldBack`). */
export const chipsHeldWords = () => t`These can't be sent from here right now. Remove them to send just your words.`;
