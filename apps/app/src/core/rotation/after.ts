// What the device a rotation kept remembers of it (crypto objects spec, rules 340 and 343): when it rotated, and a head the two objects
// haven't both taken yet. While the note stays, the device list says what the rotation ended and needs doing again: routines that wait for
// the person's OK, and the computers and browsers that were linked. The person dismisses it; nothing here is a key or names a device.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ListedRoutine } from "@sylo/protocol/client/frames";
import type { DeviceStore } from "../platform/device-store.ts";

const AFTER_KEY = "sylo.rotation.after";

export interface AfterRotation {
  /** When this device's rotation was stored. */
  readonly at: number;
  /** The rotation head, while either object has yet to take it: sent again at each look (rule 340, step 9). */
  readonly unsent?: Uint8Array;
  /** The rotation made new recovery words the person hasn't yet said they saw. Never the words. */
  readonly wordsUnseen?: true;
  /** The account it was made on (base64url): a phone that is on another account by now shows and sends nothing of it. */
  readonly account?: string;
}

/** `after` when it is `account`'s, or names none; undefined for another account's, which is left as it is. */
export function afterOf(after: AfterRotation | undefined, account: string): AfterRotation | undefined {
  return after?.account === undefined || after.account === account ? after : undefined;
}

export async function readAfter(store: DeviceStore): Promise<AfterRotation | undefined> {
  let value: unknown;
  try {
    value = JSON.parse((await store.get(AFTER_KEY)) ?? "null");
  } catch {
    return undefined;
  }
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  const at = member("at");
  const head = member("unsent");
  const unsent = typeof head === "string" ? decodeBase64url(head) : undefined;
  const unseen = member("wordsUnseen") === true ? { wordsUnseen: true as const } : {};
  const account = member("account");
  const named = typeof account === "string" ? { account } : {};
  return typeof at === "number" ? { at, ...(unsent === undefined ? {} : { unsent }), ...unseen, ...named } : undefined;
}

export async function keepAfter(store: DeviceStore, after: AfterRotation | undefined): Promise<void> {
  if (after === undefined) {
    await store.delete(AFTER_KEY);
    return;
  }
  const unsent = after.unsent === undefined ? {} : { unsent: encodeBase64url(after.unsent) };
  const named = after.account === undefined ? {} : { account: after.account };
  await store.set(AFTER_KEY, JSON.stringify({ at: after.at, ...unsent, ...(after.wordsUnseen === true ? { wordsUnseen: true } : {}), ...named }));
}

/**
 * The routines that wait for the person's OK after a rotation (crypto objects spec, rule 343): those your Sylo lists as waiting on a device
 * (`needs`) and not being stopped. The kept device renews its own without asking, which clears their `needs`; what a removed device signed
 * can't be renewed by anyone, and stays here until the person signs it again, as an edit of the routine does.
 */
export function waitingRoutines(routines: readonly ListedRoutine[] | undefined): readonly ListedRoutine[] {
  return (routines ?? []).filter((listed) => listed.needs !== undefined && listed.state !== "stopping");
}
