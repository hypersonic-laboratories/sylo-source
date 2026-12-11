// For tests only: the crypto core's vault calls stood in for until the core has them, and the backend's `vault` routes. A seal here is opaque
// random bytes that a table shared by the account's devices maps back to what was sealed, checked against the address it is opened at, as
// the core checks one; a fill seal is opened only by the filler whose key it names, for its fill, frames and time, as rule 128 says. So the
// backend and your Sylo see bytes that hold nothing of an item, and the tests check what the app asks of the core and what it does with it.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { type ChatEvent, ChatSession, type Step } from "@sylo/protocol/client/session";
import type { RunEvent, SigninEvent } from "../chat/store.ts";
import type { FetchFn } from "../device/enroll.ts";
import { randomBytes } from "../platform/random.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { present } from "./items.ts";
import type {
  Answer,
  BiometricCheck,
  FillContents,
  FillTarget,
  HeldLogin,
  ImportCounts,
  ImportedRecord,
  KeyUriLabels,
  OriginMatch,
  PresenceClass,
  SeedLabels,
  VaultItem,
  VaultItemContents,
  VaultKeys,
  VaultRecord,
} from "./keys.ts";
import type { SigninChat } from "./signin-core.ts";

/** A login item as the stand-in keeps one: the core's item, with the allowance a device may add (rule 182). */
type FakeItem = VaultItem & { readonly allow?: "site" | null };

/** A seed as the stand-in core keeps it: its labels and, standing in for the secret only the core holds, the key text it was sealed from. */
interface FakeSeed {
  readonly record: VaultRecord;
  readonly labels: SeedLabels;
  readonly secret: string;
}

/**
 * What an account's devices share: its id, the vault's security version on its chain, and the vault's keys (the tables seals map back by),
 * and the export files a phone's picker could hand the core by their paths.
 */
export interface FakeAccount {
  readonly account: Uint8Array;
  security: number;
  /** The `logins` epoch the chain lists, 0 for none until a head adds one. */
  loginsEpoch: number;
  readonly sealed: Map<string, { readonly record: VaultRecord; readonly item: FakeItem }>;
  readonly seeds: Map<string, FakeSeed>;
  readonly files: Map<string, string>;
  /** The pod copies your Sylo made, by their sealed bytes (hex): what the stand-in core opens when a device adopts one. */
  readonly made: Map<
    string,
    { readonly item: string; readonly version: number; readonly origins: readonly string[]; readonly username: string | null; readonly password: string }
  >;
}

export function fakeAccount(security = 0): FakeAccount {
  return { account: new Uint8Array(32).fill(0x52), security, loginsEpoch: 0, sealed: new Map(), seeds: new Map(), files: new Map(), made: new Map() };
}

/** A registrable domain as the stand-in reads one: the last two labels, three under `co.uk`; none for a host that is one of those. */
function fakeDomain(host: string): string | undefined {
  const labels = host.split(".");
  const suffix = labels.slice(-2).join(".") === "co.uk" ? 2 : 1;
  return labels.length > suffix ? labels.slice(-suffix - 1).join(".") : undefined;
}

function hostPart(origin: string): string {
  return origin.slice("https://".length).split(":")[0] ?? "";
}

/** The shared hosts the stand-in knows of (the core carries the whole list, crypto objects rule 181, change `login-site-shared-hosts`). */
const FAKE_SHARED = ["zendesk.com", "atlassian.net"];

/** A login site as the stand-in reads one: under a shared host the host with one leading `www.` dropped, else `fakeDomain`. */
function fakeSite(host: string): string | undefined {
  if (fakeDomain(host) === undefined) {
    return undefined;
  }
  if (FAKE_SHARED.some((shared) => host === shared || host.endsWith(`.${shared}`))) {
    return host.startsWith("www.") ? host.slice("www.".length) : host;
  }
  return fakeDomain(host);
}

/** Rule 181 as the stand-in reads it, by `fakeSite`. */
export function fakeMatch(origins: readonly string[], _allow: "site" | null, origin: string): OriginMatch {
  if (origins.includes(origin)) {
    return "exact";
  }
  const site = fakeSite(hostPart(origin));
  const same = (other: string) => site !== undefined && fakeSite(hostPart(other)) === site;
  const port = (other: string) => other.slice("https://".length).split(":")[1];
  // Crypto objects 1.68 (rule 181): another page of the domain on the same port is the site's, whatever `allow` says.
  if (origins.some((other) => same(other) && port(other) === port(origin))) {
    return "site";
  }
  return origins.some(same) ? "sibling" : "none";
}

/** A key URI or key as the stand-in reads one (rule 175): `otpauth://totp/` with a secret, or base32 alone; `hotp` is a counter's. */
function fakeKeyUri(text: string): Answer<KeyUriLabels> {
  const trimmed = text.trim();
  if (/^otpauth:\/\/hotp\//i.test(trimmed)) {
    return { ok: false, code: "unsupported_otp" };
  }
  if (/^otpauth:\/\/totp\//i.test(trimmed)) {
    const uri = new URL(trimmed);
    const label = decodeURIComponent(uri.pathname.slice(1));
    const params = uri.searchParams;
    const secret = params.get("secret") ?? "";
    if (!/^[A-Z2-7]{16,}$/i.test(secret)) {
      return { ok: false, code: "invalid_otp" };
    }
    const [issuer, account] = label.includes(":") ? label.split(":") : [undefined, label];
    return { ok: true, algorithm: "sha1", digits: 6, period: 30, issuer: params.get("issuer") ?? issuer ?? null, username: account?.trim() || null };
  }
  return /^[A-Z2-7 -]{16,}$/i.test(trimmed)
    ? { ok: true, algorithm: "sha1", digits: 6, period: 30, issuer: null, username: null }
    : { ok: false, code: "invalid_otp" };
}

/** Rule 122: a login holds a username, a password or both, and a provider belongs to the social method alone. */
function loginHolds(contents: { readonly username?: string; readonly password?: string; readonly method?: string; readonly provider?: string }): boolean {
  if (contents.username === undefined && contents.password === undefined) {
    return false;
  }
  return contents.provider === undefined || contents.method === "social";
}

