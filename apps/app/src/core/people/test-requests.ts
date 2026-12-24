// Stand-ins for the tests of the request cards: a card frame with a member or two changed, checked by the protocol's own schema, and the part of a person's Sylo that
// answers `request_act`, `requests_get` and `request_evidence_get` (client protocol, rules 1171 to 1174).
import {
  type RequestActFrame,
  type RequestCardFrame,
  type RequestEvidenceGetFrame,
  type RequestsGetFrame,
  type RequestsServerFrame,
  requestCardFrameSchema,
} from "@sylo/protocol/client/requests";
import type { RequestsChat } from "./requests-client.ts";
import { accountOf } from "./test-contacts.ts";

/** A record id that sorts as its number does. */
export const idOf = (n: number): string => `r${String(n).padStart(21, "0")}`;

/** A request that came and waits, unless `fields` says otherwise. `text: undefined` leaves the words out. */
export function cardOf(n: number, fields: { readonly [K in keyof RequestCardFrame]?: RequestCardFrame[K] | undefined } = {}): RequestCardFrame {
  const whole = {
    type: "request_card",
    id: idOf(n),
    way: "in",
    account: accountOf(1),
    kind: "request",
    made: n,
    after: 0,
    at: 1_000,
    exp: 2_000,
    state: "open",
    text: "Can you water the plants?",
    ...fields,
  };
  const card = Object.fromEntries(Object.entries(whole).filter(([, value]) => value !== undefined)) as RequestCardFrame;
  if (card.state !== "withdrawn") {
    requestCardFrameSchema.parse(card);
  }
  return card;
}

/** The part of a Sylo a device's cards talk to: it keeps what it was sent and says what a test has it say. */
export class FakeRequests implements RequestsChat {
  takesRequests: boolean = true;
  readonly acts: RequestActFrame[] = [];
  readonly gets: RequestsGetFrame[] = [];
  readonly evidence: RequestEvidenceGetFrame[] = [];
  readonly #listeners = new Set<(frame: RequestsServerFrame) => void>();
  readonly #changed = new Set<() => void>();

  onRequests = (listener: (frame: RequestsServerFrame) => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  subscribe = (listener: () => void) => {
    this.#changed.add(listener);
    return () => this.#changed.delete(listener);
  };

  requestSend(frame: RequestActFrame | RequestsGetFrame | RequestEvidenceGetFrame): boolean {
    if (!this.takesRequests) {
      return false;
    }
    if (frame.type === "request_act") {
      this.acts.push(frame);
    } else if (frame.type === "requests_get") {
      this.gets.push(frame);
    } else {
      this.evidence.push(frame);
    }
    return true;
  }

  say(...frames: RequestsServerFrame[]): void {
    for (const frame of frames) {
      for (const listener of [...this.#listeners]) {
        listener(frame);
      }
    }
  }

  speak(takes: boolean): void {
    this.takesRequests = takes;
    for (const listener of [...this.#changed]) {
      listener();
    }
  }
}
