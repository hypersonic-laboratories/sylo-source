// A dev user's own dev device answering an approval card as the person's phone does (client protocol, rule 96; crypto objects spec, rules
// 77 and 78): it reads the card's action object, shows what it says, and signs an approval naming that object with its presence key, all
// in the crypto core. Its keys are software keys in a file, marked `dev` in the account's chain, so a production verifier refuses every head
// that lists it and every approval it signs (crypto objects spec, rule 63). Whatever asks it to sign (a person at the terminal, or the
// bench's step) decides; nothing your Sylo or the model sends can. It approves only a send, an event, a delete, a share or a coding session's
// question: never a purchase, a call or an app's tool, which can spend. The bench drives it on a maintainer's own account, whose Sylo can reach real
// cards, so a payment is approved only on a device of the account's owner, by them. It also signs a routine card as a phone does after the person's yes (client
// protocol, rule 113; key release spec, rules 38 and 44): a routine intent with the presence key, its deposit put at the backend, then the intent.
// It remembers the routines it signed in this run, and `cancelSigned` stops exactly those with the cancel statement the app sends (crypto objects
// spec, rules 97 and 98; backend API spec, rules 90 to 92), so a bench run leaves none behind.
import type { TapeMap, TapeValue } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import { drawId } from "@sylo/protocol/ids";
import type { SigningDevice } from "./device.ts";

/** The kinds of action this device signs: none of them pays, places a call or runs an app's tool. */
const SIGNED_KINDS: ReadonlySet<string> = new Set(["send", "event", "delete", "share", "code"]);

/** The longest an approval lasts (rule 77): a day, and never past the card's own `expires`. */
const APPROVAL_MS = 86_400_000;

/**
 * How signing went: the approval in base64url, or why there is none: the card's action doesn't decode or is another account's
 * (`unreadable`), it is of a kind that can spend (`spends`: anything but `SIGNED_KINDS`), its time has passed (`expired`), or the core refused
 * to sign (`not_signed`).
 */
export type ApprovalSigned =
  | { readonly ok: true; readonly approval: string }
  | { readonly ok: false; readonly reason: "unreadable" | "expired" | "not_signed" | "spends" };

/** A routine intent's budget, as the app's: 400 days, a release for each run and one over, 200 reads a release (key release spec, rule 16). */
const ROUTINE_MS = 400 * 86_400_000;
const DAY_MS = 86_400_000;
const MAX_RELEASES = 100_000;
const MAX_READS = 1_000_000;
const READS_PER_RELEASE = 200;

/** Where a routine's deposit goes and what it is sealed to: the backend, with the person's token, and the key-release Worker's recipient key. */
export interface DepositTarget {
  readonly api: string;
  readonly backendToken: () => Promise<string>;
  /** The newest recipient of the key set this client's environment carries (key release spec, rule 5); none puts no deposit, as an app with no set. */
  readonly recipient: Uint8Array | undefined;
  readonly fetch?: typeof fetch;
}

/**
 * A routine card signed: the intent in base64url, ready for `signRoutine`, and whether the backend took its deposit. Or why there is none:
 * the card is one this device never signs (`refused`: a look card, which a phone signs by itself, or one that names `connectors`, which reaches the
 * person's connected accounts), its allowances don't decode (`unreadable`), or the core refused (`not_signed`, with its code).
 */
export type RoutineSigned =
  | { readonly ok: true; readonly intent: string; readonly routine: string; readonly deposited: boolean }
  | { readonly ok: false; readonly reason: "refused" | "unreadable" | "not_signed"; readonly code?: string };

/** How cancelling one routine this run signed went: whether your Sylo's edge recorded it, and the edge's refusal when it gave one. */
export interface RoutineCancelled {
  readonly routine: string;
  readonly recorded: boolean;
  readonly detail?: string;
}

/** What answers approval cards for this terminal: a dev device of the dev user's own account, and nothing else. */
export interface Approver {
  /** The card's action object, when it decodes and is this device's account's; a card it can't read, it signs nothing for. */
  read(action: string): TapeMap | undefined;
  /** An approval of the card's action object, for one use, from now until the card's `expires` or a day, whichever comes first. */
  sign(card: { readonly action: string; readonly expires: number }): ApprovalSigned;
  /** A routine intent for an open routine card, signed in the crypto core with the presence key, its deposit put and logged, as the app does after a yes. */
  signRoutine(card: RoutineCardFrame): Promise<RoutineSigned>;
  /** Cancels each routine this approver signed, and only those, at the edge's cancel route at `edge` (an http or https origin): one answer for each. */
  cancelSigned(edge: string): Promise<readonly RoutineCancelled[]>;
}

export class DevApprover implements Approver {
  readonly #signing: SigningDevice;
  readonly #now: () => number;
  readonly #deposit: DepositTarget | undefined;
  /** The routine ids this approver signed, in order: the only ones `cancelSigned` names. */
  readonly #signedRoutines = new Set<string>();

