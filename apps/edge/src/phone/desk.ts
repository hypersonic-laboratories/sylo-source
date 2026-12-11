// Where the phone routes hand a request once it has been checked: the calls desk in the person's Sylo (turns and events). The call's media
// stream and listen-in's feed go to the call's own `PhoneCall` object instead (routes.ts). The routes know nothing about a call's state; the
// desk knows nothing about signatures, secrets or tokens, since everything it is handed has already passed them.

import type { TurnRequest } from "@sylo/call/completions";
import type { CallTarget } from "./client-state.ts";
import type { PhoneEvent } from "./webhooks.ts";

/** A turn the line asked for, with the call its token named. */
export interface PhoneTurn {
  readonly target: CallTarget;
  readonly request: TurnRequest;
  /** Whether it came by the fallback path: the line's retry after our first answer failed. */
  readonly fallback: boolean;
}

export interface PhoneDesk {
  /** A signed event with a routing tag of ours. May come twice: the desk dedupes by `event.id`. */
  event(event: PhoneEvent): Promise<void>;
  /** A turn whose bearer and token checked: answered with the OpenAI-shape response, streamed or whole. */
  turn(turn: PhoneTurn): Promise<Response>;
}
