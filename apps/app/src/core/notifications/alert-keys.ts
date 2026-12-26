// What the code that draws a chat's alert on this phone opens it with (crypto objects spec, rules 374 and 382; the chats spec's alerts): one item the
// crypto core seals with `sealAlertKeys` to a P-256 key the phone keeps for that code, holding the alert secret of the account's newest talk card and up
// to 1,000 people, each with the identity key and the number of the newest talk card that this device checked itself, and the name their own card gave.
// On an iPhone that code is the notification extension, which reads the item from the keychain group it shares with the app; on Android it is the app's
// own background task, which reads it from the key module's blobs. Whoever gets the item open reads the first words of alerts to come, never a chat.
//
// The item is made when the session starts and the app comes forward, and again when what it holds changed: the person's newest card (a lock-out),
// a contact added, removed or blocked, or a contact's card number or name. It is never made from anything an alert brought. It goes with the session
// (sign-out, the notifications core's `forget`, and auth/endSession.ts), and once this phone has no part in the chats any more (removed by another
// device, or a core too old): the keeper wipes it then. Lab and default are the same: alerts are delivery, not a gate. Behind `RELEASE.chats`.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { cardNameProblem } from "../people/cards.ts";
import type { PinChecked } from "../people/pin-keeper.ts";

/** The most people an item holds (`alert_keys::MAX_PEOPLE`): past it, those the person wrote with last are kept. */
export const MAX_ALERT_PEOPLE = 1000;
/** How long after each write the item is looked at again while the app runs, for a change nothing told this phone of (a contact's new card). */
export const ALERT_LOOK_MS = 30 * 60_000;
/** How long a burst of changes is waited out before the item is looked at: a link or a block tells several things at once. */
export const ALERT_SETTLE_MS = 3000;
/** The least time between two looks that a change asked for: each look reads the contacts, the pins and the blocks. */
export const ALERT_GAP_MS = 60_000;

/** Someone the phone draws alerts from, as the core's `seal_alert_keys` takes them. */
export interface AlertPerson {
  readonly account: Uint8Array;
  readonly identity: Uint8Array;
  readonly rotations: number;
  readonly n: number;
  readonly name: string;
}

/** A contact as this device's own records and notes hold them, before anything is left out. Nothing here came from an alert. */
export interface AlertCandidate {
  /** Their account id, base64url. */
  readonly account: string;
  /** The name their newest card gave (the people spec, rule 55); none before a card came. */
  readonly name?: string | undefined;
  /** The number of the talk card this device holds of them, which passed its check against the pin (core/people/contact-talk.ts); none before one did. */
  readonly held?: { readonly rotations: number; readonly n: number } | undefined;
  /** Two cards came under one number: nothing is sealed to them, and no alert of theirs names them either. */
  readonly conflict: boolean;
  /** Their identity key as the pin this device keeps of them holds it, at that pin's count of lock-outs; none where no pin passes its check here. */
  readonly pin?: { readonly identity?: Uint8Array | undefined; readonly rotations?: number | undefined } | undefined;
}

/**
 * A contact as the alert keys take them, from their `contact` record, the card this device holds under the link the record names, and the core's check of
 * the pin kept of them: the pin's identity only where the pin is theirs.
 */
export function alertCandidate(
  body: { readonly account: string; readonly card?: { readonly name?: string } | undefined },
  held: { readonly held?: { readonly rotations: number; readonly n: number } | undefined; readonly conflict: boolean },
  pin: PinChecked | undefined,
): AlertCandidate {
  const isTheirs = pin?.ok === true && encodeBase64url(pin.contact) === body.account;
  return {
    account: body.account,
    name: body.card?.name,
    ...(held.held === undefined ? {} : { held: { rotations: held.held.rotations, n: held.held.n } }),
    conflict: held.conflict,
    ...(isTheirs ? { pin: { identity: pin.identity, rotations: pin.rotations } } : {}),
  };
}

/** Whether `name` is one the core takes on a card (`is_card_name`): 1 to 64 code points, nothing unshown, no space at either end, in NFC. */
export function isAlertName(name: string): boolean {
  return name === name.normalize("NFC") && cardNameProblem(name) === undefined;
}