  constructor(signing: SigningDevice, now: () => number = Date.now, deposit?: DepositTarget) {
    this.#signing = signing;
    this.#now = now;
    this.#deposit = deposit;
  }

  read(action: string): TapeMap | undefined {
    return this.#own(action)?.object;
  }

  sign(card: { readonly action: string; readonly expires: number }): ApprovalSigned {
    const own = this.#own(card.action);
    if (own === undefined) {
      return { ok: false, reason: "unreadable" };
    }
    if (typeof own.object.kind !== "string" || !SIGNED_KINDS.has(own.object.kind)) {
      return { ok: false, reason: "spends" };
    }
    const now = this.#now();
    const exp = Math.min(card.expires, now + APPROVAL_MS);
    if (exp <= now) {
      return { ok: false, reason: "expired" };
    }
    const { device, chain, account } = this.#signing;
    const members: TapeMap = { account, bundle: chain.last().head, action: own.id, count: 1, nbf: now, exp };
    // A presence key's role: the dev device's is `passcode`, the role a phone's passcode key has (rule 31).
    const signed = device.sign("approval", members, "passcode");
    return signed.ok ? { ok: true, approval: encodeBase64url(signed.signed) } : { ok: false, reason: "not_signed" };
  }

  async signRoutine(card: RoutineCardFrame): Promise<RoutineSigned> {
    if (card.look === true || card.scopes.includes("connectors")) {
      return { ok: false, reason: "refused" };
    }
    const { device, chain, account, crypto } = this.#signing;
    const now = this.#now();
    const scopes: { scope: string; epoch: number }[] = [];
    for (const scope of card.scopes) {
      const current = chain.currentEpoch(scope, now);
      if (!current.ok) {
        return { ok: false, reason: "not_signed", code: current.code };
      }
      scopes.push({ scope, epoch: current.epoch });
    }
    // The allowances the card shows, named by their object's id (crypto objects spec, rule 217): ones that don't decode sign nothing.
    const allowed = card.allow === undefined ? undefined : crypto.decodeObject("allowances", decodeBase64url(card.allow) ?? new Uint8Array());
    if (allowed !== undefined && !allowed.ok) {
      return { ok: false, reason: "unreadable" };
    }
    const exp = now + ROUTINE_MS;
    const releases = Math.min(MAX_RELEASES, card.schedule.at.length * Math.ceil((exp - now) / DAY_MS) + 1);
    const routine = card.routine ?? drawId((length) => globalThis.crypto.getRandomValues(new Uint8Array(length)));
    const members: TapeMap = {
      kind: "routine",
      account,
      bundle: chain.last().head,
      scopes: scopes.sort(byScope),
      nbf: now,
      exp,
      reads: Math.min(MAX_READS, READS_PER_RELEASE * releases),
      releases,
      routine,
      schedule: {
        tz: card.schedule.tz,
        at: [...card.schedule.at],
        ...(card.schedule.days === undefined ? {} : { days: [...card.schedule.days] }),
        ...(card.schedule.dates === undefined ? {} : { dates: [...card.schedule.dates] }),
      },
      ...(allowed === undefined ? {} : { ext: { allow: allowed.id } }),
    };
    // The presence key's role, as for an approval: `passcode`.
    const signed = device.sign("intent", members, "passcode");
    if (!signed.ok) {
      return { ok: false, reason: "not_signed", code: signed.code };
    }
    this.#signedRoutines.add(routine);
    const deposited = await this.#put(signed.signed);
    this.#signing.logIntent(signed.signed);
    return { ok: true, intent: encodeBase64url(signed.signed), routine, deposited };
  }

  async cancelSigned(edge: string): Promise<readonly RoutineCancelled[]> {
    const cancelled: RoutineCancelled[] = [];
    for (const routine of this.#signedRoutines) {
      cancelled.push(await this.#cancel(edge, routine));
    }
    return cancelled;
  }

  /** One cancel statement for the routine, signed with the background key as the app's is, posted to the edge's cancel route, which takes no credential. */
  async #cancel(edge: string, routine: string): Promise<RoutineCancelled> {
    const { device, chain, account } = this.#signing;
    const members: TapeMap = { account, bundle: chain.last().head, routine, at: this.#now() };
    const signed = device.sign("cancel", members, "background");
    if (!signed.ok) {
      return { routine, recorded: false, detail: signed.code };
    }
    try {
      const response = await (this.#deposit?.fetch ?? fetch)(new URL(`/v1/cancel/${encodeBase64url(account)}`, edge), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cancel: encodeBase64url(signed.signed) }),
        signal: AbortSignal.timeout(15_000),
      });
      const answer: unknown = await response.json().catch(() => undefined);
      const sylo = typeof answer === "object" && answer !== null ? Reflect.get(answer, "sylo") : undefined;
      const result = typeof sylo === "object" && sylo !== null ? Reflect.get(sylo, "cancel") : undefined;
      const refusal = typeof answer === "object" && answer !== null ? Reflect.get(answer, "detail") : undefined;
      if (result === "recorded") {
        return { routine, recorded: true };
      }
      return {
        routine,
        recorded: false,
        detail: [result, refusal].find((one) => typeof one === "string") ?? `edge answered ${response.status}`,
      };
    } catch {
      return { routine, recorded: false, detail: "edge not reached" };
    }
  }

