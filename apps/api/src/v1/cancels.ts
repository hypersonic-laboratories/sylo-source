// Cancel statements (docs/specs/backend-api/v1.md, rules 87, 88, 103 and 140): a device's signed statement stopping an intent, a routine or a
// task, which the backend records for good, with the deposits it ends deleted, a grant's companion session ended and its login with it, and
// passes to every verification of an intent after it. A statement naming a pin reset is recorded nowhere here.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import type { CoreResult, VerifiedCancel } from "../core.ts";
import { ok, refusal } from "./answers.ts";
import type { ChainCache } from "./chains.ts";
import { deleteCancelledDeposits } from "./deposits.ts";
import { endGrant, removeDevices } from "./devices.ts";
import type { RouteHandler } from "./pipeline.ts";
import { deleteWrapsOf } from "./scope-wraps.ts";
import { deleteTalkWrapsOf } from "./talk-wraps.ts";
import { asUser } from "./transaction.ts";

/** `post_cancel` (rule 87): the statement checked against the chain the backend stores, with no fetch, then recorded before the answer. */
export function postCancel(pool: pg.Pool, chains: ChainCache): RouteHandler {
  return async ({ user, body, now }) => {
    const { cancel } = body as { readonly cancel: Uint8Array };
    const verified = await chains.with(pool, user.id, async (held): Promise<CoreResult<VerifiedCancel>> => {
      if (held === undefined) {
        return { ok: false, code: "chain_broken" };
      }
      return held.ok ? held.chain.verifyCancel(cancel, now) : held;
    });
    if (!verified.ok) {
      return refusal("cancel_refused", verified.code);
    }
    const target = verified.target instanceof Uint8Array ? encodeBase64url(verified.target) : verified.target;
    if (verified.names === "reset") {
      return ok({ reset: target, recorded: false });
    }
    if (verified.names === "device") {
      return retireDevice(pool, user.id, verified.target instanceof Uint8Array ? verified.target : new Uint8Array(), now);
    }
    const names = verified.names;
    // The record and the deposits it ends go in one transaction, which holds the user's row as a deposit's checks and write do (rule 103).
    return asUser(pool, user.id, async (client) => {
      await client.query("INSERT INTO api.cancels (user_id, names, target, recorded) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [
        user.id,
        names,
        target,
        now,
      ]);
      await deleteCancelledDeposits(client, user.id, { names, target });
      if (verified.target instanceof Uint8Array && names === "intent") {
        await endGrant(client, user.id, verified.target, now);
      }
      return ok({ [names]: target, recorded: true });
    });
  };
}

/**
 * Rule 150: a web device's retire, verified by the core as crypto objects rule 258 says (its own `background` key, a web entry of the last head, even
 * past its `until`). The backend records the device as retired for good, since no chain does, and ends everything it held here: its wraps, its
 * talk wraps (rule 244), its registration and push token, its sessions. Its request proofs are refused from then on (`web-device.ts`). Recording
 * one again changes nothing.
 */
function retireDevice(pool: pg.Pool, userId: string, device: Uint8Array, now: number) {
  return asUser(pool, userId, async (client) => {
    await client.query("INSERT INTO api.retired_devices (user_id, device, at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [userId, device, now]);
    await deleteWrapsOf(client, userId, device);
    await deleteTalkWrapsOf(client, userId, device);
    await removeDevices(client, userId, [device], now);
    return { ...ok({ device: encodeBase64url(device), recorded: true }), log: { event: "retire" as const } };
  });
}
