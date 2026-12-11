// What the vault asks of this device's keys (crypto objects spec, rules 119 to 127 and 174 to 195): the crypto core's vault operations and the phone's
// biometric check, behind one seam that core/device/app-device.ts implements and the tests stand in for. Every item, seal and check is the
// core's or the phone's hardware's: TypeScript hands over an item's members and moves bytes, and never seals or opens anything itself.

import type { TapeMap } from "@sylo/crypto";
import type { LoginFills } from "@sylo/protocol/client/signin-by-itself";
import type { BackendTarget } from "../recovery/backend.ts";

export type { LoginFills };

/** How a login signs in other than with its password, which a login with no method does (rule 122): with another account (`social`, named by a
 * provider), with a code or link emailed to it, or with a passkey. It labels the login and never gates a fill. */
export type SignInMethod = "social" | "email" | "passkey";

/** A vault record's kind (rules 121 and 174): a login, a site the person never wants filled, or an authenticator's seed. */
export type VaultKind = "login" | "never-fill" | "otp";

/** A vault record's address and the version it is sealed as (rule 121; backend API spec, rule 32). */
export interface VaultRecord {
  readonly kind: VaultKind;
  /** 16 random bytes in base64url, 22 characters, never reused. */
  readonly id: string;
  readonly version: number;
}

/** A record a seed is kept in (rule 174): of the kind `otp`. */
export interface SeedRecord {
  readonly id: string;
  readonly version: number;
}

/**
 * A login's or a never-fill site's own members (rule 122), as a device seals them: the core adds the account, the record's id and version,
 * the schema and when it was written, and checks every member.
 */
export type VaultItemContents =
  | {
      readonly kind: "login";
      readonly origins: readonly string[];
      /** A login holds a username, a password or both (rule 122). */
      readonly password?: string;
      /** How the person signs in there; absent, as before this member existed. */
      readonly method?: SignInMethod;
      /** Who the account is with, only for the `social` method. */
      readonly provider?: string;
      readonly username?: string;
      readonly title?: string;
      readonly note?: string;
      /** Its allowance for its site (rule 181), which an edit keeps. */
      readonly allow?: "site";
      /** Members a later version added, which an edit keeps as they were. */
      readonly ext?: TapeMap;
    }
  | { readonly kind: "never-fill"; readonly host: string; readonly ext?: TapeMap };

/**
 * What the vault's list and a sign-in card show of an item, as the core opened it (rules 142 and 195): a login's place, time, origins, username,
 * title and allowance, never its password or note, which stay in the core; a never-fill site whole.
 */
export type VaultLabels =
  | {
      readonly kind: "login";
      readonly item: string;
      readonly version: number;
      readonly at: number;
      readonly origins: readonly string[];
      readonly username: string | null;
      readonly title: string | null;
      readonly method: SignInMethod | null;
      readonly provider: string | null;
      /** Whether the login holds a password: a boolean, never the password. */
      readonly hasPassword: boolean;
      readonly allow: "site" | null;
      /** Who answers a sign-in with it, where it says (rule 122, `ext.fills`); null where it says nothing and the level decides. */
      readonly fills: LoginFills | null;
    }
  | { readonly kind: "never-fill"; readonly item: string; readonly version: number; readonly at: number; readonly host: string };

/**
 * The sign-in request a saved login is sealed for (rules 126 and 143): its fill key, run and fill, the kind of field, the field's frame
 * origin and the top-level page's, until when the filler may use the fill, and this device's clock.
 */
export interface FillTarget {
  readonly key: Uint8Array;
  readonly run: string;
  readonly fill: Uint8Array;
  readonly field: "password" | "code";
  readonly origin: string;
  readonly top: string;
  readonly exp: number;
  readonly now: number;
}

/** What a seed's labels hold (rule 179): never its secret or hash, which stay in the core; null where absent. */
export interface SeedLabels {
  readonly kind: "otp";
  readonly item: string;
  readonly version: number;
  readonly at: number;
  readonly origins: readonly string[];
  readonly digits: number;
  readonly period: number;
  readonly allow: "site" | null;
  readonly issuer: string | null;
  readonly username: string | null;
  readonly title: string | null;
  /** The `login` record it goes with, which groups the two on a screen and grants nothing. */
  readonly login: string | null;
}

