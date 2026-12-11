// Scope wraps (crypto objects spec, rule 256; backend API spec, rules 149, 151 and 152): after any head this device signs that adds an epoch of a
// scope a web device may hold, this device seals that epoch's secret to each web entry the head still lists and puts it with the backend, before
// the head counts done. The one place that does it, so a head that rotates a Vault key (removal of a web device, rule 257) and any other head that
// adds epochs are wrapped the same way.
//
// A wrap goes only to an entry that is listed by the head, not past its `until` at the head's time, and not retired (a retired device has no
// registration at the backend any more, rule 150), and only for the scopes the entry's sealed `device` record names (rule 152), never for a
// scope its approver did not verify in the join. The secret is derived and sealed in the crypto core to the recipient the head lists for the
// entry; no caller names a key or a secret here.
import type { Answered, DevicesRoutes } from "./backend.ts";
import type { DevicesDevice, WebView } from "./device.ts";
import { readRecords, recordId } from "./records.ts";

/** What putting the wraps of one head came to: all stored (or none due), or the first thing that kept some back. */
export type Wrapped = { readonly ok: true; readonly count: number } | { readonly ok: false; readonly code: string };

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** The web entries `view` lists that are due a wrap: still listed by the newest head this device holds, not past their end, and registered (not retired, rule 150). */
async function dueEntries(device: DevicesDevice, routes: DevicesRoutes, view: WebView): Promise<Answered<readonly WebView["entries"][number][]>> {
  // listed by this head and by the newest one this device holds (a later head may have dropped it, and the core seals only to a listed entry)
  const now = device.listed();
  const due = view.entries.filter((entry) => entry.until > view.at && now.some((each) => each.web !== undefined && same(each.id, entry.id)));
  if (due.length === 0) {
    return { ok: true, value: [] };
  }
  const registered = await routes.devices();
  if (!registered.ok) {
    return registered;
  }
  // a web entry with no registration was retired (rule 150): its wraps are deleted by the backend, and it would be refused a new one
  return { ok: true, value: due.filter((entry) => registered.value.devices.some((each) => each.platform === "web" && same(each.device, entry.id))) };
}

/**
 * Puts a wrap of every epoch `head` adds, for each web entry it lists that is unexpired, not retired and holds that scope. `head` is one this
 * device signed and keeps. Wraps already stored are put again harmlessly (the backend replaces one for the same device, scope and epoch), so a retry
 * after a lost answer is the same call. `scope_wrap` is the code when the core refused to seal one.
 */
export async function putScopeWraps(device: DevicesDevice, routes: DevicesRoutes, head: Uint8Array): Promise<Wrapped> {
  const view = device.webView?.(head);
  if (view === undefined || view.added.length === 0 || view.entries.length === 0 || device.sealScopeWrap === undefined) {
    return { ok: true, count: 0 };
  }
  const live = await dueEntries(device, routes, view);
  if (!live.ok) {
    return live;
  }
  if (live.value.length === 0) {
    return { ok: true, count: 0 };
  }
  const records = await readRecords(device, routes, "device");
  if (!records.ok) {
    return records;
  }
  let count = 0;
  for (const entry of live.value) {
    const named = records.value.find((record) => record.id === recordId(entry.id))?.names.scopes ?? [];
    for (const { scope, epoch } of view.added.filter((added) => named.includes(added.scope))) {
      const envelope = device.sealScopeWrap(entry.id, scope, epoch);
      if (envelope === undefined) {
        return { ok: false, code: "scope_wrap" };
      }
      const put = await routes.putScopeWrap({ device: entry.id, scope, epoch, envelope }, device.requestProof);
      if (!put.ok) {
        return put;
      }
      count += 1;
    }
  }
  return { ok: true, count };
}