/** The item the stand-in core keeps for a seal: every member the contents leave out is null, as an opened item reads. */
function fakeItem(id: string, version: number, at: number, contents: VaultItemContents): VaultItem {
  if (contents.kind !== "login") {
    return { kind: "never-fill", item: id, version, at, host: contents.host, ext: contents.ext ?? null };
  }
  return {
    kind: "login",
    item: id,
    version,
    at,
    origins: contents.origins,
    password: contents.password ?? null,
    method: contents.method ?? null,
    provider: contents.provider ?? null,
    username: contents.username ?? null,
    title: contents.title ?? null,
    note: contents.note ?? null,
    allow: contents.allow ?? null,
    ext: contents.ext ?? null,
  };
}

type FakeLogin = { origin: string; username: string | null; password: string | null };

/** What the stand-in core compares a row with: a login's account and the password it holds, null for none. */
type Taken = { readonly origin: string; readonly username: string | null; readonly password: string | null };

/** What one row of an export comes to: a login to keep, or the count it goes under. */
function fakeRow(
  row: string,
  stored: readonly Taken[],
  made: readonly Taken[],
  neverFill: readonly string[],
): (FakeLogin & { readonly second?: true }) | "notWebsite" | "unreadable" | "neverFill" | "duplicate" | "repeated" {
  const [url = "", username = "", password = ""] = row.split(",");
  const host = /^https?:\/\//i.test(url) ? new URL(url).hostname.toLowerCase() : undefined;
  if (host === undefined || !host.includes(".")) {
    return "notWebsite";
  }
  if (password === "" && username === "") {
    return "unreadable";
  }
  if (neverFill.some((listed) => host === listed || host.endsWith(`.${listed}`))) {
    return "neverFill";
  }
  const origin = `https://${host}`;
  const name = username === "" ? null : username;
  const holds = (logins: readonly Taken[]) => logins.filter((login) => login.origin === origin && login.username === name);
  const [kept, repeats] = [holds(stored), holds(made)];
  const same = [...kept, ...repeats];
  // A row is a login's duplicate when it holds nothing the login lacks: no password, the login's, or a login with none to give (rule 192, step 6).
  // The Vault's own is a `duplicate`; one this file made is the file's `repeated`.
  const fits = (logins: readonly Taken[]) =>
    logins.length > 0 && (password === "" || logins.some((login) => login.password === null || login.password === password));
  if (fits(kept)) {
    return "duplicate";
  }
  if (fits(repeats)) {
    return "repeated";
  }
  // Another password for an account is a login of its own, said so.
  return { origin, username: name, password: password === "" ? null : password, ...(same.length > 0 ? { second: true as const } : {}) };
}

/** An export of `url,username,password` rows as the stand-in core reads one (rules 190 to 193), each login one of `https`. */
function fakeImport(
  text: string,
  held: readonly HeldLogin[],
  neverFill: readonly string[],
  passwordOf: (login: HeldLogin) => string | null | undefined,
): Answer<{ readonly logins: FakeLogin[]; readonly gives: { readonly held: HeldLogin; readonly password: string }[]; readonly counts: ImportCounts }> {
  const [header, ...rows] = text.split("\n").filter((line) => line.trim() !== "");
  if (header?.trim() !== "url,username,password") {
    return { ok: false, code: "invalid_object" };
  }
  const counts = {
    logins: 0,
    codes: 0,
    other: 0,
    notWebsite: 0,
    unreadable: 0,
    neverFill: 0,
    duplicate: 0,
    codesUnreadable: 0,
    restored: 0,
    noPassword: 0,
    codesSkipped: 0,
    secondPassword: 0,
    secondNote: 0,
    fields: 0,
    heldUnreadable: 0,
    merged: 0,
    repeated: 0,
    rows: 0,
  };
  // The vault's logins whose password the stand-in can read from their record, and the logins this file has given.
  const stored: Taken[] = held.flatMap((login) => {
    const password = passwordOf(login);
    return password === undefined ? [] : [{ origin: login.origin, username: login.username, password }];
  });
  const logins: FakeLogin[] = [];
  const gives: { held: HeldLogin; password: string }[] = [];
  const given = new Set<string>();
  for (const row of rows) {
    counts.rows += 1;
    const read = fakeRow(row, stored, logins, neverFill);
    if (read === "duplicate") {
      // A row with a password for a held login that has none gives it the password, once (rule 192, step 6).
      const [url = "", username = "", password = ""] = row.split(",");
      const origin = `https://${new URL(url).hostname.toLowerCase()}`;
      const target = held.find((each) => !each.hasPassword && each.origin === origin && each.username === (username === "" ? null : username));
      const id = target?.record?.id;
      if (target !== undefined && id !== undefined && password !== "" && !given.has(id)) {
        given.add(id);
        gives.push({ held: target, password });
        counts.restored += 1;
      } else {
        counts.duplicate += 1;
      }
    } else if (typeof read === "string") {
      counts[read] += 1;
    } else {
      logins.push(read);
      counts.logins += 1;
      counts.secondPassword += read.second === true ? 1 : 0;
      counts.noPassword += read.password === null ? 1 : 0;
    }
  }
  return { ok: true, logins, gives, counts };
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A filler of the browser box: the one-time keys it makes for a task, and the seals it opens with them. */
export interface FakeFiller {
  key(run: string): Uint8Array;
  /** The key of `run` as a paired Chrome signs it under the grant `grant` names (base64url text): the signed bytes, and the plain key inside. */
  signed(run: string, grant: string): { readonly signed: Uint8Array; readonly plain: Uint8Array };
  open(
    sealed: Uint8Array,
    reading: {
      readonly key: Uint8Array;
      readonly fill: Uint8Array;
      readonly field: "password" | "code";
      readonly origin: string;
      readonly top: string;
      readonly now: number;
    },
  ): Answer<{ readonly contents: FillContents }>;
}

interface Sealed {
  readonly kid: string;
  readonly run: string;
  readonly fill: string;
  readonly contents: FillContents;
}

/** Every fill seal sealed by the account's devices, by its bytes: what the stand-in core sealed, for the filler to open. */
const fills = new Map<string, Sealed>();

/** The fill key's `run` and key id, as the stand-in writes one. */
function readKey(key: Uint8Array): { readonly kid: string; readonly run: string } | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(key));
    const kid = typeof value === "object" && value !== null ? Reflect.get(value, "kid") : undefined;
    const run = typeof value === "object" && value !== null ? Reflect.get(value, "run") : undefined;
    return typeof kid === "string" && typeof run === "string" ? { kid, run } : undefined;
  } catch {
    return undefined;
  }
}

