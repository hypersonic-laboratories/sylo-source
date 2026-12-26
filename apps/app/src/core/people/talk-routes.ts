// What the look at the account's talk keys (./talk-keys.ts) asks of the backend beyond the person record and the vault's records: the chain, a plain
// head stored, and whether a request proof made with this phone's clock is taken.
import { type AppDevice, asCode } from "../device/app-device.ts";
import type { DevicePlatform } from "../device/enroll.ts";
import { type BackendTarget, fetchChain, type Prover, postHead, registration } from "../recovery/backend.ts";
import type { TalkRoutes } from "./talk-keys.ts";

export function talkRoutes(
  target: BackendTarget,
  device: Pick<AppDevice, "id" | "account" | "requestProof" | "coreVersion">,
  platform: DevicePlatform,
): TalkRoutes {
  return {
    chain: () => fetchChain(target).catch(() => undefined),
    postHead: async (head) => {
      const posted = await postHead(target, head).catch(() => ({ refused: "network" }));
      return typeof posted === "string" ? posted : { refused: asCode(posted.refused) };
    },
    clock: async () => {
      // this device registered again as it is (backend API spec, rule 24), which changes nothing: what counts is whether its proof is taken
      const prove: Prover = (request) => device.requestProof({ ...request, account: device.account() });
      const said = await registration(target, device.id, platform, prove, device.coreVersion).catch(() => "network");
      if (said === "registered") {
        return "taken";
      }
      return said === "stale_request" ? "stale" : "unknown";
    },
  };
}
