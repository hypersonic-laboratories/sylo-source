// Removing a full device from another one (backend API spec, rules 22 and 140; crypto objects spec, rules 66 and 114 to 115). This device
// signs the change statement with its presence key and the head without that device, then stores the head with the backend, which removes
// the device's registration, ends its sessions and the web logins it approved; and sends the head to both objects on the edge's cancel route,
// so your Sylo closes its connections and drops what it signed, and the key-release Worker releases nothing more under it. The change counts
// done only once both objects take that head and pin it or a later one. A head the backend didn't take, for any reason but another device's
// head first, is kept, sent to both objects anyway, and posted again at the next look until it is stored. A head either object answers
// `bundle_fork` can't finish: it is sent no more, and the person is told.
//
// One kind of head is never kept or sent to the objects before the backend holds it: a head that changes the trusted set on an account that
// has a line (crypto objects spec, rule 357; backend API spec, rules 22 and 209). The backend stores such a head only with the line
// statement that states it, the objects hold no line and would take the head alone, and a head they pinned that the backend can never
// store parts the two for good. So it goes to the backend with its statement in the one request. Refused, or with another head in its
// place, the removal simply didn't happen: nothing is kept, nothing is sent on, and the person does it again. With no answer, the head
// may have been stored: it is noted with its statement, still kept nowhere and sent to no object, and the same bytes go to the backend
// again at the next look; only once the backend holds it does this device keep it and send it on. The same holds, in every build, for a
// head the backend refuses for its line (`line_missing` and the like): a build that makes no statement has made a head that can never land.
//
// Removing a web device (crypto objects spec, rules 257 and 151) is the same, with a head that also adds a new epoch of each of the six scopes;
// before the removal counts done this device puts a scope wrap of each new epoch for every web device the head still lists (scope-wraps.ts).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { isOnLine, type LineSource, lineForAct, lineFrom, type OnLine, USE_PHONE } from "../people/own-line.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import type { DevicesRoutes, HeadStored, Pin, PushAnswer } from "./backend.ts";
import type { DevicesDevice } from "./device.ts";
import { payWraps } from "./lapsed-wraps.ts";
import { putScopeWraps } from "./scope-wraps.ts";

/**
 * What a removal came to. `removed`: stored, and taken by both objects. `pending`: signed and kept by this device, with the backend or an
 * object yet to take it, which this device keeps sending. `unfinished`: signed and kept by this device, but an object holds another head at
 * its `seq`, a fork only a pin reset clears (crypto objects rule 100), so this device sends it no more. `unconfirmed`: signed with its
 * line statement and sent, with no answer: nothing is removed and nothing kept by this device until the backend holds it, and the same
 * bytes go again at the next look. Or why nothing was removed, a code
 * (`cancelled` when the check was dismissed, ...).
 */
export type Removed =
  | { readonly ok: true; readonly state: "removed" | "pending" | "unfinished" | "unconfirmed" }
  | { readonly ok: false; readonly code: string };

/** What both objects made of a head: both took it with a pin at or past it; either holds another head at its `seq`; or not both yet. */
export type Pushed = "taken" | "forked" | "pending";

/** A signed head with its `seq` and id, as the crypto core decoded it: what a push compares the objects' pins with. */
export interface SignedHead {
  readonly head: Uint8Array;
  readonly seq: number;
  readonly id: Uint8Array;
  /** The line statement that goes to the backend with the head in the one request, when the head changes the trusted set of an account that has a line. */
  readonly line?: Uint8Array;
}

/** What the backend says of a head it refused for the account's line (backend API spec, rules 22 and 209), as `bundle_refused`'s `detail`. */
const LINE_DETAILS: ReadonlySet<string> = new Set(["line_missing", "line_mismatch", "line_broken", "stale_line", "line_full"]);

/** A removal head this device signed and kept, and hasn't seen through: whether the backend stored it, and whether both objects pin it. */
interface Pending {
  readonly head: string;
  readonly seq: number;
  readonly id: string;
  readonly stored: boolean;
  /** The scope wraps of the head's new epochs are stored (crypto objects rule 256); absent in one kept before they were, which had none. */
  readonly wrapped?: boolean;
  /** The line statement that goes to the backend with the head, base64url, for a head that changes the trusted set of an account with a line. */
  readonly line?: string;
  /** False for a head this device has not kept yet: one with a line statement, which it keeps only once the backend holds it. */
  readonly kept?: boolean;
}

