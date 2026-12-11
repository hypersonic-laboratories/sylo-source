// What a browser keeps of its web login besides its session key: the grant a full device signed naming that key, and the companion session the
// pairing gave it. Both are public or bearer-only, never key material: the grant opens nothing without a proof only the session key signs, and
// the session only routes a connection (backend API spec, rule 134). Kept in the device's store, which on the web is the page's local storage.
import { DEV_NAME } from "@sylo/protocol/api/dev-name";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";

/** One web login: what the transfer gave (crypto objects spec, rule 112) and the session the claim gave (backend API spec, rule 133). */
export interface CompanionLogin {
  /** The account's id, base64url of 32 bytes. */
  readonly account: string;
  /** The grant: the web intent's bytes, base64url, sent on every connection (client protocol, rule 251). */
  readonly grant: string;
  /** The grant's id, base64url of 32 bytes: what a companion proof names. */
  readonly id: string;
  /** When the grant ends, by the approving device's clock, in milliseconds. */
  readonly exp: number;
  /** The companion session's secret, base64url of 32 bytes: it renews the session's tokens and signs it out. */
  readonly session: string;
  /** The user the session is for. */
  readonly user: string;
  /**
   * The browser's pin of the account (crypto objects spec, rules 66 and 285), when its transfer carried the head: that head's `seq` and id,
   * and the home its chain named, a device id in base64url or null for the cloud. It moves only forward, as the browser checks newer heads.
   * Public metadata: none of it opens anything.
   */
  readonly pin?: CompanionPin;
}

/** A browser's pin: the newest head it verified, and where that head says the person's Sylo lives. */
export interface CompanionPin {
  readonly seq: number;
  readonly head: string;
  readonly home: string | null;
}

/** Where the login lies in the device's store (the web paint stage, src/boot/paint, reads the same key from local storage before the app is loaded). */
export const LOGIN_KEY = "sylo.companion";
/** A web intent is at most 4096 bytes (crypto objects spec, rule 49). */
const MAX_GRANT = 4096;

export async function loadLogin(store: DeviceStore): Promise<CompanionLogin | undefined> {
  const text = await store.get(LOGIN_KEY);
  return text === undefined ? undefined : loginOf(parse(text));
}

/** The login a kept text holds, or undefined when it is none: `loadLogin`'s reading, for a caller that already has the text. */
export function loginOfText(text: string | null | undefined): CompanionLogin | undefined {
  return text === undefined || text === null ? undefined : loginOf(parse(text));
}

export async function saveLogin(store: DeviceStore, login: CompanionLogin): Promise<void> {
  const { account, grant, id, exp, session, user, pin } = login;
  await store.set(LOGIN_KEY, JSON.stringify({ account, grant, id, exp, session, user, ...(pin === undefined ? {} : { pin }) }));
}

export async function forgetLogin(store: DeviceStore): Promise<void> {
  await store.delete(LOGIN_KEY);
}

/** A login read from anywhere, or undefined when any member isn't what a login holds. */
export function loginOf(value: unknown): CompanionLogin | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const member = (name: string): unknown => Reflect.get(value, name);
  const account = member("account");
  const grant = member("grant");
  const id = member("id");
  const exp = member("exp");
  const session = member("session");
  const user = member("user");
  const grantLength = typeof grant === "string" ? decodeBase64url(grant)?.length : undefined;
  const isLogin =
    isBytes(account, 32) &&
    grantLength !== undefined &&
    grantLength > 0 &&
    grantLength <= MAX_GRANT &&
    isBytes(id, 32) &&
    Number.isSafeInteger(exp) &&
    isBytes(session, 32) &&
    typeof user === "string" &&
    DEV_NAME.test(user);
  if (!isLogin) {
    return undefined;
  }
  const pin = pinOf(member("pin"));
  return { account, grant: grant as string, id, exp: exp as number, session, user, ...(pin === undefined ? {} : { pin }) };
}

/** A pin read from anywhere, or undefined when it isn't one. */
function pinOf(value: unknown): CompanionPin | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const seq = Reflect.get(value, "seq");
  const head = Reflect.get(value, "head");
  const home = Reflect.get(value, "home");
  const isPin = typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 && isBytes(head, 32) && (home === null || isBytes(home, 16));
  return isPin ? { seq, head, home } : undefined;
}

function isBytes(value: unknown, length: number): value is string {
  return typeof value === "string" && decodeBase64url(value)?.length === length;
}

// What a store held may be anything; a value that isn't JSON is no login.
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
