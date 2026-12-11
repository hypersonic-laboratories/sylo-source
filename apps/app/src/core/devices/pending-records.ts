// A sealed record the approving device wrote that didn't go (backend API spec, rules 138 and 152): a web device's `scopes` live there and nowhere
// else (the head doesn't carry them), so one lost write would leave that computer without a wrap at every later rotation; and a name written
// while the computer that hosts the Sylo was away would be lost, as no other device writes it. The approving device keeps what it meant to
// write, and the device list's next look writes it again, until the records' keeper takes it or the device is gone.
import type { DeviceStore } from "../platform/device-store.ts";
import type { DevicesRoutes } from "./backend.ts";
import type { DevicesDevice } from "./device.ts";
import { type Names, namesOf, type RecordKind, recordId, writeRecord } from "./records.ts";

const PENDING_RECORDS_KEY = "sylo.pending-records";

/** A record to write: the kind and id (base64url) of what it names, and what it says. */
export interface PendingRecord {
  readonly kind: RecordKind;
  readonly id: string;
  readonly names: Names;
}

async function readPending(store: DeviceStore): Promise<PendingRecord[]> {
  const text = await store.get(PENDING_RECORDS_KEY);
  if (text === undefined) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(text);
    const kept: PendingRecord[] = [];
    for (const each of Array.isArray(value) ? value : []) {
      const kind: unknown = Reflect.get(each ?? {}, "kind");
      const id: unknown = Reflect.get(each ?? {}, "id");
      const names = namesOf(Reflect.get(each ?? {}, "names"));
      if ((kind === "device" || kind === "login") && typeof id === "string" && names !== undefined) {
        kept.push({ kind, id, names });
      }
    }
    return kept;
  } catch {
    return [];
  }
}

async function keepPending(store: DeviceStore, pending: readonly PendingRecord[]): Promise<void> {
  await (pending.length === 0 ? store.delete(PENDING_RECORDS_KEY) : store.set(PENDING_RECORDS_KEY, JSON.stringify(pending)));
}

/** Keeps `record` to be written at the device list's next look; one kept for the same kind and id is replaced. */
export async function keepRecord(store: DeviceStore, record: PendingRecord): Promise<void> {
  const others = (await readPending(store)).filter((each) => each.kind !== record.kind || each.id !== record.id);
  await keepPending(store, [...others, record]);
}

/**
 * Writes the records kept, each as version 1: the ones the records' keeper took are let go, and so are those of a device this device no longer
 * lists and, when `logins` gives the grants (base64url) of the logins still on, those of a login that isn't. Anything that didn't go stays.
 */
export async function resendRecords(
  device: DevicesDevice,
  routes: Pick<DevicesRoutes, "changeset">,
  store: DeviceStore,
  logins?: () => Promise<ReadonlySet<string> | undefined>,
): Promise<void> {
  const pending = await readPending(store);
  if (pending.length === 0) {
    return;
  }
  const listed = new Set(device.listed().map((entry) => recordId(entry.id)));
  const live = pending.some((record) => record.kind === "login") ? await logins?.() : undefined;
  const stays: PendingRecord[] = [];
  for (const record of pending) {
    // nothing is left to name: a device removed, or a login that ended or that the backend no longer keeps
    if ((record.kind === "device" && !listed.has(record.id)) || (record.kind === "login" && live !== undefined && !live.has(record.id))) {
      continue;
    }
    // A record already there is taken as it is (`adopt`): the first write landing after its caller gave up (an ask the computer took once a
    // channel opened), or a rename since. Writing over it could undo a rename; leaving it can't lose a name, which is already there.
    const written = await writeRecord(device, routes, { kind: record.kind, id: record.id, version: 0 }, record.names, { adopt: true }).catch(() => undefined);
    if (written?.ok !== true) {
      stays.push(record);
    }
  }
  await keepPending(store, stays);
}