const PENDING_KEY = "sylo.devices.pending";
/** How many times a push goes round within one try: the heads an object lacks, then the head again. */
const PUSH_ROUNDS = 3;
/** What an object answers a head when its pinned chain holds another at that `seq` (crypto objects rule 66). */
const FORK = "bundle_fork";

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/**
 * Whether an object took `head` (`word` is `"taken"`, rule 93) and names a pin at or past it. A later pin alone isn't enough: in a fork the
 * object's chain holds another head at that `seq`, and it answers `bundle_fork`; it takes a head older than its pin only when its chain holds it.
 */
function takesIt(pin: Pin | undefined, word: string | undefined, head: SignedHead): boolean {
  return word === "taken" && pin !== undefined && (pin.seq > head.seq || (pin.seq === head.seq && same(pin.id, head.id)));
}

/** What one answer on the edge's cancel route says of `head`. */
function judged({ sylo, keyrelease, syloHead, keyreleaseHead, refused }: PushAnswer, head: SignedHead): Pushed {
  if (takesIt(sylo, syloHead, head) && takesIt(keyrelease, keyreleaseHead, head)) {
    return "taken";
  }
  // An object's pinned chain holds another head at this `seq` (as does the edge's, refusing it for both): pins never move back, so only a
  // pin reset clears it (crypto objects rules 66 and 100), and sending it again changes nothing.
  return syloHead === FORK || keyreleaseHead === FORK || refused === FORK ? "forked" : "pending";
}

async function readPending(store: DeviceStore): Promise<Pending | undefined> {
  const text = await store.get(PENDING_KEY);
  if (text === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    const isPending =
      typeof value === "object" &&
      value !== null &&
      typeof Reflect.get(value, "head") === "string" &&
      typeof Reflect.get(value, "id") === "string" &&
      typeof Reflect.get(value, "seq") === "number";
    return isPending ? (value as Pending) : undefined;
  } catch {
    return undefined;
  }
}

async function keepPending(store: DeviceStore, pending: Pending | undefined): Promise<void> {
  await (pending === undefined ? store.delete(PENDING_KEY) : store.set(PENDING_KEY, JSON.stringify(pending)));
}

/**
 * Sends `head` to both objects (rule 22): then the heads after the older of their pins, from this device's chain, and the head again, until
 * both answers take it and name a pin at or past it (`taken`), or either answers it `bundle_fork` (`forked`).
 */
export async function pushHead(device: DevicesDevice, routes: DevicesRoutes, head: SignedHead): Promise<Pushed> {
  const account = device.account();
  for (let round = 0; round < PUSH_ROUNDS; round += 1) {
    const answered = await routes.pushHead(account, head.head);
    if (!answered.ok) {
      return "pending";
    }
    const verdict = judged(answered.value, head);
    if (verdict !== "pending") {
      return verdict;
    }
    // The edge takes a chain one head after another, each following on from the older pin (rule 91).
    const behind = Math.min(answered.value.sylo?.seq ?? -1, answered.value.keyrelease?.seq ?? -1);
    for (const earlier of device.heads().slice(behind + 1, head.seq)) {
      const sent = await routes.pushHead(account, earlier);
      if (!sent.ok) {
        return "pending";
      }
    }
  }
  return "pending";
}

/**
 * Stores `head` with the backend (rule 22): stored; or, when the backend refused it or didn't answer, the chain fetched once more, which
 * shows whether it was stored and only the answer lost. `conflict` when another device's head took its place, which the backend serves and
 * this device verifies and takes.
 */
async function storeHead(
  device: DevicesDevice,
  routes: DevicesRoutes,
  head: SignedHead,
  isKept: boolean,
): Promise<"stored" | "conflict" | "not_stored" | "unknown" | { readonly never: string }> {
  const posted = head.line === undefined ? await routes.postHead(head.head) : await routes.postHead(head.head, head.line);
  if (posted === "stored") {
    return "stored";
  }
  const fetched = await routes.chain();
  if (fetched.ok && fetched.value.some((each) => same(each, head.head))) {
    return "stored";
  }
  if (!isKept && posted === "conflict" && fetched.ok && (await device.adoptChain(fetched.value))) {
    return "conflict";
  }
  return notStored(head, posted);
}

/**
 * What a head that isn't stored comes to. One that moves the line is kept nowhere and goes to no object (see the top of this file):
 * `never`, with why, when the backend refused it for its line, refused it at all, or holds another head in its place; `unknown` when
 * there was no answer, since it may be stored. Any other head is `not_stored`, and is kept and sent on as it always was.
 */
