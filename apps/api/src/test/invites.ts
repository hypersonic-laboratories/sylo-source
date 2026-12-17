// Helpers for the invite routes' tests (backend API rules 186 to 188): an inviter's device making an invite as the people spec's rules 25 and 26
// say, with Node's own HKDF and SHA-256 as a reference written from the spec's text, which invites.test.ts checks against the people vectors. The
// backend never runs these: it holds no secret, and hashes a lookup key through its core (`Core.inviteLookup`). Every account here is a test's.
import { createHash, hkdfSync, randomBytes } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";

/** A CBOR head (the crypto objects spec's rule 4), for the lengths an invite's tagged inputs have. */
function head(major: number, length: number): Uint8Array {
  if (length < 24) {
    return Uint8Array.of((major << 5) | length);
  }
  if (length < 256) {
    return Uint8Array.of((major << 5) | 24, length);
  }
  throw new RangeError("longer than any item of an invite's tagged inputs");
}

/** T(tag, ...items): CBOR of the array of the tag and the byte strings (the crypto objects spec's rule 10). */
export function tagged(tag: string, ...items: readonly Uint8Array[]): Uint8Array {
  const text = new TextEncoder().encode(tag);
  return Buffer.concat([head(4, items.length + 1), head(3, text.length), text, ...items.flatMap((item) => [head(2, item.length), item])]);
}

const sha256 = (data: Uint8Array): Uint8Array => new Uint8Array(createHash("sha256").update(data).digest());
const hkdf = (secret: Uint8Array, info: Uint8Array): Uint8Array => new Uint8Array(hkdfSync("sha256", secret, new Uint8Array(0), info, 32));

/** An invite's lookup from its lookup key (rule 25 there): `H(T("sylo/v1/invite-lookup-hash", lookup key))`. */
export function lookupOf(lookupKey: Uint8Array): Uint8Array {
  return sha256(tagged("sylo/v1/invite-lookup-hash", lookupKey));
}

/** An invite's keys from its secret, its inviter's account id and its id (rules 25 and 26 there). */
export function inviteKeys(secret: Uint8Array, inviter: Uint8Array, id: Uint8Array) {
  const lookupKey = hkdf(secret, tagged("sylo/v1/invite-lookup", inviter, id));
  return { lookupKey, lookup: lookupOf(lookupKey), macKey: hkdf(secret, tagged("sylo/v1/invite-mac", inviter, id)) };
}

/** An invite an inviter's device made: its id and secret, and what they derive, bound to `inviter`. */
export interface MadeInvite {
  readonly id: Uint8Array;
  readonly secret: Uint8Array;
  readonly lookupKey: Uint8Array;
  readonly lookup: Uint8Array;
  readonly macKey: Uint8Array;
  /** The id as a path carries it: b64u of 16 bytes. */
  readonly path: string;
  /** What `post_invite` takes (rule 186): the id, the kind, the lookup and, from 1.76, the invite card's box, and nothing else. */
  readonly body: { readonly id: string; readonly kind: "person"; readonly lookup: string; readonly card: string };
  /**
   * What `post_redemption` takes (rule 188) from a redeemer holding the link: the lookup key and, from 1.76, a join proof, a first id and the
   * redeemer's card box. The backend checks none of the last three, so these are random bytes of the right sizes.
   */
  readonly redemption: { readonly lookup_key: string; readonly proof: string; readonly first: string; readonly card: string };
  /** What `post_invite_peek` takes (rule 229): the lookup key alone. */
  readonly peek: { readonly lookup_key: string };
}

/** Random bytes in b64u, for a box or a proof the backend never opens. */
export function opaque(size: number): string {
  return encodeBase64url(new Uint8Array(randomBytes(size)));
}

/** Makes an invite as the inviter's device does: a random id and secret, and the keys derived from them and `inviter`. */
export function makeInvite(inviter: Uint8Array): MadeInvite {
  const id = new Uint8Array(randomBytes(16));
  const secret = new Uint8Array(randomBytes(32));
  const keys = inviteKeys(secret, inviter, id);
  const path = encodeBase64url(id);
  return {
    id,
    secret,
    ...keys,
    path,
    body: { id: path, kind: "person", lookup: encodeBase64url(keys.lookup), card: opaque(96) },
    redemption: { lookup_key: encodeBase64url(keys.lookupKey), proof: opaque(32), first: opaque(32), card: opaque(80) },
    peek: { lookup_key: encodeBase64url(keys.lookupKey) },
  };
}

/** The redemption a link whose inviter was edited to `edited` makes: its lookup key derives from the edited account, so it matches nothing. */
export function editedRedemption(invite: MadeInvite, edited: Uint8Array): MadeInvite["redemption"] {
  return { ...invite.redemption, lookup_key: encodeBase64url(inviteKeys(invite.secret, edited, invite.id).lookupKey) };
}