/**
 * The people the item holds, from the contacts as this device holds them: never someone `blocked` (base64url ids), nor someone with no name the core
 * takes, no card held, two cards under one number, or a pin whose identity isn't the one of the card held (so an alert of theirs shows "New message").
 * One person once. Past `MAX_ALERT_PEOPLE`, those the person wrote with last (`lastAt`, by account) are kept, then the rest in the order given.
 */
export function alertPeopleOf(
  candidates: readonly AlertCandidate[],
  blocked: ReadonlySet<string>,
  lastAt: ReadonlyMap<string, number> = new Map(),
): readonly AlertPerson[] {
  const seen = new Set<string>();
  const people: { readonly person: AlertPerson; readonly at: number; readonly order: number }[] = [];
  for (const [order, { account, name, held, conflict, pin }] of candidates.entries()) {
    const bytes = decodeBase64url(account);
    // one person once, by their account's bytes: two spellings of the same 32 bytes are one person, whom the core would refuse twice
    const key = bytes === undefined ? account : encodeBase64url(bytes);
    const identity = pin?.identity;
    if (
      bytes?.length !== 32 ||
      seen.has(key) ||
      blocked.has(account) ||
      blocked.has(key) ||
      name === undefined ||
      !isAlertName(name) ||
      held === undefined ||
      held.n < 1 ||
      conflict ||
      identity?.length !== 32 ||
      (pin?.rotations ?? 0) !== held.rotations
    ) {
      continue;
    }
    seen.add(key);
    people.push({ person: { account: bytes, identity, rotations: held.rotations, n: held.n, name }, at: lastAt.get(key) ?? lastAt.get(account) ?? -1, order });
  }
  return people
    .sort((one, two) => two.at - one.at || one.order - two.order)
    .slice(0, MAX_ALERT_PEOPLE)
    .map(({ person }) => person);
}

/** What makes the item, once its inputs are read: the same `marks` while nothing in it would change, and the sealing itself. */
export interface AlertItem {
  /** Stands for everything the item would hold, and for nothing secret: the own card and each person, as text. */
  readonly marks: string;
  /** The item sealed to `alertPk`; undefined when the core refuses it. */
  seal(alertPk: Uint8Array): Uint8Array | undefined;
}

/** The marks of an item of `people` under the own card `card`. */
export function alertMarks(card: Uint8Array, people: readonly AlertPerson[]): string {
  return JSON.stringify([
    encodeBase64url(card),
    people.map(({ account, identity, rotations, n, name }) => [encodeBase64url(account), encodeBase64url(identity), rotations, n, name]),
  ]);
}

type Sealed = { readonly ok: true; readonly sealed: Uint8Array } | { readonly ok: false; readonly code: string };

/**
 * Seals `people` with `seal`, leaving out whoever the core refuses with `invalid_object` (a name it doesn't take, which the check above should already have
 * kept out): halves are tried until each one refused is found, so one bad name never costs everyone their names. Undefined for any other refusal, and as
 * soon as an item of nobody is refused as well.
 */
export function sealLeavingOut(people: readonly AlertPerson[], seal: (people: readonly AlertPerson[]) => Sealed): Uint8Array | undefined {
  const first = seal(people);
  if (first.ok) {
    return first.sealed;
  }
  if (first.code !== "invalid_object" || people.length === 0) {
    return undefined;
  }
  const good: AlertPerson[] = [];
  // whether an item of nobody seals: asked once, the first time one person alone is refused
  let isEmptyGood: boolean | undefined;
  const sort = (group: readonly AlertPerson[]): boolean => {
    const tried = seal(group);
    if (tried.ok) {
      good.push(...group);
      return true;
    }
    if (tried.code !== "invalid_object") {
      return false;
    }
    return split(group);
  };
  // a group the core refused, in halves; one person refused while nobody at all is refused too is no person's fault: the core refuses the item itself
  const split = (group: readonly AlertPerson[]): boolean => {
    if (group.length === 1) {
      isEmptyGood ??= seal([]).ok;
      return isEmptyGood;
    }
    const half = Math.ceil(group.length / 2);
    return sort(group.slice(0, half)) && sort(group.slice(half));
  };
  if (!split(people)) {
    return undefined;
  }
  const again = seal(good);
  return again.ok ? again.sealed : undefined;
}

/** Where the item is kept for the code that draws alerts: the key module's (modules/sylo-keys), in a build that opens alerts. */
export interface AlertKeysHost {
  /** That code's P-256 public key (65 bytes), made the first time; undefined where this build has none. */
  key(): Promise<Uint8Array | undefined>;
  /** Keeps `sealed` as the item, in place of the one there. */
  keep(sealed: Uint8Array): Promise<void>;
  /** Removes the item and the key: every alert then shows the fixed words. */
  wipe(): void;
}

