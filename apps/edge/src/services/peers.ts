// The way from one person's Sylo to another's (the people spec, rule 36): one internal call on the receiver's own Sylo, `peerPut(from, envelope)`, found by its
// name, the account id and the slot `main`. Only the edge's own code reaches it: no client frame, no public route and no backend route does. The call carries no
// proof of the caller, so the receiver's store-time checks rest on this code passing the calling object's own account as `from`.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { offersPeerRoute, readDeployment } from "../env.ts";
import type { PeerAnswer } from "../peer-store.ts";

/** What a person's Sylo sends an item through: `from` is the account of the calling object's own name, never a frame's or the model's word. */
export interface PeerRoute {
  put(from: Uint8Array, to: Uint8Array, envelope: Uint8Array): Promise<PeerAnswer>;
}

/** The receiver's side of the call, as the Sylo's object exposes it. */
export interface PeerMailbox {
  peerPut(from: Uint8Array, envelope: Uint8Array): Promise<PeerAnswer>;
}

/** The Sylo of a name, in the deployment's jurisdiction: `syloStub`, the one way to a Sylo's object (sylo.ts). */
export type SyloOf = (name: string) => PeerMailbox;

/**
 * The cloud's route: through the Worker's own Sylos. Production, and any deployment that isn't known, answers every send `refused`, `not_available`, before it
 * reaches any object: this is in code, not a setting, until the version that admits the first kind for people.
 */
export function peerRoute(environment: string | undefined, sylo: SyloOf | undefined): PeerRoute | undefined {
  const deployment = readDeployment(environment);
  if (sylo === undefined) {
    return undefined;
  }
  return {
    put: async (from, to, envelope) => {
      if (!offersPeerRoute(deployment)) {
        return { answer: "refused", code: "not_available" };
      }
      if (from.length !== 32 || to.length !== 32) {
        return { answer: "refused", code: "bad_envelope" };
      }
      return sylo(`${encodeBase64url(to)}.main`).peerPut(from, envelope);
    },
  };
}