/** The stand-in's check of a signed key (crypto objects spec, rule 206): the grant it names, and the run it was made for. */
function verifyStandInHostKey(grant: string, signed: Uint8Array, run: string): Answer<{ readonly key: Uint8Array; readonly label: string | null }> {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(signed));
  } catch {
    return { ok: false, code: "invalid_object" };
  }
  const inner = typeof value === "object" && value !== null ? Reflect.get(value, "hostKey") : undefined;
  const by = typeof value === "object" && value !== null ? Reflect.get(value, "grant") : undefined;
  const plain = typeof inner === "string" ? new TextEncoder().encode(inner) : undefined;
  const read = plain === undefined ? undefined : readKey(plain);
  if (plain === undefined || read === undefined || by !== grant) {
    return { ok: false, code: "unknown_key" };
  }
  return read.run === run ? { ok: true, key: plain, label: "Work Mac" } : { ok: false, code: "wrong_run" };
}

/** Rule 143's checks before a saved login's record is opened, as the stand-in reads a fill key: its run, a password's field, the exp. */
function checkTarget(target: FillTarget): Answer<{ readonly kid: string }> {
  const read = readKey(target.key);
  if (read === undefined) {
    return { ok: false, code: "malformed" };
  }
  if (read.run !== target.run) {
    return { ok: false, code: "wrong_run" };
  }
  if (target.field !== "password") {
    return { ok: false, code: "wrong_kind" };
  }
  if (target.exp <= target.now || target.exp - target.now > 600_000) {
    return { ok: false, code: "invalid_object" };
  }
  return { ok: true, kid: read.kid };
}

export function fakeFiller(): FakeFiller {
  return {
    key: (run) => new TextEncoder().encode(JSON.stringify({ kid: hex(randomBytes(16)), run })),
    signed: (run, grant) => {
      const plain = new TextEncoder().encode(JSON.stringify({ kid: hex(randomBytes(16)), run }));
      return { plain, signed: new TextEncoder().encode(JSON.stringify({ hostKey: new TextDecoder().decode(plain), grant })) };
    },
    open: (sealed, reading) => {
      const found = fills.get(hex(sealed));
      const mine = readKey(reading.key);
      if (found === undefined || mine === undefined || found.kid !== mine.kid) {
        return { ok: false, code: "wrong_recipient" };
      }
      if (found.fill !== hex(reading.fill)) {
        return { ok: false, code: "wrong_context" };
      }
      const { contents } = found;
      if (reading.now >= Number(contents.exp)) {
        return { ok: false, code: "expired" };
      }
      if (!contents.origins.includes(reading.origin) || contents.top !== reading.top) {
        return { ok: false, code: "wrong_origin" };
      }
      if ((contents.kind === "login") !== (reading.field === "password")) {
        return { ok: false, code: "wrong_kind" };
      }
      return { ok: true, contents };
    },
  };
}

/**
 * One device's vault keys on `account`: what it was asked to seal (a saved login sealed from its record among them), every record it was
 * asked to open whole, the one call that hands a password over, and the prompts its biometric checks showed.
 */
export interface FakeVaultKeys extends VaultKeys {
  readonly prompts: string[];
  /** Which check each ask of the person went through, in order: `biometric` for `checkBiometric` and `fill` for `checkFill`. */
  readonly asked: ("biometric" | "fill")[];
  /** Every key text `sealSeed` was given: what the core reads once, and what nothing in the app may keep after. */
  readonly seedTexts: string[];
  /** Every export file `importLogins` was given, by its path or as bytes. */
  readonly imports: string[];
  readonly fillsSealed: { readonly key: Uint8Array; readonly run: string; readonly fill: Uint8Array; readonly contents: FillContents; readonly now: number }[];
  readonly openedWhole: VaultRecord[];
  /** Every pod copy `sealPodLogin` made: the record it was made from and the sealed bytes, which stand for the copy (the real core's opens only in the pod). */
  readonly podSealed: { readonly id: string; readonly version: number; readonly sealed: Uint8Array; readonly neverFill: readonly string[] }[];
  /** The heads `headAddingLogins` signed and had kept. */
  readonly loginsHeads: Uint8Array[];
  /** Every pod copy `adoptPodLogin` was given: the item, version and sealed bytes. */
  readonly adopted: { readonly item: string; readonly version: number; readonly sealed: Uint8Array }[];
  /** Whether this core has `adoptPodLogin`; false stands in for a phone's native module made before it. */
  adopts: boolean;
  presenceIs: PresenceClass;
}

