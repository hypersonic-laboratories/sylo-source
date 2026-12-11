// The phone routes' desk, wired to the person's own Sylo: once the edge has checked a request of the line's (a webhook's signature and time, a
// turn's bearer and per-call token), it hands it to the Durable Object the request's routing tag or token names, whose calls desk takes it from
// there (calls.ts). Both name the Sylo by its slot (`slotOfSylo`), which a MAC under `CALL_TOKEN_KEY` vouches for: the edge never guesses whose
// call it is. Only an account's Sylo places calls, so a slot naming any other is refused. The media stream goes to the call's own object.

import { syloOfSlot } from "@sylo/call/contract";
import type { PhoneDesk, PhoneTurn } from "./phone/desk.ts";
import type { PhoneEvent } from "./phone/webhooks.ts";
import { syloStub } from "./sylo.ts";
import type { SyloEnv } from "./sylo-env.ts";

/** The two methods of the person's Sylo the routes reach. */
interface SyloPhone {
  phoneEvent(name: string, event: PhoneEvent): Promise<"taken" | "refused">;
  phoneTurn(name: string, turn: PhoneTurn): Promise<Response>;
}

/** An account's Sylo's name: its id, base64url of 32 bytes, and its slot. */
const ACCOUNT_SYLO = /^[A-Za-z0-9_-]{43}\.main$/u;

/** The desk behind the phone routes: each checked request handed to the Sylo of the account it names. */
export function syloPhoneDesk(env: SyloEnv): PhoneDesk {
  const sylo = (slot: string): { readonly name: string; readonly stub: SyloPhone } | undefined => {
    const name = syloOfSlot(slot);
    if (name === undefined || !ACCOUNT_SYLO.test(name)) {
      return undefined;
    }
    // The stub's own type, the RPC wrapping of every method of the class, is too deep for the checker here: these two are all the routes call.
    return { name, stub: syloStub(env, name) as unknown as SyloPhone };
  };
  return {
    event: async (event) => {
      const target = sylo(event.target.slot);
      if (target !== undefined) {
        await target.stub.phoneEvent(target.name, event);
      }
    },
    turn: async (turn) => {
      const target = sylo(turn.target.slot);
      return target === undefined ? new Response("Unauthorized\n", { status: 401 }) : target.stub.phoneTurn(target.name, turn);
    },
  };
}
