// The runtime's way to its relay for the route between two people's Sylos (docs/specs/home/v1.md, rules 77 and 78; the people spec, rule 48).
//
// The relay is edge code and holds no key: it answers `peerPut` for this account, keeps the envelopes in its peer line, reads the account's standing,
// counts the day's reach and calls, and makes the route's call as this account. The runtime asks it with `peer_ready` before it seals and hands it the
// sealed item with `peer_put`; each is answered under the runtime's own `id`. Everything else the runtime tells it (`peer_ack`, `peer_state`,
// `peer_list`, and its whole lists at a tunnel's start, `peer_snapshot`) asks no answer. A tunnel that closes ends every ask that waited, which the sender then reports `waiting`.
//
// What passes here is account ids, opaque pins, line statements, cards and sealed envelopes: nothing of anyone's words, and nothing is logged.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_NUMBER, type PeerCardFrame, type PeerPutResultFrame, type PeerToHomeFrame, type PeerToRelayFrame } from "../home/frames.ts";

/** How long an ask waits for the relay's answer before the send ends `waiting`. */
export const PEER_ASK_MS = 30_000;

/** What the line needs of the runtime: a frame on the open tunnel at a minor that carries the route, false when there is none. */
export interface PeerLineSides {
  readonly send: (frame: PeerToRelayFrame) => boolean;
}

type Waiting = { readonly resolve: (frame: PeerToHomeFrame | undefined) => void; readonly timer: ReturnType<typeof setTimeout> };

export class HomePeerLine {
  readonly #sides: PeerLineSides;
  readonly #waiting = new Map<number, Waiting>();
  #next = 1;

  constructor(sides: PeerLineSides) {
    this.#sides = sides;
  }

  /** `peer_ready` (rule 78): the relay's steps 1 to 3 of the people spec's rule 42, and what it holds for `to`; undefined with no tunnel or no answer. */
  async ready(to: Uint8Array): Promise<PeerCardFrame | undefined> {
    const answer = await this.#ask((id) => ({ type: "peer_ready", id, to: encodeBase64url(to) }));
    return answer?.type === "peer_card" ? answer : undefined;
  }

  /** `peer_put` (rule 78): the sealed item to the relay, which makes the route's call as this account; undefined with no tunnel or no answer. `unsent` is
   * told when no tunnel took it, so that it never left this computer. */
  async hand(to: Uint8Array, envelope: Uint8Array, unsent?: () => void): Promise<PeerPutResultFrame | undefined> {
    const answer = await this.#ask((id) => ({ type: "peer_put", id, to: encodeBase64url(to), item: encodeBase64url(envelope) }), unsent);
    return answer?.type === "peer_put_result" ? answer : undefined;
  }

  /** A frame that asks no answer: `peer_ack`, `peer_state`, `peer_list` or `peer_snapshot`. False when no tunnel carries it. */
  tell(frame: Extract<PeerToRelayFrame, { readonly type: "peer_ack" | "peer_state" | "peer_list" | "peer_snapshot" }>): boolean {
    return this.#sides.send(frame);
  }

  /** The relay's answer to an ask, by its `id`; an answer to nothing asked is dropped. */
  answer(frame: Extract<PeerToHomeFrame, { readonly type: "peer_card" | "peer_put_result" }>): void {
    const waiting = this.#waiting.get(frame.id);
    if (waiting !== undefined) {
      this.#waiting.delete(frame.id);
      clearTimeout(waiting.timer);
      waiting.resolve(frame);
    }
  }

  /** The tunnel closed: every ask that waited ends with no answer. */
  closed(): void {
    for (const [id, waiting] of [...this.#waiting]) {
      this.#waiting.delete(id);
      clearTimeout(waiting.timer);
      waiting.resolve(undefined);
    }
  }

  #ask(frame: (id: number) => PeerToRelayFrame, unsent?: () => void): Promise<PeerToHomeFrame | undefined> {
    const id = this.#next;
    this.#next = this.#next >= MAX_NUMBER ? 1 : this.#next + 1;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        resolve(undefined);
      }, PEER_ASK_MS);
      this.#waiting.set(id, { resolve, timer });
      if (!this.#sides.send(frame(id))) {
        this.#waiting.delete(id);
        clearTimeout(timer);
        unsent?.();
        resolve(undefined);
      }
    });
  }
}
