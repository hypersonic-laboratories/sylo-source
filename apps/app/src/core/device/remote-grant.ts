/**
 * Turning Remote on and off from the Hub (client protocol, rule 1095; crypto objects spec, rule 308): adding Remote signs a grant that says yes, with a presence key
 * after the person's own check (Face ID, Touch ID, the passcode, a passkey check on a computer), and removing it signs one that says no with the background key,
 * which asks nobody. The grant is made by the crypto core on this device and sent to your Sylo, which only relays it: each of the person's computers checks it
 * itself. `seq` is one above the newest grant this device has been told of, in the Remote entry of the apps record or kept here from before: the entry, and the
 * grant it tells, go with Remote's removal, and a grant at a `seq` already used is refused.
 *
 * A browser's companion never signs one, and a device that cannot confirm changes nothing.
 *
 *   const unlink = linkRemoteGrant(chat, source, keptAsked(deviceStore()));   // session/SessionBridge.tsx, beside the kept calls
 *   await addRemote(() => apps.add("remote"));               // the Hub's Add
 *   await removeRemote(() => apps.uninstall("remote"));      // the Hub's Remove
 */
import { t } from "@lingui/core/macro";
import type { RemoteGrantInfo } from "@sylo/protocol/client/frames";
import type { ChatStore } from "../chat/store.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import type { RemoteGrantSource } from "./this-device.ts";

/**
 * How a grant's signature went: the signed object in base64url, or why there is none: the person cancelled the check, no check is set up here, this phone's keys
 * have not moved into its secure hardware yet, or the core refused it. Nothing is signed unless it is `ok`.
 */
export type GrantSigned =
  | { readonly ok: true; readonly signed: string }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "keys_moving" | "refused" };

export interface RemoteGrantDevice {
  /** The account this device is on, base64url: what the person's asks are remembered under. */
  readonly account: string;
  /** A grant for `on` at `seq` over the newest key-bundle head this device verified, from its own clock. `on: true` asks the person's check first; `on: false` asks nobody. */
  sign(on: boolean, seq: number): Promise<GrantSigned>;
}

/** What this needs of the chat: src/core's chat store has it. */
export type RemoteGrantChat = Pick<ChatStore, "remoteGrant" | "appsHeard" | "takesRemoteGrant" | "remoteGrantSet" | "subscribe"> & {
  getSnapshot(): Pick<ReturnType<ChatStore["getSnapshot"]>, "isOpen" | "isCompanion" | "appsRecord">;
};

export type GrantRefusal = Extract<GrantSigned, { ok: false }>["reason"] | "companion" | "unsupported" | "no_device";
export type GrantOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: GrantRefusal };

/**
 * What this device remembers of each account's grants: whether it already asked for the person's check (so a refusal is not asked again at every launch, and an
 * add that asked is not followed by the migration's ask), and the newest `seq` it was told of (so a yes after a removal is signed above the no).
 */
export interface GrantAsked {
  has(account: string): Promise<boolean>;
  add(account: string): Promise<void>;
  /** The newest `seq` kept for `account`, 0 when none. */
  seq(account: string): Promise<number>;
  /** Keeps `seq` for `account` when it is newer than the one kept. */
  saw(account: string, seq: number): Promise<void>;
}

/** The memory kept on this device, under keys of each account's own. */
export function keptAsked(store: DeviceStore): GrantAsked {
  const key = (account: string) => `sylo.remote-grant-asked.${account}`;
  const seqKey = (account: string) => `sylo.remote-grant-seq.${account}`;
  const seq = async (account: string): Promise<number> => {
    const kept = Number(await store.get(seqKey(account)));
    return Number.isSafeInteger(kept) && kept > 0 ? kept : 0;
  };
  return {
    has: async (account) => (await store.get(key(account))) !== undefined,
    add: (account) => store.set(key(account), "1"),
    seq,
    saw: async (account, next) => {
      if (Number.isSafeInteger(next) && next > (await seq(account))) {
        await store.set(seqKey(account), String(next));
      }
    },
  };
}

interface Linked {
  readonly chat: RemoteGrantChat;
  readonly source: RemoteGrantSource | undefined;
  readonly asked: GrantAsked | undefined;
}

let linked: Linked | undefined;
/** The Hub's add while it runs: a second press joins it, and the migration's ask waits it out, so one add is one check and one grant. */
let adding: Promise<string | undefined> | undefined;

/** Whether the person's own check was put to them: anything but a device that has no check yet, or no device. */
const wasAsked = (outcome: GrantOutcome): boolean =>
  outcome.ok || (outcome.reason !== "unavailable" && outcome.reason !== "keys_moving" && outcome.reason !== "no_device" && outcome.reason !== "unsupported");

