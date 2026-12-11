/**
 * The requests to change the Vault or the autonomy level that the dock shows (./VaultRequestDock): the open ones your Sylo holds (src/core's
 * `vaultRequests`), and each that ended while on screen, kept a few seconds as its receipt. Pure: the dock feeds it what the chat says and
 * draws what it lists. It is the confirm shelf's shape (../confirm/shelf), without a "changed" mark: a request never comes again changed.
 *
 *   const shelf = new VaultRequestShelf(chat.vaultRequests);
 *   shelf.heard(frame, Date.now());           // each vault_request event
 *   if (shelf.answerable(requestId)) …        // a press counts only on a request that waits for an answer
 *   shelf.answered(requestId, "declined");    // this device's answer, once sent
 *   shelf.sync(chat.vaultRequests, Date.now());
 *   shelf.list(Date.now());                   // what to draw
 *
 * A request that ended before this device ever showed it isn't shown: there is nothing to answer and nobody saw the question.
 */
import { VAULT_REQUEST_WAIT_MS, type VaultRequestFrame } from "@sylo/protocol/client/vault-requests";

/** How long an ended request stays as its receipt. */
export const RECEIPT_MS = 6000;
/** A receipt that tells the person what to do next (this device can't confirm it's them) stays long enough to read and act on. */
export const NEXT_STEP_MS = 15000;

/** A request opened this recently, on this device's clock, is one the person just asked for: an older one (a connection starting over) waits on its card. */
export const JUST_ASKED_MS = 20_000;

/**
 * Whether a request opens its form by itself the moment it arrives: a login or a card (an add or an edit), seconds after the person asked, while this
 * app is in front. A level is not a form: it waits for its "Change it". `expires` less the wait is when it opened.
 */
export function autoOpens(request: VaultRequestFrame, now: number, inFront: boolean): boolean {
  return request.state === "open" && request.ask.what !== "autonomy" && inFront && now - (request.expires - VAULT_REQUEST_WAIT_MS) <= JUST_ASKED_MS;
}

/**
 * What the dock does with a request that opens by itself (`autoOpens`), given whether this device can confirm it is the person (rule 821): `open` when
 * it can, `probe` when it has not found out yet (the silent check runs first, then the form opens if it can), and `wait` when it can't or the request
 * does not open by itself: the card says so and waits for another device. The probe never shows anything.
 */
export type AutoOpenStep = "open" | "probe" | "wait";
export function autoOpenStep(request: VaultRequestFrame, now: number, inFront: boolean, confirms: boolean | undefined): AutoOpenStep {
  if (!autoOpens(request, now, inFront)) return "wait";
  return confirms === undefined ? "probe" : confirms ? "open" : "wait";
}

const stays = (known: VaultShelfCard) => (known.answered === "unable" ? NEXT_STEP_MS : RECEIPT_MS);

export interface VaultShelfCard {
  readonly request: VaultRequestFrame;
  /** This device's answer, once sent. */
  readonly answered?: "done" | "declined" | "unable";
  /** Why the last try didn't go through, in words for the person (the device's check failed). */
  readonly problem?: string;
  /** It came while the dock was up (it Appears); one already there when it mounted simply sits. */
  readonly fresh: boolean;
  /** When it ended, on this device's clock. */
  readonly endedAt?: number;
}

export class VaultRequestShelf {
  readonly #cards = new Map<string, VaultShelfCard>();

  constructor(open: ReadonlyMap<string, VaultRequestFrame>) {
    for (const request of open.values()) this.#cards.set(request.requestId, { request, fresh: false });
  }

  /** A vault_request event: a request opened or ended. */
  heard(request: VaultRequestFrame, now: number): void {
    const known = this.#cards.get(request.requestId);
    if (request.state === "open") {
      if (known === undefined) this.#cards.set(request.requestId, { request, fresh: true });
      return;
    }
    if (known === undefined) return;
    // ended: kept as its receipt, its words as they were asked, and when it ended (the first time it was told)
    this.#cards.set(request.requestId, { ...known, request: { ...known.request, state: request.state }, endedAt: known.endedAt ?? now });
  }

  /** Whether `requestId` takes an answer now: shown, open, and not answered from here yet (a second press of a double tap finds none). */
  answerable(requestId: string): boolean {
    const known = this.#cards.get(requestId);
    return known !== undefined && known.request.state === "open" && known.endedAt === undefined && known.answered === undefined;
  }

  /** The answer this device sent. */
  answered(requestId: string, outcome: "done" | "declined" | "unable"): void {
    const known = this.#cards.get(requestId);
    if (known === undefined || known.answered !== undefined) return;
    const { problem: _gone, ...rest } = known;
    this.#cards.set(requestId, { ...rest, answered: outcome });
  }

  /** A try that didn't go through, said on the card; the next try clears it. */
  failed(requestId: string, problem: string | undefined): void {
    const known = this.#cards.get(requestId);
    if (known === undefined) return;
    const { problem: _gone, ...rest } = known;
    this.#cards.set(requestId, problem === undefined ? rest : { ...rest, problem });
  }

  /**
   * What the chat holds now: an open request it has that isn't here yet is added; one shown as open that it no longer holds waits for your
   * Sylo's word on it, and ends as out of time once its time is past. Whether anything changed.
   */
  sync(open: ReadonlyMap<string, VaultRequestFrame>, now: number): boolean {
    let moved = false;
    for (const request of open.values()) {
      if (!this.#cards.has(request.requestId)) {
        this.#cards.set(request.requestId, { request, fresh: true });
        moved = true;
      }
    }
    for (const [requestId, known] of this.#cards) {
      // a request the chat's list misses for a moment (a connection starting over) is no ending: your Sylo says when one closes (a closed event),
      // so a card never shows "stopped asking" and then comes back. Only one whose time is past ends here, as out of time
      if (known.endedAt === undefined && !open.has(requestId) && now > known.request.expires) {
        this.#cards.set(requestId, { ...known, request: { ...known.request, state: "expired" }, endedAt: now });
        moved = true;
      }
    }
    return moved;
  }

  /** The requests to draw now, oldest first: every open one, and each ended one for RECEIPT_MS. */
  list(now: number): readonly VaultShelfCard[] {
    for (const [requestId, known] of this.#cards) {
      if (known.endedAt !== undefined && now - known.endedAt >= stays(known)) this.#cards.delete(requestId);
    }
    return [...this.#cards.values()];
  }

  /** When the next ended request leaves, or undefined. */
  nextLeaving(): number | undefined {
    const ends = [...this.#cards.values()].flatMap((known) => (known.endedAt === undefined ? [] : [known.endedAt + stays(known)]));
    return ends.length === 0 ? undefined : Math.min(...ends);
  }
}

/** The one shelf of a chat, for the app's life: a screen mounted again finds every answer and receipt where it left it. */
const shelves = new WeakMap<object, VaultRequestShelf>();
export function vaultShelf(chat: object, open: ReadonlyMap<string, VaultRequestFrame>): VaultRequestShelf {
  let shelf = shelves.get(chat);
  if (shelf === undefined) {
    shelf = new VaultRequestShelf(open);
    shelves.set(chat, shelf);
  } else shelf.sync(open, Date.now());
  return shelf;
}
