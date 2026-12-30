// What the look at the account's talk keys (./talk-keys.ts) asks of the backend beyond the person record and the vault's records: the chain, a plain
// head stored, and whether a request proof made with this phone's clock is taken. And what posting a browser's talk wraps asks (./talk-wraps.ts).
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type AppDevice, asCode } from "../device/app-device.ts";
import type { DevicePlatform } from "../device/enroll.ts";
import { DEVICE_KIND, deleteTalkWraps, devicesRoutes, putTalkWrap } from "../devices/backend.ts";
import { readRecords, recordId, writeRecord } from "../devices/records.ts";
import { type BackendTarget, fetchChain, type Prover, postHead, registration } from "../recovery/backend.ts";
import { vaultRecords } from "../vault/records.ts";
import { readOwnRecord } from "./own-line.ts";
import { TALK_KIND, type TalkRoutes } from "./talk-keys.ts";
import type { TalkWrapDevice, TalkWrapRoutes } from "./talk-wraps.ts";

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

/**
 * The backend's side of a browser's talk wraps (backend API spec, rule 244) for `device`, a full device whose part `wraps` is: the newest talk card from the
 * person record, the vault's talk records, the web registrations, which web devices' sealed records say `talk`, and the put and delete, each proven by it.
 */
export function talkWrapRoutes(target: BackendTarget, device: Pick<AppDevice, "account" | "devices">, wraps: TalkWrapDevice): TalkWrapRoutes {
  const routes = devicesRoutes({ ...target, edgeOrigin: "" });
  const prove = (request: Parameters<TalkWrapDevice["requestProof"]>[0]): Uint8Array => wraps.requestProof(request);
  return {
    chain: () => fetchChain(target).catch(() => undefined),
    newestCard: async () => {
      const read = await readOwnRecord(target, device.account()).catch(() => undefined);
      return read?.ok === true ? (read.talk ?? "none") : undefined;
    },
    talkRecords: () =>
      vaultRecords(target)
        .list(TALK_KIND)
        .catch(() => undefined),
    registered: async () => {
      const listed = await routes.devices();
      return listed.ok ? new Set(listed.value.devices.filter((each) => each.platform === "web").map((each) => encodeBase64url(each.device))) : undefined;
    },
    givenChats: async () => {
      const read = await readRecords(device.devices(), routes, DEVICE_KIND).catch(() => undefined);
      return read?.ok === true ? new Set(read.value.filter((record) => record.names.talk === true).map((record) => record.id)) : undefined;
    },
    put: (wrap) => putTalkWrap(target, wrap, prove),
    remove: (web) => deleteTalkWraps(target, web, prove),
  };
}

/**
 * Writes the sealed `device` record of the web device `browser` with `talk` `false` (backend API spec, rule 152), everything else in it as it is: read now, and
 * read again if another device wrote it first. A browser whose record isn't there, or already says no, has nothing to write.
 */
export async function writeTalkOff(
  target: BackendTarget,
  device: Pick<AppDevice, "devices">,
  browser: Uint8Array,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }> {
  const routes = devicesRoutes({ ...target, edgeOrigin: "" });
  const listing = device.devices();
  const id = recordId(browser);
  const now = async () => {
    const read = await readRecords(listing, routes, DEVICE_KIND);
    return read.ok ? { ok: true as const, record: read.value.find((record) => record.id === id) } : read;
  };
  const read = await now().catch(() => ({ ok: false as const, code: "network" }));
  if (!read.ok) {
    return read;
  }
  if (read.record === undefined || read.record.names.talk !== true) {
    return { ok: true };
  }
  const written = await writeRecord(
    listing,
    routes,
    { kind: DEVICE_KIND, id, version: read.record.version },
    { ...read.record.names, talk: false },
    {
      again: async () => {
        const again = await now().catch(() => undefined);
        return again?.ok === true && again.record !== undefined && again.record.names.talk === true ? { ...again.record.names, talk: false } : undefined;
      },
    },
  ).catch(() => ({ ok: false as const, code: "network" }));
  if (written.ok || written.code !== "version_conflict") {
    return written.ok ? { ok: true } : written;
  }
  // written by another device meanwhile: done only if it says no now, as one written without `talk` does
  const after = await now().catch(() => undefined);
  return after?.ok === true && after.record?.names.talk !== true ? { ok: true } : { ok: false, code: "version_conflict" };
}