function notStored(head: SignedHead, posted: Exclude<HeadStored, "stored">): "not_stored" | "unknown" | { readonly never: string } {
  const refused = typeof posted === "object" ? posted : undefined;
  if (refused?.refused === "bundle_refused" && refused.detail !== undefined && LINE_DETAILS.has(refused.detail)) {
    return { never: refused.detail };
  }
  if (head.line === undefined) {
    return "not_stored";
  }
  if (posted === "conflict") {
    return { never: "head_conflict" };
  }
  return refused === undefined ? "unknown" : { never: refused.detail ?? refused.refused };
}

/** Notes a head that may be stored, with its statement: kept nowhere and sent to no object, and posted again at the next look. */
async function noteUnknown(store: DeviceStore, head: SignedHead): Promise<Removed> {
  await keepPending(store, {
    head: encodeBase64url(head.head),
    seq: head.seq,
    id: encodeBase64url(head.id),
    stored: false,
    kept: false,
    ...(head.line === undefined ? {} : { line: encodeBase64url(head.line) }),
  });
  return { ok: true, state: "unconfirmed" };
}

/** A head that can never land: noted no more where it was (or would be), with why nothing was removed. */
async function neverLands(store: DeviceStore, head: SignedHead, wasKept: boolean, code: string): Promise<Removed> {
  if (wasKept || head.line !== undefined) {
    await keepPending(store, undefined);
  }
  return { ok: false, code };
}

/**
 * Sees a signed removal head through: stored, kept, sent to both objects; kept to send again when any of it didn't go, and dropped when it
 * can't finish.
 */
async function settle(
  device: DevicesDevice,
  routes: DevicesRoutes,
  store: DeviceStore,
  head: SignedHead,
  was: { readonly stored: boolean; readonly kept: boolean; readonly wrapped?: boolean },
): Promise<Removed> {
  let isStored = was.stored;
  if (!isStored) {
    const stored = await storeHead(device, routes, head, was.kept);
    if (stored === "conflict" || typeof stored === "object") {
      return neverLands(store, head, was.kept, stored === "conflict" ? "head_conflict" : stored.never);
    }
    if (stored === "unknown") {
      return noteUnknown(store, head);
    }
    isStored = stored === "stored";
  }
  if (!was.kept) {
    // From here on this device counts the device removed, whatever answers: a head the backend didn't take still goes to both objects.
    await device.keepHead(head.head);
  }
  // Wraps come after the head is this device's and before it counts done (rule 256): a Vault key the web devices that stay can't open is no rotation
  const isWrapped = was.wrapped === true || (await putScopeWraps(device, routes, head.head)).ok;
  const pushed = await pushHead(device, routes, head);
  if (pushed === "forked") {
    // Kept, it would be sent at every look for good. This device's chain keeps the head (a pin never moves back), and a look still posts it
    // to a backend whose chain is behind, as it does any head this device holds.
    await keepPending(store, undefined);
    return { ok: true, state: "unfinished" };
  }
  const isSettled = isStored && pushed === "taken" && isWrapped;
  await keepPending(
    store,
    isSettled ? undefined : { head: encodeBase64url(head.head), seq: head.seq, id: encodeBase64url(head.id), stored: isStored, wrapped: isWrapped },
  );
  return { ok: true, state: isSettled ? "removed" : "pending" };
}

/**
 * Drops the web entries that lapsed in a head of their own before the head this device is about to sign (crypto objects spec, rules 251 and
 * 257), and puts the wraps of its epochs; the removal that follows is refused as `wrong_until` without it. `lapsed` is the code when it could not
 * be signed or stored. A wrap that did not go stays owed to the next look (./lapsed-wraps.ts); it is not a reason to stop.
 */
async function clearLapsed(
  device: DevicesDevice,
  routes: DevicesRoutes,
  store: DeviceStore,
): Promise<{ readonly ok: false; readonly code: "lapsed" } | undefined> {
  const dropped = await device.dropLapsed?.({
    post: async (head) => {
      const stored = await routes.postHead(head);
      return stored === "stored" || stored === "conflict" ? stored : "failed";
    },
    chain: async () => {
      const chain = await routes.chain();
      return chain.ok ? chain.value : undefined;
    },
  });
  if (dropped === false) {
    return { ok: false, code: "lapsed" };
  }
  await payWraps(device, routes, store);
  return undefined;
}

/**
 * Removes `target` from the account: the chain read first, so the removal follows the newest head; the person's presence check showing
 * `prompt`; then the head stored, kept and sent to both objects.
 */