export function fakeVaultKeys(
  account: FakeAccount,
  options: {
    readonly presence?: PresenceClass;
    readonly checks?: BiometricCheck[];
    readonly family?: "platform" | "dev";
    readonly now?: () => number;
  } = {},
): FakeVaultKeys {
  const checks = options.checks ?? [];
  const prompts: string[] = [];
  const asked: ("biometric" | "fill")[] = [];
  const seedTexts: string[] = [];
  const imports: string[] = [];
  const fillsSealed: FakeVaultKeys["fillsSealed"] = [];
  const podSealed: FakeVaultKeys["podSealed"] = [];
  const loginsHeads: Uint8Array[] = [];
  const adopted: FakeVaultKeys["adopted"] = [];
  const openedWhole: VaultRecord[] = [];
  /** A record's item, checked against the address it is opened at as rule 123 checks it. */
  const opened = (record: VaultRecord, seen: number | undefined, envelope: Uint8Array): Answer<{ readonly item: FakeItem }> => {
    const found = account.sealed.get(hex(envelope));
    if (found === undefined) {
      return { ok: false, code: "open_failed" };
    }
    if (found.record.kind !== record.kind || found.record.id !== record.id || found.record.version !== record.version) {
      return { ok: false, code: "wrong_context" };
    }
    if (seen !== undefined && record.version < seen) {
      return { ok: false, code: "stale_item" };
    }
    return { ok: true, item: found.item };
  };
  /** A fill sealed as the stand-in seals one: opaque bytes of one size, which the filler whose key it names maps back. */
  const sealed = (input: FakeVaultKeys["fillsSealed"][number], kid: string): Answer<{ readonly sealed: Uint8Array }> => {
    fillsSealed.push(input);
    const bytes = randomBytes(1301);
    fills.set(hex(bytes), { kid, run: input.run, fill: hex(input.fill), contents: input.contents });
    return { ok: true, sealed: bytes };
  };
  /** A seed's record, checked against the address it is opened at as rule 123 checks it. */
  const openedSeed = (
    record: { readonly id: string; readonly version: number },
    seen: number | undefined,
    envelope: Uint8Array,
  ): Answer<{ readonly seed: FakeSeed }> => {
    const found = account.seeds.get(hex(envelope));
    if (found === undefined) {
      return account.sealed.has(hex(envelope)) ? { ok: false, code: "wrong_context" } : { ok: false, code: "open_failed" };
    }
    if (found.record.id !== record.id || found.record.version !== record.version) {
      return { ok: false, code: "wrong_context" };
    }
    if (seen !== undefined && record.version < seen) {
      return { ok: false, code: "stale_item" };
    }
    return { ok: true, seed: found };
  };
  const keys: FakeVaultKeys = {
    prompts,
    asked,
    seedTexts,
    imports,
    fillsSealed,
    podSealed,
    loginsHeads,
    adopted,
    adopts: true,
    openedWhole,
    presenceIs: options.presence ?? "biometric",
    account: () => account.account,
    security: () => ({ ok: true, security: account.security }),
    headAddingVault: () => ({
      head: new TextEncoder().encode("vault-head"),
      keep: async () => {
        account.security = 1;
      },
    }),
    loginsEpoch: () => (account.loginsEpoch === 0 ? undefined : account.loginsEpoch),
    headAddingLogins: () => {
      const head = new TextEncoder().encode(`logins-head-${loginsHeads.length}`);
      return {
        head,
        keep: async () => {
          account.loginsEpoch += 1;
          loginsHeads.push(head);
        },
      };
    },
    // Rule 300's order as far as the stand-in goes: the record opened as a login, its `fills` own, an epoch of `logins` to seal to; the copy is opaque bytes.
    sealPodLogin: ({ record, seen, envelope, neverFill }) => {
      const read = opened({ ...record, kind: "login" }, seen, envelope);
      if (!read.ok || read.item.kind !== "login") {
        return read.ok ? { ok: false, code: "wrong_context" } : read;
      }
      if (read.item.ext?.fills !== "own") {
        return { ok: false, code: "not_own" };
      }
      if (account.loginsEpoch === 0) {
        return { ok: false, code: "no_current_epoch" };
      }
      const sealedCopy = randomBytes(1024);
      podSealed.push({ id: record.id, version: record.version, sealed: sealedCopy, neverFill });
      return {
        ok: true,
        sealed: sealedCopy,
        domains: [fakeDomain(hostPart(read.item.origins[0] ?? "")) ?? hostPart(read.item.origins[0] ?? "")],
        epoch: account.loginsEpoch,
      };
    },
    // Rule 362 as far as the stand-in goes: a copy your Sylo made, written as the vault record of a login at its item, version 1, that says `own` and `made`.
    adoptPodLogin: ({ item, version, sealed: copySeal, now }) => {
      if (!keys.adopts) {
        return { ok: false, code: "unsupported" };
      }
      adopted.push({ item, version, sealed: copySeal });
      const copy = account.made.get(hex(copySeal));
      if (copy === undefined) {
        return { ok: false, code: "invalid_object" };
      }
      if (copy.item !== item || copy.version !== version) {
        return { ok: false, code: "wrong_item" };
      }
      const record: VaultRecord = { kind: "login", id: item, version: 1 };
      const sealedItem = fakeItem(item, 1, now, {
        kind: "login",
        origins: copy.origins,
        ...(copy.username === null ? {} : { username: copy.username }),
        password: copy.password,
        ext: { fills: "own", made: "pod" },
      });
      const envelope = randomBytes(64);
      account.sealed.set(hex(envelope), { record, item: sealedItem });
      return { ok: true, envelope };
    },
    canAdoptPod: () => keys.adopts,
    dropLapsedAt: async () => true,
    adoptChain: async () => true,
    sealVault: ({ id, version, contents, now }) => {
      if (account.security === 0) {
        throw new Error("the vault isn't added yet");
      }
      const record: VaultRecord = { kind: contents.kind, id: id ?? encodeBase64url(randomBytes(16)), version };
      if (contents.kind === "login" && !loginHolds(contents)) {
        return { ok: false, code: "invalid_object" };
      }
      const item = fakeItem(record.id, version, now, contents);
      const envelope = randomBytes(64);
      account.sealed.set(hex(envelope), { record, item });
      return { ok: true, envelope, id: record.id };
    },
    openVault: (record, seen, envelope) => {
      openedWhole.push(record);
      return opened(record, seen, envelope);
    },
    openLabels: (record, seen, envelope) => {
      const read = opened(record, seen, envelope);
      if (!read.ok) {
        return read;
      }
      const { item } = read;
      if (item.kind === "never-fill") {
        return { ok: true, labels: item };
      }
      const { kind, version, at, origins, username, title, method, provider } = item;
      return {
        ok: true,
        labels: {
          kind,
          item: item.item,
          version,
          at,
          origins,
          username,
          title,
          method,
          provider,
          hasPassword: item.password !== null,
          allow: item.allow ?? null,
          fills: item.ext?.fills === "ask" || item.ext?.fills === "own" ? item.ext.fills : null,
        },
      };
    },
    sealSaved: ({ record, seen, envelope, ...target }) => {
      // Rule 143's order: the key and its run, the field, the exp, the record opened as a login, the request's origin among its own.
      const checked = checkTarget(target);
      if (!checked.ok) {
        return checked;
      }
      const item = opened({ ...record, kind: "login" }, seen, envelope);
      if (!item.ok || item.item.kind !== "login") {
        return item.ok ? { ok: false, code: "wrong_context" } : item;
      }
      const login = item.item;
      const match = fakeMatch(login.origins, login.allow ?? null, target.origin);
      if (match !== "exact" && match !== "site") {
        return { ok: false, code: "wrong_origin" };
      }
      const contents: FillContents = {
        kind: "login",
        origins: [target.origin],
        top: target.top,
        exp: target.exp,
        ...present({ username: login.username ?? undefined, password: login.password ?? undefined }),
        item: login.item,
      };
      return sealed({ key: target.key, run: target.run, fill: target.fill, contents, now: target.now }, checked.kid);
    },
    // The stand-in's signed key names the grant it stands under; it holds for that grant's bytes (read as text) and the run it was made for.
    verifyHostFillKey: ({ grant, signed, run }) => verifyStandInHostKey(encodeBase64url(grant), signed, run),
    checkFillKey: (key, run) => {
      const read = readKey(key);
      if (read === undefined) {
        return { ok: false, code: "malformed" };
      }
      return read.run === run ? { ok: true, run } : { ok: false, code: "wrong_run" };
    },
    sealFill: (input) => {
      const read = readKey(input.key);
      if (read === undefined) {
        return { ok: false, code: "malformed" };
      }
      if (read.run !== input.run) {
        return { ok: false, code: "wrong_run" };
      }
      // Rule 126: until when the filler may use it, after the device's clock by 10 minutes at most.
      if (input.contents.exp <= input.now || input.contents.exp - input.now > 600_000) {
        return { ok: false, code: "invalid_object" };
      }
      // One size whatever it holds, as rule 126's padding makes every ordinary fill.
      return sealed(input, read.kid);
    },
    readKeyUri: (text) => fakeKeyUri(text),
    sealSeed: ({ id, version, text, choices, now }) => {
      seedTexts.push(text);
      const read = fakeKeyUri(text);
      if (!read.ok) {
        return read;
      }
      const record: VaultRecord = { kind: "otp", id: id ?? encodeBase64url(randomBytes(16)), version };
      const labels: SeedLabels = {
        kind: "otp",
        item: record.id,
        version,
        at: now,
        origins: [...choices.origins],
        digits: read.digits,
        period: read.period,
        allow: null,
        issuer: read.issuer,
        username: read.username,
        title: choices.title ?? null,
        login: choices.login ?? null,
      };
      const envelope = randomBytes(64);
      account.seeds.set(hex(envelope), { record, labels, secret: text });
      return { ok: true, envelope, id: record.id };
    },
    openSeedLabels: (record, seen, envelope) => {
      const read = openedSeed(record, seen, envelope);
      return read.ok ? { ok: true, labels: read.seed.labels } : read;
    },
    showSeedCode: ({ record, seen, envelope }) => {
      const now = (options.now ?? Date.now)();
      const read = openedSeed(record, seen, envelope);
      if (!read.ok) {
        return read;
      }
      const { digits, period } = read.seed.labels;
      const step = Math.floor(now / (period * 1000));
      return { ok: true, code: String(step % 10 ** digits).padStart(digits, "0"), ends: (step + 1) * period * 1000, digits, period };
    },
    sealSeedCode: ({ record, seen, envelope, ...target }) => {
      // Rule 178's order: the key and its run, a code's field, the record opened as a seed, the origin its own or allowed.
      const key = readKey(target.key);
      if (key === undefined || key.run !== target.run) {
        return { ok: false, code: key === undefined ? "malformed" : "wrong_run" };
      }
      if (target.field !== "code") {
        return { ok: false, code: "wrong_kind" };
      }
      const read = openedSeed(record, seen, envelope);
      if (!read.ok) {
        return read;
      }
      const { labels } = read.seed;
      const match = fakeMatch(labels.origins, labels.allow, target.origin);
      if (match !== "exact" && match !== "site") {
        return { ok: false, code: "wrong_origin" };
      }
      const step = Math.floor(target.now / (labels.period * 1000));
      const exp = (step + 2) * labels.period * 1000;
      const code = String(step % 10 ** labels.digits).padStart(labels.digits, "0");
      const contents: FillContents = { kind: "code", origins: [target.origin], top: target.top, exp, code };
      return sealed({ key: target.key, run: target.run, fill: target.fill, contents, now: target.now }, key.kid);
    },
    allowOrigin: ({ record, seen, envelope, origin, scope, now }) => {
      const widen = (origins: readonly string[], allow: "site" | null): Answer<{ readonly origins: readonly string[]; readonly allow: "site" | null }> => {
        const match = fakeMatch(origins, allow, origin);
        // Change allow-origin-site-once (rule 182): another page of the site is written with the scope origin (the one a device asks for), as a sibling is.
        if (match === "exact") {
          return { ok: false, code: "already_allowed" };
        }
        if (match === "none") {
          return { ok: false, code: "wrong_origin" };
        }
        // Crypto objects 1.68 (rule 182): a sibling is another port, which the whole domain's scope does not cover; only the origin's own is asked for.
        if (scope !== "origin") {
          return { ok: false, code: "invalid_object" };
        }
        // rule 48: at most 16 origins
        return origins.length >= 16 ? { ok: false, code: "invalid_object" } : { ok: true, origins: [...origins, origin].sort(), allow };
      };
      const next = randomBytes(64);
      if (record.kind === "otp") {
        const read = openedSeed(record, seen, envelope);
        if (!read.ok) {
          return read;
        }
        const wider = widen(read.seed.labels.origins, read.seed.labels.allow);
        if (!wider.ok) {
          return wider;
        }
        const labels = { ...read.seed.labels, origins: wider.origins, allow: wider.allow, version: record.version + 1, at: now };
        account.seeds.set(hex(next), { ...read.seed, record: { ...record, version: record.version + 1 }, labels });
        return { ok: true, envelope: next, version: record.version + 1 };
      }
      const read = opened(record, seen, envelope);
      if (!read.ok) {
        return read;
      }
      if (read.item.kind !== "login") {
        return { ok: false, code: "invalid_object" };
      }
      const wider = widen(read.item.origins, read.item.allow ?? null);
      if (!wider.ok) {
        return wider;
      }
      const item: FakeItem = { ...read.item, origins: wider.origins, allow: wider.allow, version: record.version + 1, at: now };
      account.sealed.set(hex(next), { record: { ...record, version: record.version + 1 }, item });
      return { ok: true, envelope: next, version: record.version + 1 };
    },
    loginMatch: ({ origins, allow, origin }) => ({ ok: true, match: fakeMatch(origins, allow, origin) }),
    registrableDomain: (host) => {
      const domain = fakeDomain(host);
      return domain === undefined ? { ok: false, code: "public_suffix" } : { ok: true, domain };
    },
    importLogins: ({ file, held, neverFill, now }) => {
      const text = "path" in file ? account.files.get(file.path) : new TextDecoder().decode(file.bytes);
      if (text === undefined) {
        return { ok: false, code: "threw:SyloCryptoError" };
      }
      imports.push("path" in file ? file.path : text);
      const read = fakeImport(text, held, neverFill, (login) => {
        const record = login.record === null ? undefined : account.sealed.get(hex(login.record.envelope));
        return record?.item.kind === "login" ? record.item.password : undefined;
      });
      if (!read.ok) {
        return read;
      }
      const given: ImportedRecord[] = read.gives.flatMap(({ held: login, password }) => {
        const served = login.record;
        const stored = served === null ? undefined : account.sealed.get(hex(served.envelope));
        if (served === null || stored === undefined || stored.item.kind !== "login") {
          return [];
        }
        const record: VaultRecord = { kind: "login", id: served.id, version: served.version + 1 };
        const envelope = randomBytes(64);
        account.sealed.set(hex(envelope), { record, item: { ...stored.item, version: record.version, at: now, password } });
        return [{ kind: "login" as const, id: record.id, version: record.version, envelope }];
      });
      const records: ImportedRecord[] = read.logins.map((login) => {
        const record: VaultRecord = { kind: "login", id: encodeBase64url(randomBytes(16)), version: 1 };
        const item: FakeItem = {
          kind: "login",
          item: record.id,
          version: 1,
          at: now,
          origins: [login.origin],
          password: login.password,
          method: null,
          provider: null,
          username: login.username,
          title: null,
          note: null,
        };
        const envelope = randomBytes(64);
        account.sealed.set(hex(envelope), { record, item });
        return { kind: "login", id: record.id, version: 1, envelope };
      });
      return { ok: true, records: [...records, ...given], counts: read.counts };
    },
    requestProof: () => new TextEncoder().encode("proof"),
    family: () => options.family ?? "platform",
    presence: () => keys.presenceIs,
    checkBiometric: async (prompt) => {
      asked.push("biometric");
      if (keys.presenceIs !== "biometric") {
        return "unavailable";
      }
      prompts.push(prompt);
      return checks.shift() ?? "passed";
    },
    // The check before a seal (rule 127): the biometric key's for `biometric`, the computer's own user verification for `passkey`, nothing for the rest.
    checkFill: async (prompt) => {
      asked.push("fill");
      if (keys.presenceIs !== "biometric" && keys.presenceIs !== "passkey") {
        return "unavailable";
      }
      prompts.push(prompt);
      return checks.shift() ?? "passed";
    },
  };
  return keys;
}