/** What a key URI or a typed key says of a seed (rule 175), for the person to check before it is added: never its secret. */
export interface KeyUriLabels {
  readonly algorithm: "sha1" | "sha256" | "sha512";
  readonly digits: number;
  readonly period: number;
  readonly issuer: string | null;
  readonly username: string | null;
}

/** The person's choices for a seed (rule 174): where its code fills, what they call it and the login it goes with. */
export interface SeedChoices {
  readonly origins: readonly string[];
  readonly title?: string;
  readonly login?: string;
}

/** What a login or seed takes in of an origin (rule 181): one of its origins, its allowance, a sibling nothing allows yet, or none. */
export type OriginMatch = "exact" | "site" | "sibling" | "none";

/** An export file to import (rule 194): on a phone the path of the file the person picked, which the core reads itself; its bytes elsewhere. */
export type ExportFile = { readonly path: string } | { readonly bytes: Uint8Array };

/** What an import kept and left out (rule 193): `restored` passwords given to held logins that had none, `noPassword` of the logins kept, `codesSkipped` of the restored and duplicate rows that also gave a key, which is not added, `secondPassword` the logins kept besides another for the same site and username with another password, `fields` the text of the logins kept that went nowhere. */
export interface ImportCounts {
  readonly logins: number;
  readonly codes: number;
  readonly other: number;
  readonly notWebsite: number;
  readonly unreadable: number;
  readonly neverFill: number;
  readonly duplicate: number;
  readonly codesUnreadable: number;
  readonly restored: number;
  readonly noPassword: number;
  readonly codesSkipped: number;
  /** Logins kept besides another for the same site and username whose password differs: kept as a login of their own, not dropped. */
  readonly secondPassword: number;
  /** Logins kept besides another for the same site and username with the same password (or none) and another note: kept as a login of their own, not dropped. */
  readonly secondNote: number;
  /** Fields of the logins kept that held text which went nowhere, so the file still holds the only copy. */
  readonly fields: number;
  /** Logins the Vault holds that could not be opened: left out of the comparison and never written to, and the import went on. */
  readonly heldUnreadable: number;
  /** Rows that added to a login an earlier row of the file made, which holds what they added now. */
  readonly merged: number;
  /** Rows that repeat a login an earlier row of the file made and add nothing to it: the file's own repeats, where `duplicate` is the Vault's. */
  readonly repeated: number;
  /** Rows of the file: `logins`, `restored`, `duplicate`, `repeated`, `merged`, `other`, `notWebsite`, `unreadable` and `neverFill` add up to it. */
  readonly rows: number;
}

/** A vault record an import sealed (rule 194): its kind, its id, its version and the envelope. A new record is at version 1; a held login given
 * a password is its next version. */
export interface ImportedRecord {
  readonly kind: "login" | "otp";
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** A login the vault holds, as an import checks a row against it (rule 192, step 6): one of its origins, its username, whether it holds a password
 * and its record as it is stored, which the core opens to compare a row with the login by value, and which a password the file gives a login that
 * holds none is written to as its next version. */
export interface HeldLogin {
  readonly origin: string;
  readonly username: string | null;
  readonly hasPassword: boolean;
  readonly record: { readonly id: string; readonly version: number; readonly seen: number | null; readonly envelope: Uint8Array } | null;
}

/** A vault item as the core opened it (rule 123): its record's id and version, when it was written, and its kind's members, null where absent. */
export type VaultItem =
  | {
      readonly kind: "login";
      readonly item: string;
      readonly version: number;
      readonly at: number;
      readonly origins: readonly string[];
      readonly password: string | null;
      readonly method: SignInMethod | null;
      readonly provider: string | null;
      readonly username: string | null;
      readonly title: string | null;
      readonly note: string | null;
      /** The core gives both; a stand-in may leave them out. */
      readonly allow?: "site" | null;
      readonly ext?: TapeMap | null;
    }
  | { readonly kind: "never-fill"; readonly item: string; readonly version: number; readonly at: number; readonly host: string; readonly ext?: TapeMap | null };

/** What one fill seals (rule 126): the request's frame origin and page, until `exp`, and a login (with its record's id when saved) or a code. */
export type FillContents =
  | {
      readonly kind: "login";
      readonly origins: readonly string[];
      readonly top: string;
      readonly exp: number;
      /** A login with no password fills its username alone. */
      readonly password?: string;
      readonly username?: string;
      readonly item?: string;
    }
  | { readonly kind: "code"; readonly origins: readonly string[]; readonly top: string; readonly exp: number; readonly code: string };

/**
 * The core's answer: its value, or the spec's error code. A call that threw is `threw:<class>`, with `detail`, a content-free code from the
 * crypto package's own message where it was the package's error, which names an operation or a rule, never a value.
 */
export type Answer<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string; readonly detail?: string };

