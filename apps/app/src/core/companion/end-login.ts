// "End it" for a web login, from any of the person's full devices (client protocol, rule 257; backend API spec, rule 140; crypto objects
// spec, rules 97, 98 and 116): a cancel statement naming the grant, signed silently with this device's background key since cancelling only
// narrows, sent to the edge's cancel route as stopping a routine is, and kept for good and sent again until the key-release Worker records
// it. Your Sylo then closes the browser's connections and drops the keys released under the grant, and passes the statement on to the
// backend, which ends the browser's session (rule 89). The device list's screens call `end` with a login's grant as `devices` lists it.

import { decodeBase64url } from "@sylo/protocol/base64url";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { Endpoints } from "../config/endpoints.ts";
import type { ThisDevice } from "../device/this-device.ts";
import type { RoutineDevice } from "../routines/routine-device.ts";

/**
 * How ending a web login went. `ended`: your Sylo recorded the cancel, and has closed the browser's connections. `kept`: sent, but not
 * recorded yet (your Sylo or the edge unreachable): kept and sent again until it is. `failed`: nothing was sent, as for a grant id that
 * isn't one, or a device that isn't on the session's account.
 */
export type WebLoginEnding = "ended" | "kept" | "failed";

export interface EndWebLogin {
  /** Whether this device can end a web login now: it is on the session's account, in a build that reaches the backend. */
  readonly isAvailable: boolean;
  /** Ends the web login whose grant id is `grant`, base64url of 32 bytes as the device list (`devices`, rule 256) names it. */
  end(grant: string): Promise<WebLoginEnding>;
}

const GRANT_BYTES = 32;
const UNAVAILABLE: EndWebLogin = Object.freeze({ isAvailable: false, end: async () => "failed" as const });

/** "End it" through this device's cancel statements, those it sends for routines: one list of them, kept for good and sent again. */
export function webLoginEnder(cancels: Pick<RoutineDevice, "cancel"> | undefined): EndWebLogin {
  if (cancels === undefined) {
    return UNAVAILABLE;
  }
  return {
    isAvailable: true,
    end: async (grant) => {
      if (decodeBase64url(grant)?.length !== GRANT_BYTES) {
        return "failed";
      }
      const sent = await cancels.cancel({ intent: grant }).catch(() => "failed" as const);
      return sent === "recorded" ? "ended" : sent;
    },
  };
}

export interface EndWebLoginInput {
  readonly device: ThisDevice | undefined;
  readonly endpoints: Endpoints | undefined;
  /** The session's tokens, while the person is signed in and this device is on the account. */
  readonly sessions: SessionTokenSource | undefined;
}

/** "End it" for the signed-in session, or one that isn't available (no backend, no session) and ends nothing. */
export function endWebLogin(h: Hooks, { device, endpoints, sessions }: EndWebLoginInput): EndWebLogin {
  return h.memo(() => {
    const cancels = sessions === undefined || endpoints === undefined ? undefined : device?.routines(() => sessions.backendToken(), endpoints.edgeOrigin);
    return webLoginEnder(cancels);
  }, [device, endpoints, sessions]);
}

export const useEndWebLogin = (...rest: Rest<typeof endWebLogin>): ReturnType<typeof endWebLogin> => endWebLogin(reactHooks, ...rest);
