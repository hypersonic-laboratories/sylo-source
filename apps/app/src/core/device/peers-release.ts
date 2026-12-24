// When this device may release the `peers` secret (the people spec, rules 43 and 67): to send, at once for the person's own newest act here and otherwise once in
// ten minutes; to open, once for each time the app comes to the front, once for each tap on the alert of another person's item, and otherwise once in ten
// minutes. The two keep times of their own, and no timer here signs anything: a caller asks, and is told when a wait is over (`dueAt`). It holds the times
// alone; the device signs and keeps them (./app-device.ts).
import { isPeersReason, type PeersReason } from "@sylo/protocol/client/requests";

/** The least time between two releases of one reason that nothing the person did here allows (rule 67). */
export const RELEASE_EVERY_MS = 600_000;
/** How long the person's newest message or tap on a card is good for one send release. */
export const ACT_MS = 600_000;
/** At most this many send releases for acts are made in any `ACTS_WINDOW_MS`. */
export const ACT_RELEASES = 10;
export const ACTS_WINDOW_MS = 3_600_000;

/** What the device keeps across restarts: when it last released the secret for each reason, the act it last used, and the last hour's releases for acts. */
export interface PeersTimes {
  readonly send?: number;
  readonly open?: number;
  readonly act?: number;
  readonly acts?: readonly number[];
}

/** A release taken: `giveBack` undoes it where nothing was signed, so the next ask is not made to wait for it. */
export interface TakenRelease {
  readonly times: PeersTimes;
  giveBack(): void;
}

const time = (value: unknown, now: number): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(value, now) : undefined;

/**
 * The times as the device kept them, read at `now`: one ahead of the clock (it was set back) counts from now. A single number is what an earlier build kept,
 * whose one release was for everything, so it stands for both.
 */
export function readPeersTimes(text: string | undefined, now: number): PeersTimes {
  let kept: unknown;
  try {
    kept = JSON.parse(text ?? "null");
  } catch {
    return {};
  }
  if (typeof kept === "number") {
    const at = time(kept, now);
    return at === undefined ? {} : { send: at, open: at };
  }
  if (typeof kept !== "object" || kept === null) {
    return {};
  }
  const { send, open, act, acts } = kept as Record<string, unknown>;
  const times = { send: time(send, now), open: time(open, now), act: time(act, now) };
  return {
    ...(times.send === undefined ? {} : { send: times.send }),
    ...(times.open === undefined ? {} : { open: times.open }),
    ...(times.act === undefined ? {} : { act: times.act }),
    ...(Array.isArray(acts) ? { acts: acts.flatMap((each) => time(each, now) ?? []) } : {}),
  };
}

/**
 * Whether the app is in front, and whether that one coming to the front, and a tap on the alert of another person's item, are still good for a release that
 * opens. It is the app's own state: said again, as each new connection and each screen does, it is no new coming to the front, whatever the server does to a
 * connection. A tap that opens the app is heard before or after it is in front, and is over when the app leaves.
 */
export class AppFront {
  #inFront: boolean = false;
  #unused: boolean = false;
  #tap: boolean = false;

  is(inFront: boolean): void {
    if (inFront !== this.#inFront) {
      this.#inFront = inFront;
      this.#unused = inFront;
      this.#tap = this.#tap && inFront;
    }
  }

  /** The person tapped the alert that another person sent them something. */
  tapped(): void {
    this.#tap = true;
  }

  /** Uses the coming to the front, or else the tap, whichever wasn't used yet. */
  use(): "front" | "tap" | undefined {
    if (this.#unused) {
      this.#unused = false;
      return "front";
    }
    const tapped = this.#tap;
    this.#tap = false;
    return tapped ? "tap" : undefined;
  }

  /** Nothing was signed for it. An app that left meanwhile gets nothing back. */
  giveBack(used: "front" | "tap"): void {
    if (used === "front") {
      this.#unused = this.#inFront;
    } else {
      this.#tap = this.#inFront;
    }
  }
}

/** The one of this app, which every device object made in it goes by. */
export const APP_FRONT = new AppFront();