/** A head this device signed, and how to keep it once the backend stored it. */
export interface SignedHead {
  readonly head: Uint8Array;
  keep(): Promise<void>;
}

/** A request a proof signs: its method, its target and the exact bytes of its body (crypto objects spec, rule 96). */
export interface ProvenRequest {
  readonly method: string;
  readonly target: string;
  readonly body: Uint8Array;
}

/**
 * Which check of the person this device has (rules 31 and 250): a `biometric` key; `passkey`, the computer's own user verification before a
 * presence key kept in secure hardware signs (a Windows PC's Windows Hello before its TPM key, whose role stays `passcode`), which fills a saved
 * login and makes no lease; only a `passcode` check, which offers no saved login until the vault's delay exists; or `none`, a dev device's
 * software key, which asks nobody. A key that asks the person approves a card at any of the first three (rule 155).
 */
export type PresenceClass = "biometric" | "passkey" | "passcode" | "none";

/**
 * How the biometric check went: passed, dismissed by the person, or not possible on this device now (none set up, or the key stopped opening).
 * `failed` is the credential check alone: its sheet was shown and the person did not pass it (a wrong password, a lockout), so nothing asks again.
 */
export type BiometricCheck = "passed" | "cancelled" | "unavailable" | "failed";

/**
 * How the page's own check of the person went where the device's keys ask nobody (the web and desktop builds' software keys): the browser's
 * platform authenticator verified the person (`passed`), they dismissed it (`cancelled`), it answered no (`failed`), or this browser has none
 * (`unavailable`). It gates what is shown on this screen alone; it signs nothing and unlocks no key.
 */
export type PageCheck = "passed" | "cancelled" | "failed" | "unavailable";