/** Signs `on` for the linked chat and sends it. Nothing is signed for a companion, and nothing is sent unless the person's check passed (or none was needed). */
async function sign(on: boolean, now: Linked | undefined = linked): Promise<GrantOutcome & { readonly account?: string }> {
  if (now === undefined) {
    return { ok: false, reason: "no_device" };
  }
  const { chat } = now;
  if (chat.getSnapshot().isCompanion === true) {
    return { ok: false, reason: "companion" };
  }
  if (!chat.takesRemoteGrant) {
    return { ok: false, reason: "unsupported" };
  }
  const device = await now.source?.device();
  if (device === undefined) {
    return { ok: false, reason: "no_device" };
  }
  const told = chat.remoteGrant?.seq ?? 0;
  const kept = (await now.asked?.seq(device.account)) ?? 0;
  const signed = await device.sign(on, Math.max(told, kept) + 1);
  if (!signed.ok) {
    return { ok: false, reason: signed.reason, account: device.account };
  }
  // The connection may have dropped while the person's check was open: a grant not sent is not a grant turned on.
  if (!chat.remoteGrantSet(signed.signed)) {
    return { ok: false, reason: "unsupported", account: device.account };
  }
  await now.asked?.saw(device.account, Math.max(told, kept) + 1);
  return { ok: true, account: device.account };
}

/** The grant that stands says Remote is on: no second check for a yes the person already gave. */
const standsOn = (grant: RemoteGrantInfo | undefined): boolean => grant?.on === true;

/**
 * Adds Remote from the Hub: the person's check first, then the grant, then `add` (the record's own change). Undefined when it was added; otherwise the words for why
 * nothing changed. A Sylo that takes no grants adds it as before.
 */
export function addRemote(add: () => boolean): Promise<string | undefined> {
  adding ??= adds(add).finally(() => {
    adding = undefined;
  });
  return adding;
}

async function adds(add: () => boolean): Promise<string | undefined> {
  const now = linked;
  if (!standsOn(now?.chat.remoteGrant)) {
    const outcome = await sign(true, now);
    // The person was asked here: the migration's own ask, which would see Remote added before your Sylo tells the grant back, must not ask again.
    if (outcome.account !== undefined && wasAsked(outcome)) {
      await now?.asked?.add(outcome.account);
    }
    if (!outcome.ok && outcome.reason !== "unsupported") {
      return refusedWords(outcome.reason);
    }
  }
  return add() ? undefined : refusedWords("refused");
}

/** Removes Remote from the Hub: `remove` (the record's own change), then a grant that says no, signed with the background key with no prompt. True when it was removed. */
export async function removeRemote(remove: () => boolean): Promise<boolean> {
  if (!remove()) {
    return false;
  }
  if (linked?.chat.remoteGrant?.on) {
    await sign(false);
  }
  return true;
}

/**
 * The words for a refusal, in Sylo's voice and short. `unavailable` and `keys_moving` are about this device having no check to confirm with yet; the rest are the
 * person's own no or a failure.
 */
export function refusedWords(reason: GrantRefusal): string {
  switch (reason) {
    case "cancelled":
      return t`Code isn't on. Confirm it's you to add it.`;
    case "unavailable":
      return t`This device can't confirm it's you yet. Set up Face ID, a fingerprint or a passcode, then add Code.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try adding Code again in a moment.`;
    case "companion":
      return t`Add Code from the app on your phone or computer.`;
    default:
      return t`Couldn't add Code. Try again.`;
  }
}

/**
 * Links `chat` so the Hub's Add and Remove can sign, and so a device where Remote is already added and no grant stands asks once and signs one (the one that turned
 * Remote on at link time is gone). Returns the unlink.
 */
export function linkRemoteGrant(chat: RemoteGrantChat, source: RemoteGrantSource | undefined, asked: GrantAsked): () => void {
  const now: Linked = { chat, source, asked };
  linked = now;
  let busy = false;
  let seen = 0;
  const remember = async (): Promise<void> => {
    const told = chat.remoteGrant?.seq ?? 0;
    if (told <= seen) {
      return;
    }
    seen = told;
    const account = (await source?.device())?.account;
    if (account !== undefined) {
      await asked.saw(account, told);
    }
  };
  const migrate = async (): Promise<void> => {
    void remember();
    const snapshot = chat.getSnapshot();
    const remoteAdded = snapshot.appsRecord?.apps?.some((entry) => entry.app === "remote") === true;
    if (
      busy ||
      adding !== undefined ||
      !snapshot.isOpen ||
      snapshot.isCompanion === true ||
      !chat.appsHeard ||
      !chat.takesRemoteGrant ||
      chat.remoteGrant !== undefined ||
      !remoteAdded
    ) {
      return;
    }
    busy = true;
    try {
      const account = (await source?.device())?.account;
      if (account === undefined || (await asked.has(account)) || linked !== now || adding !== undefined) {
        return;
      }
      const outcome = await sign(true, now);
      // Remembered once the person was asked or it was signed; a device with no check to ask with yet is tried again at the next launch.
      if (wasAsked(outcome)) {
        await asked.add(account);
      }
    } finally {
      busy = false;
    }
  };
  void migrate();
  const stop = chat.subscribe(() => void migrate());
  return () => {
    stop();
    if (linked === now) {
      linked = undefined;
    }
  };
}
