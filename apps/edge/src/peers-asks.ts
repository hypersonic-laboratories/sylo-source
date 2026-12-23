// What this Sylo asks the person's devices for the `peers` secret with (client protocol, rule 1170): at most one open request for each reason, to send what
// waits or to open what came. It holds no key and no word of an item: a request says why, and nothing of what waits.
import type { IntentRequestFrame } from "@sylo/protocol/client/frames";
import { type PeersReason, peersReasons } from "@sylo/protocol/client/requests";
import type { Log } from "./log.ts";

/** Whether something waits for the secret, for each reason (./peers.ts, `PeersDesk.waits`). */
export type PeersWaits = Readonly<Record<PeersReason, boolean>>;

export interface PeersAsksHost {
  newId(): string;
  /** Every full device in sync that speaks `requests` is told: never a companion or a web device, which hold no `peers` key. */
  tell(frame: IntentRequestFrame): void;
  readonly log: Log;
}

export class PeersAsks {
  readonly #host: PeersAsksHost;
  /** The open request of each reason, in memory alone: an object that started again asks again under a new id. */
  readonly #open = new Map<PeersReason, string>();

  constructor(host: PeersAsksHost) {
    this.#host = host;
  }

  /** Opens a request for each reason something waits for, and closes one nothing waits for any more. */
  settle(waits: PeersWaits): void {
    for (const reason of peersReasons) {
      if (!waits[reason]) {
        this.#close(reason);
      } else if (!this.#open.has(reason)) {
        this.#open.set(reason, this.#host.newId());
        this.#host.log("peers.ask", { reason });
        this.#host.tell(this.#frame(reason, "open"));
      }
    }
  }

  /** A release came for `reason`: its own request closes, and the other's only by leaving nothing waiting (`settle`). */
  released(reason: PeersReason): void {
    this.#close(reason);
  }

  /** The open requests, for a device that comes into sync. */
  frames(): IntentRequestFrame[] {
    return [...this.#open.keys()].map((reason) => this.#frame(reason, "open"));
  }

  #close(reason: PeersReason): void {
    if (this.#open.has(reason)) {
      const frame = this.#frame(reason, "closed");
      this.#open.delete(reason);
      this.#host.tell(frame);
    }
  }

  #frame(reason: PeersReason, state: IntentRequestFrame["state"]): IntentRequestFrame {
    return { type: "intent_request", requestId: this.#open.get(reason) ?? "", state, scope: "peers", reason };
  }
}