export async function removeDevice(input: {
  readonly device: DevicesDevice;
  readonly routes: DevicesRoutes;
  readonly store: DeviceStore;
  readonly target: Uint8Array;
  readonly prompt: string;
  /** Takes the account's served line, checked, just before the removal is signed, where the build reads one (`RELEASE.peers`). */
  readonly line?: LineSource;
}): Promise<Removed> {
  const { device, routes, store } = input;
  const fetched = await routes.chain();
  if (fetched.ok) {
    await device.adoptChain(fetched.value);
  }
  const lapsed = await clearLapsed(device, routes, store);
  if (lapsed !== undefined) {
    return lapsed;
  }
  // A line that wasn't taken stops only a removal that would move it: the device is given why, and decides (a browser's never is).
  const line = lineForAct(await lineFrom(input.line));
  const signed = line === undefined ? await device.signRemoval(input.target, input.prompt) : await device.signRemoval(input.target, input.prompt, line);
  if (!signed.ok) {
    return signed;
  }
  const placed = device.headOf(signed.head);
  if (placed === undefined) {
    return { ok: false, code: "invalid_object" };
  }
  return settle(
    device,
    routes,
    store,
    { head: signed.head, ...placed, ...(signed.line === undefined ? {} : { line: signed.line }) },
    { stored: false, kept: false },
  );
}

/**
 * Why a head made with no statement is never sent, when the account's line would have to state it: the person uses their phone
 * (`use_phone`), or the line wasn't taken (its code). Undefined for a head the line needn't state.
 */
function strandsLine(device: DevicesDevice, line: OnLine | undefined, head: Uint8Array): string | undefined {
  const why = line?.untaken ?? (isOnLine(line) ? USE_PHONE : undefined);
  return why !== undefined && device.movesLine?.(head) === true ? why : undefined;
}

/**
 * Sends again what a removal this device signed left undone: the head posted until the backend stores it, and to both objects until they pin
 * it or either answers it `bundle_fork`. Undefined when nothing is left.
 */
export async function resumeRemoval(device: DevicesDevice, routes: DevicesRoutes, store: DeviceStore): Promise<Removed | undefined> {
  const pending = await readPending(store);
  const bytes = pending === undefined ? undefined : decodeBase64url(pending.head);
  const id = pending === undefined ? undefined : decodeBase64url(pending.id);
  if (pending === undefined || bytes === undefined || id === undefined) {
    return undefined;
  }
  const line = typeof pending.line === "string" ? decodeBase64url(pending.line) : undefined;
  if (pending.line !== undefined && line === undefined) {
    // a statement that doesn't read: its head never goes alone
    await keepPending(store, undefined);
    return { ok: false, code: "line_missing" };
  }
  return settle(
    device,
    routes,
    store,
    { head: bytes, seq: pending.seq, id, ...(line === undefined ? {} : { line }) },
    { stored: pending.stored, kept: pending.kept !== false, wrapped: pending.wrapped !== false },
  );
}

/**
 * Brings the Sylo back to the cloud without its computer (client protocol, rule 997): the chain read first, so the head follows the newest;
 * the head signed by this device after the person's presence check showing `prompt`, or by the desktop app's own native code (`native`), which
 * alone signs a home statement on a desktop; then stored, kept and sent to both objects as a removal's is.
 */
export async function dropHome(input: {
  readonly device: DevicesDevice;
  readonly routes: DevicesRoutes;
  readonly store: DeviceStore;
  readonly prompt: string;
  readonly native?: () => Promise<{ readonly ok: true; readonly head: Uint8Array } | { readonly ok: false; readonly code: string }>;
  /** Takes the account's served line, checked, where the build reads one: a head the desktop's native code made that would move it is never sent. */
  readonly line?: LineSource;
  /** The device the native code removes with the home, when it removes one: what says, before the person is asked, that this place can't. */
  readonly removes?: Uint8Array;
}): Promise<Removed> {
  const { device, routes, store } = input;
  const fetched = await routes.chain();
  if (fetched.ok) {
    await device.adoptChain(fetched.value);
  }
  const lapsed = await clearLapsed(device, routes, store);
  if (lapsed !== undefined) {
    return lapsed;
  }
  const line = lineForAct(await lineFrom(input.line));
  const stranded = input.removes === undefined || line === undefined ? undefined : device.strands?.(input.removes, line);
  if (stranded !== undefined) {
    // said before the desktop's native code asks the person for anything
    return { ok: false, code: stranded };
  }
  const signed = input.native !== undefined ? await input.native() : ((await device.signDrop?.(input.prompt)) ?? { ok: false, code: "unavailable_here" });
  if (!signed.ok) {
    return signed;
  }
  const unsent = strandsLine(device, line, signed.head);
  if (unsent !== undefined) {
    return { ok: false, code: unsent };
  }
  const placed = device.headOf(signed.head);
  if (placed === undefined) {
    return { ok: false, code: "invalid_object" };
  }
  return settle(device, routes, store, { head: signed.head, ...placed }, { stored: false, kept: false });
}