interface Stored {
  version: number;
  envelope?: Uint8Array;
}

/** The most records a page holds and the most bytes of envelopes it serves: the real backend's (apps/api/src/v1/records.ts, rule 45). */
export const FAKE_PAGE_RECORDS = 100;
export const FAKE_PAGE_BYTES = 4_194_304;
/** The most changesets a page of the change feed reads, and changes it answers: the real backend's (rule 46). */
const FAKE_FEED_CHANGESETS = 1000;
const FAKE_FEED_CHANGES = 1000;

/** The backend's vault routes for one account: its records, the heads posted, and every request's method and path. */
export interface FakeVaultBackend {
  readonly target: BackendTarget;
  readonly records: Map<string, Stored>;
  readonly requests: string[];
  /** Whether the network is down: every request then fails. */
  offline: boolean;
  /** Every envelope the backend was sent, as stored. */
  envelopes(): Uint8Array[];
  /**
   * Failures to hand out: a request whose method and path (with its query) this answers with a status is refused with it, once when `once`. The
   * test decides, for instance, that the page after a given id is where the listing fails.
   */
  fail: ((method: string, path: string) => number | undefined) | undefined;
  /** The change feed's cursor: the number of changesets applied. */
  cursor(): number;
}

/** The backend's records, which count how often they change so a listing is sorted again only when they have (10,000 pages of a listing are not 10,000 sorts). */
class Records extends Map<string, Stored> {
  stamp = 0;
  override set(key: string, value: Stored): this {
    this.stamp += 1;
    return super.set(key, value);
  }
  override delete(key: string): boolean {
    this.stamp += 1;
    return super.delete(key);
  }
  override clear(): void {
    this.stamp += 1;
    super.clear();
  }
}