  /** Seals the intent's keys to the key-release Worker and posts them with a request proof: whether the backend took it. */
  async #put(intent: Uint8Array): Promise<boolean> {
    const target = this.#deposit;
    if (target === undefined || target.recipient === undefined) {
      return false;
    }
    const made = this.#signing.device.deposit({ keyreleasePk: target.recipient, intent });
    if (!made.ok) {
      return false;
    }
    const path = "/v1/deposits";
    const body = JSON.stringify({ intent: encodeBase64url(intent), deposit: encodeBase64url(made.deposit) });
    const proof = this.#signing.requestProof(path, new TextEncoder().encode(body));
    if (proof === undefined) {
      return false;
    }
    try {
      const response = await (target.fetch ?? fetch)(new URL(path, target.api), {
        method: "POST",
        headers: { authorization: `Bearer ${await target.backendToken()}`, "content-type": "application/json", "sylo-proof": encodeBase64url(proof) },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      await response.body?.cancel();
      return response.status === 200;
    } catch {
      return false;
    }
  }

  #own(action: string): { readonly object: TapeMap; readonly id: Uint8Array } | undefined {
    const bytes = decodeBase64url(action);
    const decoded = bytes === undefined ? undefined : this.#signing.crypto.decodeObject("action", bytes);
    if (decoded === undefined || !decoded.ok) {
      return undefined;
    }
    const { account } = decoded.object;
    return account instanceof Uint8Array && sameBytes(account, this.#signing.account) ? { object: decoded.object, id: decoded.id } : undefined;
  }
}

/** Scope names in byte order, then epoch, as a routine intent lists them (crypto objects spec, rule 44). */
function byScope(a: TapeMap, b: TapeMap): number {
  const left = String(a.scope);
  const right = String(b.scope);
  if (left === right) {
    return Number(a.epoch) - Number(b.epoch);
  }
  return left < right ? -1 : 1;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, at) => byte === right[at]);
}

/** The connection a test action names: no account's, and nothing goes out. */
const TEST_CONNECTION = "test";

/** What each kind of action asks to do, in a few words (crypto objects spec, rule 75). */
const ASKS: Readonly<Record<string, string>> = {
  send: "send a message",
  event: "add or change an event",
  purchase: "make a purchase",
  delete: "delete",
  share: "share",
  call: "make a call",
  app: "use an app",
  code: "let a coding session go on",
};

/**
 * What a card's action object says, as lines for the terminal, written here from the object and never from your Sylo's words (rule 96):
 * the kind and where it goes through, then each member a person reads before they approve, a message's whole text included.
 */
export function actionLines(cardId: string, object: TapeMap): string[] {
  const kind = text(object.kind) ?? "action";
  const through = text(object.connection) === TEST_CONNECTION ? "a test: nothing is sent" : `through ${text(object.connection) ?? "an account"}`;
  const rows = rowsOf(kind, object).flatMap(([label, value]) => (value === undefined || value === "" ? [] : [`    ${label}: ${value}`]));
  const body = kind === "send" ? (text(object.text) ?? "").split("\n").map((line) => `    ${line}`) : [];
  return [`· card ${cardId} asks to ${ASKS[kind] ?? kind}, ${through}`, ...rows, ...body];
}

/** The members a person reads before they approve, by the kinds the crypto objects spec gives them (rule 76), as labels and values. */
function rowsOf(kind: string, object: TapeMap): [string, string | undefined][] {
  switch (kind) {
    case "send": {
      const attachments = Array.isArray(object.attachments) ? object.attachments : [];
      return [
        ["to", texts(object.to).join(", ")],
        ["cc", texts(object.cc).join(", ")],
        ["bcc", texts(object.bcc).join(", ")],
        ["subject", text(object.subject)],
        ...attachments.map((attachment): [string, string | undefined] => ["attached", isMap(attachment) ? text(attachment.name) : undefined]),
      ];
    }
    case "event":
      return [
        ["what", text(object.title)],
        ["starts", time(object.start)],
        ["ends", time(object.end)],
        ["where", text(object.place)],
        ["guests", texts(object.attendees).join(", ")],
      ];
    case "purchase":
      return [
        ["from", text(object.merchant)],
        ["amount", typeof object.amount === "number" ? `${object.amount} (minor units of ${text(object.currency) ?? "?"})` : undefined],
        ["buying", text(object.items)],
      ];
    case "delete":
    case "share":
      return [
        ["what", text(object.what)],
        ["items", texts(object.items).join(", ")],
        ["with", texts(object.with).join(", ")],
      ];
    default:
      return [];
  }
}

function text(value: TapeValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function texts(value: TapeValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function isMap(value: TapeValue | undefined): value is TapeMap {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function time(value: TapeValue | undefined): string | undefined {
  return typeof value === "number" ? new Date(value).toISOString() : undefined;
}