/** A notification of `kind` was tapped: the alert of another person's item is good for one release that opens, and what waits for one is asked for again. */
export function alertTapped(kind: string | undefined, answerPeers: () => void, front: AppFront = APP_FRONT): void {
  if (kind === "people") {
    front.tapped();
    answerPeers();
  }
}

export class PeersReleases {
  #times: PeersTimes = {};
  /** The newest message or tap on a card made on this device since it started: only the newest counts, so none are saved up. */
  #act: number | undefined;
  readonly #front: AppFront;

  constructor(front: AppFront = new AppFront()) {
    this.#front = front;
  }

  /** The times the device kept, once read. What was taken meanwhile stands. */
  restore(kept: PeersTimes): void {
    this.#times = { ...kept, ...this.#times };
  }

  /** The person wrote a message or tapped a card's button on this very device. */
  acted(now: number): void {
    this.#act = now;
  }

  /** Whether the app is in front: one open release for each time it comes there. */
  front(inFront: boolean): void {
    this.#front.is(inFront);
  }

  /** Takes a release for `reason` when one may be made now, before anything is signed, so two asks at once sign one. None for any other reason. */
  take(reason: PeersReason | undefined, now: number): TakenRelease | undefined {
    if (!isPeersReason(reason)) {
      return undefined;
    }
    this.#clamp(now);
    return reason === "send" ? this.#takeSend(now) : this.#takeOpen(now);
  }

  /** When a release for `reason` may next be made with nothing more from the person; undefined when it could be made now. */
  dueAt(reason: PeersReason, now: number): number | undefined {
    const last = this.#times[reason];
    return last === undefined || now - last >= RELEASE_EVERY_MS ? undefined : last + RELEASE_EVERY_MS;
  }

  /** A clock set back buys nothing: a time ahead of it counts from now, and an act ahead of it is none. */
  #clamp(now: number): void {
    const { send, open, act, acts } = this.#times;
    this.#times = {
      ...(send === undefined ? {} : { send: Math.min(send, now) }),
      ...(open === undefined ? {} : { open: Math.min(open, now) }),
      ...(act === undefined ? {} : { act }),
      acts: (acts ?? []).map((at) => Math.min(at, now)).filter((at) => now - at < ACTS_WINDOW_MS),
    };
    if (this.#act !== undefined && this.#act > now) {
      this.#act = undefined;
    }
  }

  #takeSend(now: number): TakenRelease | undefined {
    const before = this.#times;
    const { send, act: used, acts = [] } = before;
    const act = this.#act;
    const forAct =
      act !== undefined && now - act <= ACT_MS && act !== used && (send === undefined || act > send) && acts.length < ACT_RELEASES ? act : undefined;
    if (forAct === undefined && this.dueAt("send", now) !== undefined) {
      return undefined;
    }
    this.#times = { ...before, send: now, ...(forAct === undefined ? {} : { act: forAct, acts: [...acts, now] }) };
    return this.#taken("send", now, () => {
      const { send: _send, act: _act, acts: _acts, ...rest } = this.#times;
      this.#times = { ...rest, ...(send === undefined ? {} : { send }), ...(used === undefined ? {} : { act: used }), acts };
    });
  }

  #takeOpen(now: number): TakenRelease | undefined {
    const { open } = this.#times;
    const front = this.#front.use();
    if (front === undefined && this.dueAt("open", now) !== undefined) {
      return undefined;
    }
    this.#times = { ...this.#times, open: now };
    return this.#taken("open", now, () => {
      if (front !== undefined) {
        this.#front.giveBack(front);
      }
      const { open: _open, ...rest } = this.#times;
      this.#times = { ...rest, ...(open === undefined ? {} : { open }) };
    });
  }

  /** Only the release that is still the newest of its reason is given back. */
  #taken(reason: PeersReason, now: number, undo: () => void): TakenRelease {
    return {
      times: this.#times,
      giveBack: () => {
        if (this.#times[reason] === now) {
          undo();
        }
      },
    };
  }
}
