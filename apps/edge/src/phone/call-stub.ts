// How the edge reaches a call's own object: named by the call's id, in no jurisdiction (it holds nothing that opens the person's data, and
// the line it serves is in North America), and created near the line. Apart from the class, so the person's Sylo and the routes reach the
// object without importing it.

import { PHONE_CALL_MS } from "../object-limits.ts";
import { answering } from "../within.ts";
import type { PhoneCall } from "./call-object.ts";

/** The binding of the calls' own objects (wrangler.jsonc), kept apart from `PhoneEnv`, which the Node provisioning script reads too. */
export interface PhoneCallEnv {
  readonly PHONE_CALL?: DurableObjectNamespace<PhoneCall>;
}

/** The call's `PhoneCall`, created in eastern North America on first use. */
export function phoneCallStub(namespace: DurableObjectNamespace<PhoneCall>, call: string): DurableObjectStub<PhoneCall> {
  return namespace.get(namespace.idFromName(call), { locationHint: "enam" });
}

/** The call's `PhoneCall` as the person's Sylo calls it: each call fails after `PHONE_CALL_MS`, so no frame or alarm waits on that object for good. */
export function phoneCallFromSylo(namespace: DurableObjectNamespace<PhoneCall>, call: string): DurableObjectStub<PhoneCall> {
  return answering(phoneCallStub(namespace, call), PHONE_CALL_MS, "phone_call");
}
