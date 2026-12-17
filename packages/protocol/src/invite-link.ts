// The invite link (docs/specs/people/v1.md, rules 21 to 23, as of 1.6): how a person's invite is written into a link and read back from one.
// Keyless and network-free: everything that identifies or opens the invite is in the fragment, which no server receives, and this module only
// reads text. From 1.6 the link is form `2` and carries the inviter's first id, the id of its line statement 0, so the redeemer checks the
// inviter's line against an id no server chose (rule 32); a link of form `1` is too old. The keys an invite derives (rules 25 to 29 and 54)
// are the crypto core's.
import { decodeBase64url, encodeBase64url } from "./base64url.ts";

/** The link host's paths (rule 21): a person's invite, and a group's, which this version reserves. */
export const INVITE_PATHS = { person: "/i", group: "/g" } as const;

/** The sizes of the fragment's parts (rule 22, and the spec's Terms): the invite id, the secret, the inviter's account id and its first id. */
export const INVITE_ID_BYTES = 16;
export const INVITE_SECRET_BYTES = 32;
export const ACCOUNT_ID_BYTES = 32;
export const FIRST_ID_BYTES = 32;

/** The version of the link form this reader writes and reads (rule 22). */
const FORM = "2";
/** Rule 23.3: the form before 1.6, which no build of 1.6 takes. */
const TOO_OLD_FORM = "1";
/** Rule 23.4: a later version of the form, a decimal number from 3 to 999999999 with no leading zero. */
const LATER_FORM = /^[1-9][0-9]{0,8}$/;

export type InviteLinkError = "groups_not_yet" | "not_an_invite_link" | "invite_too_old" | "unknown_invite_version" | "malformed_invite";
type Refused<Code> = { readonly ok: false; readonly code: Code };

/** A link read back (rule 23): the kind, the invite id, the secret, the inviter and the inviter's first id, as bytes. */
export interface InviteLink {
  readonly kind: "person";
  readonly invite: Uint8Array;
  readonly secret: Uint8Array;
  readonly inviter: Uint8Array;
  /** The id of the inviter's line statement 0, which the redeemer gives `verify_person` as `first_id` (rule 32). */
  readonly first: Uint8Array;
}

const MALFORMED: Refused<"malformed_invite"> = { ok: false, code: "malformed_invite" };

/** The bytes of `text` when it is the canonical base64url of exactly `size` bytes; undefined for anything else, padding and `+` or `/` included. */
function part(text: string, size: number): Uint8Array | undefined {
  if (text.length !== Math.ceil((size * 8) / 6)) {
    return undefined;
  }
  const bytes = decodeBase64url(text);
  return bytes?.length === size ? bytes : undefined;
}

/**
 * `write_invite_link` (rule 22): the link of an invite on a link host, with `first` the id of the inviter's line statement 0 as its own device
 * holds it. A part of the wrong size is never written.
 */
export function writeInviteLink(
  host: string,
  invite: Uint8Array,
  secret: Uint8Array,
  inviter: Uint8Array,
  first: Uint8Array,
): { readonly ok: true; readonly url: string } | Refused<"malformed_invite"> {
  if (invite.length !== INVITE_ID_BYTES || secret.length !== INVITE_SECRET_BYTES || inviter.length !== ACCOUNT_ID_BYTES || first.length !== FIRST_ID_BYTES) {
    return MALFORMED;
  }
  const fragment = [FORM, encodeBase64url(invite), encodeBase64url(secret), encodeBase64url(inviter), encodeBase64url(first)].join(".");
  return { ok: true, url: `https://${host}${INVITE_PATHS.person}#${fragment}` };
}

/**
 * `read_invite_link` (rule 23): a person's invite link for this build's link host, the first refusal in the rule's order otherwise. A group
 * link is `groups_not_yet` and nothing after its `#` is read; another environment's host, a query, a port or a missing `#` is
 * `not_an_invite_link`; a link of form `1` is `invite_too_old`, and nothing after the form is read. A link whose inviter was edited reads all
 * the same: the keys it derives are what fail (rule 27); so does one whose first id was edited: the redeemer's check of the inviter's line
 * fails (rule 51).
 */
export function readInviteLink(url: string, linkHost: string): ({ readonly ok: true } & InviteLink) | Refused<InviteLinkError> {
  if (url.startsWith(`https://${linkHost}${INVITE_PATHS.group}#`)) {
    return { ok: false, code: "groups_not_yet" };
  }
  const prefix = `https://${linkHost}${INVITE_PATHS.person}#`;
  if (!url.startsWith(prefix)) {
    return { ok: false, code: "not_an_invite_link" };
  }
  const parts = url.slice(prefix.length).split(".");
  const [version = "", id = "", secretText = "", inviterText = "", firstText = ""] = parts;
  if (version === TOO_OLD_FORM) {
    return { ok: false, code: "invite_too_old" };
  }
  if (version !== FORM && LATER_FORM.test(version)) {
    return { ok: false, code: "unknown_invite_version" };
  }
  if (version !== FORM || parts.length !== 5) {
    return MALFORMED;
  }
  const invite = part(id, INVITE_ID_BYTES);
  const secret = part(secretText, INVITE_SECRET_BYTES);
  const inviter = part(inviterText, ACCOUNT_ID_BYTES);
  const first = part(firstText, FIRST_ID_BYTES);
  if (invite === undefined || secret === undefined || inviter === undefined || first === undefined) {
    return MALFORMED;
  }
  return { ok: true, kind: "person", invite, secret, inviter, first };
}
