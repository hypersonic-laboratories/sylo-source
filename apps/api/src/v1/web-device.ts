// What a web device's requests reach (docs/specs/backend-api/v1.md, rule 148): the one boundary every app request passes, after the proof or
// the session has said which device is asking. A device that is a web entry of the newest head holds no ARK and signs no head: it reaches an
// allow-list of routes, and a route added later is out of its reach until this table names it. A retired device reaches nothing.

import type { RouteName } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import type { Core, DecodedHead, WebEntry } from "../core.ts";
import { type Answer, refusal } from "./answers.ts";
import { newestHead } from "./chain.ts";

type Queryable = Pick<pg.Pool, "query">;

/**
 * The routes a web device's requests reach (rule 148's table), each with the condition its path and body must meet. The full web device of a
 * later version, which signs more, widens this table here and nowhere else.
 */
export const WEB_VAULT_ROUTES: Readonly<
  Partial<
    Record<
      RouteName,
      (asked: {
        readonly device: string;
        readonly account: string;
        readonly params: Readonly<Record<string, string | number>>;
        readonly body: unknown;
      }) => boolean
    >
  >
> = {
  // The chain is public data (crypto objects rule 66); a web device must read it to know what it may open.
  get_bundle: () => true,
  // Of the scopes, only the one it opens: the records of `vault` are sealed to a secret it holds, and no other scope's are.
  list_records: ({ params }) => params.scope === "vault",
  get_record: ({ params }) => params.scope === "vault",
  // Its own wraps, never another device's (rule 149).
  get_scope_wraps: ({ device, params }) => params.device === device,
  // Its own talk wraps, never another device's (rule 244, from change `talk-wraps`): only a web device is given any, and it reads them itself.
  get_talk_wraps: ({ device, params }) => params.device === device,
  // Its own account's record, for the account's newest talk card (rules 204 and 237), never another account's: the key page checks that card on its
  // own chain and makes nothing under an older one (client protocol rule 1176). The rest of the record is the account's own line and card, which any
  // related account is served; nothing of it is a scope's.
  get_person: ({ account, params }) => account !== "" && params.account === account,
  // Its own registration, as the platform `web` (rule 24).
  put_device: ({ device, params, body }) => params.device === device && typeof body === "object" && body !== null && Reflect.get(body, "platform") === "web",
};

/** An id as the table's conditions compare it, base64url, or "" for none, which no path names. */
function namedOrNone(id: Uint8Array | null | undefined): string {
  return id === null || id === undefined ? "" : encodeBase64url(id);
}

function sameId(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(b);
}

/**
 * The one write a claimed web session makes (rule 133: the joiner posts the head that adds it, which no proof backs, as the identity key signed it): that head,
 * once. It must decode, add this session's device as a web entry to the newest head's devices and nothing else, and the newest head must not list the device yet,
 * so after it is stored the session is held to the table again. Rule 22 still checks the chain and the identity key's signature.
 */
async function postsItsOwnHead(db: Queryable, core: Core, userId: string, device: Uint8Array, body: unknown): Promise<boolean> {
  const sent = typeof body === "object" && body !== null ? Reflect.get(body, "head") : undefined;
  const bytes = sent instanceof Uint8Array ? sent : undefined;
  const decoded = bytes === undefined ? undefined : core.decodeBundleHead(bytes);
  const newest = await newestDecodedHead(db, core, userId);
  if (decoded === undefined || !decoded.ok || newest === undefined || webEntryOf(newest, device) !== undefined) {
    return false;
  }
  const listed = (head: DecodedHead, id: Uint8Array) => head.devices.some((each) => sameId(each, id));
  const added = decoded.devices.filter((each) => !listed(newest, each));
  const kept = newest.devices.every((each) => listed(decoded, each));
  const newWeb = decoded.web.filter((entry) => webEntryOf(newest, entry.id) === undefined);
  // an entry that was there is there as it was: the same expiry and recipient, so the head changes nothing but the one device it adds
  const sameWeb = newest.web.every((entry) => {
    const now = webEntryOf(decoded, entry.id);
    return now !== undefined && now.until === entry.until && now.recipient.kem === entry.recipient.kem && sameId(now.recipient.kid, entry.recipient.kid);
  });
  return kept && sameWeb && added.length === 1 && sameId(added[0] as Uint8Array, device) && newWeb.length === 1 && sameId((newWeb[0] as WebEntry).id, device);
}