interface ListedRow {
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** The index of the first row whose id is after `after` by bytes: a binary search of the sorted rows. */
function firstAfter(live: readonly ListedRow[], after: string | null): number {
  let low = 0;
  let high = live.length;
  while (after !== null && low < high) {
    const middle = (low + high) >> 1;
    if ((live[middle]?.id ?? "") > after) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

/** The rows of a page that fit in the page's bytes: a page holds one row at least. */
function pageWithin(rows: readonly ListedRow[]): ListedRow[] {
  const page: ListedRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    if (page.length > 0 && bytes + row.envelope.length > FAKE_PAGE_BYTES) {
      break;
    }
    bytes += row.envelope.length;
    page.push(row);
  }
  return page;
}

export function fakeVaultBackend(account: FakeAccount): FakeVaultBackend {
  const records = new Records();
  const sorted = new Map<string, { stamp: number; live: ListedRow[] }>();
  const requests: string[] = [];
  /** The changesets applied, by id, with the body each was applied from. */
  const answered = new Map<string, { readonly body: string; readonly cursor: number }>();
  const answer = (status: number, json: unknown) => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  /** Rule 39, step 1: a changeset id already applied answers as it did then when the body is the same, `id_reused` when it is not. */
  const replayed = (id: string | undefined, body: string): Response | undefined => {
    const before = id === undefined ? undefined : answered.get(id);
    if (before === undefined) {
      return undefined;
    }
    return before.body === body ? answer(200, { cursor: before.cursor, at: 1 }) : answer(409, { error: "id_reused" });
  };
  /** The changes each changeset applied, in order: the feed's rows (rule 46), never an envelope. */
  const feed: { cursor: number; op: "put" | "delete"; kind: string; id: string; version: number }[] = [];
  let cursor = 0;
  /**
   * One page of the live records of `kind`, as the real backend answers one (rule 45): in increasing order of id by bytes, after `after`, at most
   * `limit` (100 at most) and stopping before the envelopes would pass 4 MiB (a page holds one at least), and `next` the last id of the page exactly
   * when a record after it existed.
   */
  const listed = (kind: string, query: URLSearchParams) => {
    const limit = Number(query.get("limit") ?? FAKE_PAGE_RECORDS);
    const after = query.get("after");
    if (!Number.isInteger(limit) || limit < 1 || limit > FAKE_PAGE_RECORDS) {
      return answer(400, { error: "invalid_request" });
    }
    let kept = sorted.get(kind);
    if (kept?.stamp !== records.stamp) {
      const live = [...records.entries()].flatMap(([key, stored]) =>
        key.startsWith(`${kind} `) && stored.envelope !== undefined
          ? [{ id: key.slice(`${kind} `.length), version: stored.version, envelope: stored.envelope }]
          : [],
      );
      live.sort((a, b) => (a.id < b.id ? -1 : 1));
      kept = { stamp: records.stamp, live };
      sorted.set(kind, kept);
    }
    const low = firstAfter(kept.live, after);
    const rows = kept.live.slice(low, low + limit + 1);
    const page = pageWithin(rows.slice(0, limit));
    const last = page.at(-1);
    return answer(200, {
      records: page.map((row) => ({ scope: "vault", kind, id: row.id, version: row.version, at: 1, envelope: encodeBase64url(row.envelope) })),
      ...(last !== undefined && rows.length > page.length ? { next: last.id } : {}),
    });
  };
  /** One record's newest version (rule 44): its envelope, or a deletion with none. */
  const gotten = (kind: string, id: string) => {
    const stored = records.get(`${kind} ${id}`);
    if (stored === undefined) {
      return answer(404, { error: "record_not_found" });
    }
    const common = { scope: "vault", kind, id, version: stored.version, at: 1 };
    return answer(200, { record: stored.envelope === undefined ? { ...common, deleted: true } : { ...common, envelope: encodeBase64url(stored.envelope) } });
  };
  /**
   * The change feed after a cursor (rule 46): whole changesets in cursor order, stopping before the changes answered would pass `limit` unless the
   * first alone does, and after 1000 changesets; `next` is the cursor of the last changeset read when more follows; an `after` past the latest is expired.
   */
  const changed = (query: URLSearchParams) => {
    const after = Number(query.get("after") ?? 0);
    const limit = Number(query.get("limit") ?? FAKE_FEED_CHANGES);
    if (!Number.isInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > FAKE_FEED_CHANGES) {
      return answer(400, { error: "invalid_request" });
    }
    if (after > cursor) {
      return answer(409, { error: "cursor_expired" });
    }
    const served: typeof feed = [];
    let read = after;
    for (let next = after + 1; next <= Math.min(cursor, after + FAKE_FEED_CHANGESETS); next += 1) {
      const set = feed.filter((change) => change.cursor === next);
      if (served.length > 0 && served.length + set.length > limit) {
        break;
      }
      served.push(...set);
      read = next;
    }
    return answer(200, {
      changes: served.map(({ cursor: at, op, kind, id, version }) => ({
        cursor: at,
        scope: "vault",
        kind,
        id,
        version,
        at: 1,
        ...(op === "delete" ? { deleted: true } : {}),
      })),
      latest: cursor,
      ...(read < cursor ? { next: read } : {}),
    });
  };
  /**
   * A changeset of 1 to 100 puts or deletes of different records, applied together or not at all, each version the next of its record's
   * (backend API spec, rules 37 to 39): a version that doesn't follow refuses the whole changeset, giving each such change's index and newest.
   */
  const changeset = (body: string) => {
    const { id, changes } = JSON.parse(body) as {
      id?: string;
      changes: { op: string; scope: string; kind: string; id: string; version: number; envelope?: string }[];
    };
    const replay = replayed(id, body);
    if (replay !== undefined) {
      return replay;
    }
    if (changes.length === 0 || changes.length > 100 || changes.some((change) => change.scope !== "vault")) {
      return answer(400, { error: "invalid_request" });
    }
    const keys = changes.map((change) => `${change.kind} ${change.id}`);
    if (new Set(keys).size !== keys.length || changes.reduce((bytes, change) => bytes + (change.envelope?.length ?? 0) * 0.75, 0) > 4_194_304) {
      return answer(400, { error: "invalid_request" });
    }
    const conflicts = changes.flatMap((change, index) => {
      const newest = records.get(keys[index] ?? "")?.version ?? 0;
      return change.version === newest + 1 ? [] : [{ index, version: newest }];
    });
    if (conflicts.length > 0) {
      return answer(409, { error: "version_conflict", conflicts });
    }
    cursor += 1;
    changes.forEach((change, index) => {
      const envelope = change.envelope === undefined ? undefined : decodeBase64url(change.envelope);
      records.set(keys[index] ?? "", change.op === "put" && envelope !== undefined ? { version: change.version, envelope } : { version: change.version });
      feed.push({ cursor, op: change.op === "put" ? "put" : "delete", kind: change.kind, id: change.id, version: change.version });
    });
    if (id !== undefined) {
      answered.set(id, { body, cursor });
    }
    return answer(200, { cursor, at: 1 });
  };
  // A head is stored only while the account has no vault: one added since is another device's, landed first.
  // The head adding an epoch of `logins` (the stand-in's `headAddingLogins`) is stored whenever it comes.
  const addsLogins = (body: string): boolean => {
    try {
      const head = (JSON.parse(body) as { head?: string }).head ?? "";
      return new TextDecoder().decode(decodeBase64url(head) ?? new Uint8Array()).startsWith("logins-head");
    } catch {
      return false;
    }
  };
  const bundle = (method: string, body: string): Response =>
    method === "POST" && (account.security === 0 || addsLogins(body))
      ? answer(200, { seq: 1, id: "A".repeat(43) })
      : answer(method === "POST" ? 409 : 200, method === "POST" ? { error: "head_conflict" } : { heads: [] });
  const route = (method: string, path: string, body: string): Response => {
    if (path.startsWith("/v1/bundle")) {
      return bundle(method, body);
    }
    if (path.startsWith("/v1/records/vault/") && method === "GET") {
      const [where = "", query = ""] = path.slice("/v1/records/vault/".length).split("?");
      const [kind = "", id] = where.split("/");
      return id === undefined ? listed(kind, new URLSearchParams(query)) : gotten(kind, decodeURIComponent(id));
    }
    if (path.startsWith("/v1/changes") && method === "GET") {
      return changed(new URLSearchParams(path.split("?")[1] ?? ""));
    }
    return path === "/v1/changesets" && method === "POST" ? changeset(body) : answer(404, { error: "not_found" });
  };
  const backend: FakeVaultBackend = {
    records,
    requests,
    offline: false,
    fail: undefined,
    cursor: () => cursor,
    envelopes: () => [...records.values()].flatMap((stored) => (stored.envelope === undefined ? [] : [stored.envelope])),
    target: {
      origin: "https://api.example.com",
      backendToken: async () => "token",
      fetch: (async (url: string, init: RequestInit) => {
        const path = url.slice("https://api.example.com".length);
        const method = init.method ?? "GET";
        requests.push(`${method} ${path.split("?")[0]}`);
        if (backend.offline) {
          throw new TypeError("network down");
        }
        const refused = backend.fail?.(method, path);
        if (refused !== undefined) {
          return answer(refused, { error: "unavailable" });
        }
        return route(method, path, String(init.body ?? ""));
      }) as FetchFn,
    },
  };
  return backend;
}

/** A chat over the clients' real session: every frame this device sends, and the events it hears, as the app's chat store passes them on. */
export function sessionChat(clock: { now: number }, minor = 45, caps?: readonly string[]) {
  let next = 0;
  const session = new ChatSession({
    afterSeq: 0,
    now: () => clock.now,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
  });
  const sent: ClientFrame[] = [];
  const signins = new Set<(event: SigninEvent) => void>();
  const runs = new Set<(event: RunEvent) => void>();
  const connection = new Set<() => void>();
  const tell = (event: ChatEvent) => {
    if (
      event.kind === "signin" ||
      event.kind === "signin_gone" ||
      event.kind === "signin_released" ||
      event.kind === "signin_sent" ||
      event.kind === "signin_mail" ||
      event.kind === "signin_mail_sent"
    ) {
      for (const listener of signins) {
        listener(event);
      }
    } else if (event.kind === "run_start" || event.kind === "run_update" || event.kind === "run_end" || event.kind === "run_dropped") {
      for (const listener of runs) {
        listener(event);
      }
    }
  };
  const apply = (step: Step) => {
    for (const wire of step.frames) {
      const decoded = decodeClientFrame(wire);
      if (!decoded.ok) {
        throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
      }
      sent.push(decoded.frame);
    }
    step.events.forEach(tell);
    for (const listener of [...connection]) {
      listener();
    }
  };
  const feed = (...frames: ServerFrame[]) => {
    for (const frame of frames) {
      // the connection's speech: a frame reaches it as the server writes it for the capabilities its `welcome` named
      apply(session.received(encodeServerFrame(frame, caps === undefined ? minor : { minor, caps: new Set(caps) })));
    }
  };
  /** Connects again, the sync holding `synced`, as your Sylo's names each request open or filling (rule 39). */
  const connect = (...synced: ServerFrame[]) => {
    apply(session.connected());
    feed(
      { type: "welcome", minor, latestSeq: 0, serverMinor: minor, ...(caps === undefined ? {} : { caps: [...caps] }) },
      { type: "presence", state: "idle", since: clock.now },
      ...synced,
      { type: "pong" },
    );
  };
  connect();
  /** Connects again as far as the sync's first frames (what a connection tells at its opening), no further: the closing pong comes with `endSync`. */
  const beginSync = () => {
    apply(session.connected());
    feed(
      { type: "welcome", minor, latestSeq: 0, serverMinor: minor, ...(caps === undefined ? {} : { caps: [...caps] }) },
      { type: "presence", state: "idle", since: clock.now },
    );
  };
  const chat: SigninChat = {
    get signins() {
      return session.signins;
    },
    get keptSignins() {
      return session.keptSignins;
    },
    answerSignin: (requestId, sealed, how, kept) => apply(session.answerSignin(requestId, sealed, how, kept)),
    signinStale: (requestId) => session.signinStale(requestId),
    resealSignin: (requestId, sealed, kept) => apply(session.resealSignin(requestId, sealed, kept)),
    releaseSignin: (requestId) => apply(session.releaseSignin(requestId)),
    declineSignin: (requestId) => apply(session.declineSignin(requestId)),
    askSigninMail: (requestId) => apply(session.askSigninMail(requestId)),
    clearSignin: (requestId) => {
      if (!session.signinClearable(requestId)) {
        return false;
      }
      apply(session.clearSignin(requestId));
      return true;
    },
    holdSignin: (requestId, hold) => {
      if (!session.signinHoldable(requestId)) {
        return false;
      }
      apply(session.holdSignin(requestId, hold));
      return true;
    },
    get takesSigninVaultUnreadable() {
      return session.takesSigninVaultUnreadable;
    },
    signinReplyOf: (requestId) => session.signinReplyOf(requestId),
    signinHowOf: (requestId) => session.signinHowOf(requestId),
    isSigninNamed: (requestId) => session.isNamed("signin", requestId),
    get online() {
      return session.isOpen;
    },
    onConnection: (listener) => {
      connection.add(listener);
      return () => connection.delete(listener);
    },
    onSignins: (listener) => {
      signins.add(listener);
      return () => signins.delete(listener);
    },
    onRuns: (listener) => {
      runs.add(listener);
      return () => runs.delete(listener);
    },
  };
  return {
    chat,
    sent,
    feed,
    disconnect: () => apply(session.disconnected()),
    connect,
    beginSync,
    endSync: () => feed({ type: "pong" }),
    /** The replies the session still holds, as the app keeps them across a restart, and a new launch taking them back. */
    kept: () => session.signinReplies,
    restore: (replies: Parameters<ChatSession["restoreSigninReplies"]>[0]) => apply(session.restoreSigninReplies(replies)),
  };
}