/** What the item is made from (core/chats/chats.ts `alertItem`). */
export interface AlertSource {
  /** The item's inputs now; `none` once this phone has no part in the chats (removed, or a core too old), which wipes it; undefined while it can't be told. */
  item(): Promise<AlertItem | "none" | undefined>;
  /** Hears each change that may change what the item holds: the contacts, a block, a card; gives the stop. */
  onChange?(listener: () => void): () => void;
}

export interface AlertKeeper {
  /** Looks again (the app came forward). */
  refresh(): void;
  /** Stops looking; the item stays for the code that draws alerts until the person signs out or the phone is removed. */
  stop(): void;
  /** Stops and removes the item and the key: now, and once more when a write already under way ends, so nothing it was writing outlives the sign-out. */
  wipe(): void;
}

/** When to look again: the app's timers, or a test's. */
export interface AlertClock {
  now(): number;
  later(ms: number, run: () => void): () => void;
}

const SYSTEM: AlertClock = {
  now: () => Date.now(),
  later: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Keeps the item in `host` from `source`: written at once, again whenever its marks moved, looked at on each change (`ALERT_SETTLE_MS` after the last of a
 * burst, `ALERT_GAP_MS` apart at most) and every `ALERT_LOOK_MS`, and wiped once `source` says `none`. `report` hears a content-free code for each kind of
 * failure, once per keeper.
 */
export function keepAlertKeys(host: AlertKeysHost, source: AlertSource, report?: (failure: string) => void, clock: AlertClock = SYSTEM): AlertKeeper {
  let stopped = false;
  let written: string | undefined;
  let lastLook = Number.NEGATIVE_INFINITY;
  let writing: Promise<void> = Promise.resolve();
  let waiting = false;
  let cancelLook: (() => void) | undefined;
  let cancelSettle: (() => void) | undefined;
  const told = new Set<string>();
  const tell = (failure: string) => {
    if (!told.has(failure)) {
      told.add(failure);
      report?.(failure);
    }
  };
  const schedule = () => {
    cancelLook?.();
    cancelLook = stopped ? undefined : clock.later(ALERT_LOOK_MS, look);
  };
  const once = async (): Promise<void> => {
    const item = await source.item().catch(() => undefined);
    if (stopped || item === undefined) {
      return;
    }
    if (item === "none") {
      written = undefined;
      host.wipe();
      return;
    }
    const key = await host.key();
    if (key === undefined || stopped) {
      return;
    }
    // a key made anew (the old one went with a wipe) needs the item sealed to it, whatever else stayed
    const marks = `${encodeBase64url(key)} ${item.marks}`;
    if (marks === written) {
      return;
    }
    const sealed = item.seal(key);
    if (sealed === undefined) {
      tell("seal");
      return;
    }
    await host.keep(sealed);
    written = marks;
  };
  function look(): void {
    if (stopped || waiting) {
      return;
    }
    waiting = true;
    lastLook = clock.now();
    writing = writing.then(async () => {
      waiting = false;
      if (stopped) {
        return;
      }
      try {
        await once();
      } catch (error) {
        tell(`threw:${error instanceof Error ? error.name : "NonError"}`);
      }
      schedule();
    });
  }
  // a change waits out its burst, then looks, but never sooner than ALERT_GAP_MS after the last look
  const changed = () => {
    if (stopped) {
      return;
    }
    cancelSettle?.();
    const wait = Math.max(ALERT_SETTLE_MS, lastLook + ALERT_GAP_MS - clock.now());
    cancelSettle = clock.later(wait, () => {
      cancelSettle = undefined;
      look();
    });
  };
  const unsubscribe = source.onChange?.(changed);
  const halt = () => {
    stopped = true;
    unsubscribe?.();
    cancelLook?.();
    cancelSettle?.();
    cancelLook = undefined;
    cancelSettle = undefined;
  };
  look();
  return {
    refresh: look,
    stop: halt,
    wipe: () => {
      halt();
      host.wipe();
      void writing.then(() => {
        try {
          host.wipe();
        } catch {
          // the first wipe above is the one that counts; the key module failing twice is told by its own logs
        }
      });
    },
  };
}