/** The newest head the backend stores for a user, decoded; undefined before the genesis. */
export async function newestDecodedHead(db: Queryable, core: Core, userId: string): Promise<DecodedHead | undefined> {
  const newest = await newestHead(db, userId);
  if (newest === undefined) {
    return undefined;
  }
  const decoded = core.decodeBundleHead(newest.head);
  if (!decoded.ok) {
    throw new Error("a stored head no longer decodes");
  }
  return decoded;
}

/** The web entry of this device in the head, if it is one. */
export function webEntryOf(head: DecodedHead | undefined, device: Uint8Array): WebEntry | undefined {
  return head?.web.find((entry) => Buffer.from(entry.id).equals(device));
}

/** Whether the backend holds the device's retire (rule 150), which no chain records. */
export async function isRetired(db: Queryable, userId: string, device: Uint8Array): Promise<boolean> {
  const { rows } = await db.query("SELECT 1 FROM api.retired_devices WHERE user_id = $1 AND device = $2", [userId, device]);
  return rows.length > 0;
}

/**
 * Rule 148's step, for an app request made by `device`: the device of its request proof, or, for a route that takes none, of its session (a
 * session is tied to the device it came with, rule 136). It holds a request to the table above when that device is a web entry of the newest
 * head, or when the session the request came with is a web device's (`web`, from the pairing's claim, whether or not a stored head lists the
 * device yet). A retired device is refused first, `proof_refused` with `unknown_key` as rule 86's step 5 refuses an expired one (a request with
 * no proof, `unauthenticated`); a proof by any device but the web session's own is `proof_refused` with `wrong_device`; then the request is
 * refused the same way unless its route and parameters are in the table. Any other device, and a request of no device, are not this step's.
 */
export async function webDeviceRefusal(
  db: Queryable,
  core: Core,
  user: { readonly id: string; readonly account: Uint8Array | null },
  request: {
    readonly device: Uint8Array | null | undefined;
    readonly session: { readonly web: boolean; readonly device: Uint8Array | null } | undefined;
    readonly proved: boolean;
    readonly route: RouteName;
    readonly params: Readonly<Record<string, string | number>>;
    readonly body: unknown;
  },
): Promise<Answer | undefined> {
  const { device, session } = request;
  const web =
    session?.web === true || (device !== null && device !== undefined && webEntryOf(await newestDecodedHead(db, core, user.id), device) !== undefined);
  if (!web) {
    return undefined;
  }
  // The chain knows nothing of retires, so this is the backend's own record (rule 150): its proof is as an expired device's, and a session of it ended with it.
  if (device !== null && device !== undefined && (await isRetired(db, user.id, device))) {
    return request.proved ? refusal("proof_refused", "unknown_key") : refusal("unauthenticated");
  }
  // A web session proves by its own device alone (rule 148): another device's proof under its token is not what the session was made for.
  if (
    session?.web === true &&
    request.proved &&
    (session.device === null || device === null || device === undefined || !Buffer.from(session.device).equals(device))
  ) {
    return refusal("proof_refused", "wrong_device");
  }
  if (
    request.route === "post_bundle_head" &&
    session?.web === true &&
    !request.proved &&
    session.device !== null &&
    (await postsItsOwnHead(db, core, user.id, session.device, request.body))
  ) {
    return undefined;
  }
  const allowed = WEB_VAULT_ROUTES[request.route];
  const asked = { device: namedOrNone(device), account: namedOrNone(user.account), params: request.params, body: request.body };
  return allowed?.(asked) === true ? undefined : refusal("proof_refused", "wrong_device");
}