export interface VaultKeys {
  /** The chain's vault security version (rule 120), 0 before the vault was added, or the core's code. */
  security(): Answer<{ readonly security: number }>;
  /**
   * The current epoch of `logins` at `now`, the scope the pod copies of "On its own" logins are sealed to (crypto objects spec, rules 25 and 299); undefined until
   * the first time the person turns a login to `own`.
   */
  loginsEpoch(now: number): number | undefined;
  /** The head adding an epoch of `logins`, every other member as the last head has it, signed as the head adding the vault is; undefined when the core refuses it. */
  headAddingLogins(): SignedHead | undefined;
  /**
   * The pod copy of a login that says `own`, made in one call from its record (crypto objects spec, rule 300): its password never reaches this code. `neverFill`
   * is the hosts of the person's own never-fill sites. Gives the sealed copy, the registrable `domains` of the login's origins (what the pod files it under) and the
   * `epoch` of `logins` it is sealed to; the core's code when it refuses (`not_own`, `no_current_epoch`, and the rest of rule 300).
   */
  sealPodLogin(input: {
    readonly record: VaultRecord;
    readonly seen: number | undefined;
    readonly envelope: Uint8Array;
    readonly neverFill: readonly string[];
    readonly now: number;
  }): Answer<{ readonly sealed: Uint8Array; readonly domains: readonly string[]; readonly epoch: number }>;
  /**
   * A pod copy your Sylo made, adopted into the Vault in one call of the core (crypto objects spec, rule 362): the copy opened and written as the vault record of a login at
   * `item`, version 1, that says `own`. Gives the record's envelope alone: the password never reaches this code. The core's code when it refuses (`not_made`, `wrong_account`,
   * `wrong_item`, `invalid_object`), and `unsupported` from a native core built before the operation.
   */
  adoptPodLogin(input: {
    readonly item: string;
    readonly version: number;
    readonly sealed: Uint8Array;
    readonly now: number;
  }): Answer<{ readonly envelope: Uint8Array }>;
  /** Whether this build's core has `adoptPodLogin`: a phone's native module made before it does not, and says so by a call it does not know. Asked once. */
  canAdoptPod(): boolean;
  /**
   * The head adding the vault to an account made before it (rule 119): the last head's members with one epoch entry of `vault` more and `vault`
   * in its `ext`, no change statement. Undefined when the core refuses it.
   */
  headAddingVault(): SignedHead | undefined;
  /** Drops the web entries that lapsed in a head of their own, which the head adding the vault would be refused without (crypto objects spec, rule 251). */
  dropLapsedAt(target: BackendTarget): Promise<boolean>;
  /** Takes the backend's chain when it keeps this device's pin: a head another device stored first. */
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
  /**
   * A version of a vault record sealed to the current epoch of `vault`, authenticated (rules 121 and 122), at `now`; `id` null for a new
   * record, whose id the core makes. The core's code for contents that break their rules.
   */
  sealVault(input: {
    readonly id: string | null;
    readonly version: number;
    readonly contents: VaultItemContents;
    readonly now: number;
  }): Answer<{ readonly envelope: Uint8Array; readonly id: string }>;
  /**
   * The item a version of a record holds, checked against its address and `seen`, the highest version met (rule 123): the whole item, a
   * login's password included, so only for the person to see it.
   */
  openVault(record: VaultRecord, seen: number | undefined, envelope: Uint8Array): Answer<{ readonly item: VaultItem }>;
  /**
   * A record's labels alone, opened and checked as `openVault` opens it (rules 142 and 195): a login's password and note never leave the core;
   * its allowance comes with them.
   */
  openLabels(record: VaultRecord, seen: number | undefined, envelope: Uint8Array): Answer<{ readonly labels: VaultLabels }>;
  /**
   * A saved login sealed for one fill straight from its record, inside the core (rules 143 and 183): checked for the request's run, a
   * password's field, an `exp` within 10 minutes of `now` and the request's origin among the login's or taken in by its allowance. Only the
   * seal comes back.
   */
  sealSaved(
    input: { readonly record: VaultRecord; readonly seen: number | undefined; readonly envelope: Uint8Array } & FillTarget,
  ): Answer<{ readonly sealed: Uint8Array }>;
  /**
   * A fill key a paired Chrome extension signed (the crypto objects spec, rules 205 and 206), checked against the hands grant this device signed
   * for it, this device's own chain, the clock and the request's run: the plain fill key to seal to, and the name the person gave the computer. The
   * core's code when the signature, the grant or the run doesn't hold; a device seals to such a host's key only after this has passed.
   */
  verifyHostFillKey(input: {
    readonly grant: Uint8Array;
    readonly signed: Uint8Array;
    readonly run: string;
    readonly now: number;
  }): Answer<{ readonly key: Uint8Array; readonly label: string | null }>;
  /** Whether `key` is a fill key for the run `run` (rule 125, as the client protocol's rule 592 checks one); the core's code otherwise. */
  checkFillKey(key: Uint8Array, run: string): Answer<{ readonly run: string }>;
  /**
   * `contents` sealed to the fill key of run `run` for the fill `fill` (rule 126), at `now`, which its `exp` follows by at most 10 minutes:
   * for what the person typed in a sign-in card's form; a saved login goes through `sealSaved`.
   */
  sealFill(input: {
    readonly key: Uint8Array;
    readonly run: string;
    readonly fill: Uint8Array;
    readonly contents: FillContents;
    readonly now: number;
  }): Answer<{ readonly sealed: Uint8Array }>;
  /** What a key URI or typed key says of a seed (rule 175), never its secret; `invalid_otp` or `unsupported_otp` for text that isn't one. */
  readKeyUri(text: string): Answer<KeyUriLabels>;
  /**
   * A seed sealed straight from the key URI or key `text`, read again inside the core (rules 174 and 175), as record `id`'s `version` (`id`
   * null for a new one): the secret never comes back. The caller keeps no copy of `text` once this returns.
   */
  sealSeed(input: {
    readonly id: string | null;
    readonly version: number;
    readonly text: string;
    readonly choices: SeedChoices;
    readonly now: number;
  }): Answer<{ readonly envelope: Uint8Array; readonly id: string }>;
  /** A seed's labels alone (rule 179), opened and checked as `openVault` opens a record: its secret stays in the core. */
  openSeedLabels(record: SeedRecord, seen: number | undefined, envelope: Uint8Array): Answer<{ readonly labels: SeedLabels }>;
  /**
   * The code of seed `record` at this device's clock, sealed for one fill of a code's sign-in request in one step (rules 177 and 178): only
   * the seal comes back. `now` is the device's own clock, never a time the request gave.
   */
  sealSeedCode(
    input: { readonly record: SeedRecord; readonly seen: number | undefined; readonly envelope: Uint8Array } & Omit<FillTarget, "exp">,
  ): Answer<{ readonly sealed: Uint8Array }>;
  /**
   * The current code of seed `record` at this device's own clock, for the person's own screen (rule 229): the code, when its step ends and the
   * seed's digits and step in seconds; never its secret. Not sealed and sent nowhere. The caller makes the biometric check first.
   */
  showSeedCode(input: {
    readonly record: SeedRecord;
    readonly seen: number | undefined;
    readonly envelope: Uint8Array;
  }): Answer<{ readonly code: string; readonly ends: number; readonly digits: number; readonly period: number }>;
  /**
   * A login or seed made to take in `origin`, another port of its domain, written as its next version inside the core (rule 182), at the person's
   * yes: the password or secret never comes back. `already_allowed` or `wrong_origin` when there is nothing to allow. The whole-domain scope is no longer
   * asked for: the core reads every login's domain by itself (rule 181), and refuses it for a sibling.
   */
  allowOrigin(input: {
    readonly record: VaultRecord;
    readonly seen: number | undefined;
    readonly envelope: Uint8Array;
    readonly origin: string;
    readonly scope: "origin";
    readonly now: number;
  }): Answer<{ readonly envelope: Uint8Array; readonly version: number }>;
  /** What `origins` and `allow` take in of `origin` (rule 181), by the public suffix list the core carries. No key is involved. */
  loginMatch(input: { readonly origins: readonly string[]; readonly allow: "site" | null; readonly origin: string }): Answer<{ readonly match: OriginMatch }>;
  /** A host's registrable domain (rule 180), for the words of an allowance's question; `public_suffix` for a host that has none. */
  registrableDomain(host: string): Answer<{ readonly domain: string }>;
  /**
   * Another manager's export file read and sealed inside the core (rules 190 to 194): every login and seed a record of a new id at version
   * 1, a password for a held login with none its next version, and the counts. `held` is what the vault's labels name, with the record of each
   * that holds no password, and `neverFill` every host never filled; nothing of the file comes back.
   */
  importLogins(input: {
    readonly file: ExportFile;
    readonly held: readonly HeldLogin[];
    readonly neverFill: readonly string[];
    readonly now: number;
  }): Answer<{ readonly records: readonly ImportedRecord[]; readonly counts: ImportCounts }>;
  /** A request proof with the background key, for the changesets that write vault records (backend API spec, rule 85). */
  requestProof(request: ProvenRequest): Uint8Array;
  /** The account id, 32 bytes: what the versions met are kept under on this device. */
  account(): Uint8Array;
  /** Who holds this device's signing keys: the phone's hardware (`platform`) or the core, in software (`dev`). For the app's own log alone. */
  family(): "platform" | "dev";
  presence(): PresenceClass;
  /** Checks the person with the biometric presence key, showing `prompt` on the phone's sheet: signs nothing anyone else reads (rule 127). */
  checkBiometric(prompt: string): Promise<BiometricCheck>;
  /**
   * The check rule 127 asks before a device seals a vault item (a saved login's fill, a seed's code): of the class `presence()` names, showing
   * `prompt`. `unavailable` for `passcode` and `none`, with nothing asked. Never a card's check.
   */
  checkFill(prompt: string): Promise<BiometricCheck>;
  /**
   * The phone's own check through the passcode key, for what is shown on the person's screen when the biometric key is absent (the fingerprint
   * came after this device was made) or stopped opening. Absent where this build has none. Seals a fill only through `checkFill` for the class `passkey`; never approves a purchase.
   */
  checkCredential?(prompt: string): Promise<BiometricCheck>;
}
