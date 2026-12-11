// The person's accounts at Composio, as connecting, removing, checking and deleting them needs (connectors spec, rules 71 to 80): the person's
// Composio user, a random id kept as content-free metadata; the check of an account a Connect Link made, which trusts nothing of the callback's
// query; the account's own name from the provider; and what the reconcile and the purge do. Nothing here opens a record or holds a key.
import type { ComposioAccount } from "@sylo/connectors/composio";
import { CallFailure } from "@sylo/connectors/connection";
import type { ComposioBinding } from "@sylo/connectors/entry";
import { type GrantCheck, grantProbe, judgeGrant, probeSubject } from "@sylo/connectors/scopes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import type { ComposioAccountState, ComposioClient } from "./client.ts";

/** What connecting and removing accounts asks of the adapter. */
export type ComposioAccounts = Pick<ComposioClient, "link" | "account" | "list" | "delete" | "identify">;

/** Where the person's Composio user id is kept: plain storage, as the purge needs it without keys. */
export const COMPOSIO_USER_KEY = "composioUser";

/** Statuses of an account whose grant has ended: its connection lapses (rule 77). */
export const ENDED_STATUSES = ["EXPIRED", "REVOKED", "INACTIVE", "FAILED"] as const;

/** Whether an account of `status` has had its grant end. */
export function hasEnded(status: string): boolean {
  return (ENDED_STATUSES as readonly string[]).includes(status);
}

/** How long a management call of a flow, a removal, the reconcile or the purge waits in all. */
const MANAGE_MS = 30_000;

interface Kv {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** The person's Composio user id, if one was made. */
export function composioUserOf(kv: Kv): string | undefined {
  const held = kv.get(COMPOSIO_USER_KEY);
  return typeof held === "string" ? held : undefined;
}

/** The person's Composio user id, made on first use: 16 random bytes, so it names neither the account nor anything else of the person's. */
export function composioUserFor(kv: Kv): string {
  const held = composioUserOf(kv);
  if (held !== undefined) {
    return held;
  }
  const made = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
  kv.put(COMPOSIO_USER_KEY, made);
  return made;
}

/** A signal for one management step, which no caller's turn holds open. */
export function manageSignal(): AbortSignal {
  return AbortSignal.timeout(MANAGE_MS);
}

/** A flow's account as the callback and the link left it, and what it must be. */
export interface ToVerify {
  readonly user: string;
  /** The account the flow's Connect Link made. */
  readonly account: string;
  /** The account the callback named, if once. */
  readonly returned: string | undefined;
  /** The callback's `status`, if once. */
  readonly status: string | undefined;
  readonly auth: string;
  readonly binding: ComposioBinding;
  /** The connector's own name: the label of an account a binding on tools connects. */
  readonly name: string;
  /** Our id of the connection it would be, for the audit line of the identity call. */
  readonly connection: string;
  /** The connector, and the level the flow asked: what the grant is checked against where the connector's levels are held to a table. */
  readonly connector: string;
  readonly level: PermissionLevel;
}

export type Verified =
  | {
      readonly ok: true;
      readonly subject: string;
      readonly label: string;
      /**
       * The provider showed a grant wider than the level the person chose (a scope outside its table). It is kept, not refused: on Composio's managed app the grant is the
       * union of every scope ever granted to it, so a wider one is no fault of the person's, and what the connection may do is held by its level (rule 88), not by the token.
       */
      readonly wider?: true;
    }
  | {
      readonly ok: false;
      readonly code: "consent_failed" | "grant_beyond" | "account_unknown" | "unavailable" | "limit_reached";
      /** Composio doesn't list the account under the person's user: it is nobody's to delete here. */
      readonly notOurs?: true;
      /** Composio lists the account connected and usable, so a grant stands at the provider whatever came of the checks that followed: Sylo started this flow, and the grant may be wider than before. */
      readonly held?: true;
      /** Who the provider says the grant is of, where its answer said (a bot's token, or one whose scopes it did not state): the flow's evidence is that subject's. */
      readonly subject?: string;
    };

/** Why a listed account is not the flow's: not listed under the person's user, not usable now, or not on the flow's auth config and the binding's toolkit. */
function refusal(found: ComposioAccountState | undefined, input: ToVerify): Verified | undefined {
  if (found !== undefined && isUsable(found) && found.authConfig === input.auth && found.toolkit === input.binding.toolkit) {
    return undefined;
  }
  const notOurs = found === undefined ? { notOurs: true as const } : {};
  return { ok: false, code: found?.status === "FAILED" ? "consent_failed" : "account_unknown", ...notOurs };
}

/**
 * Checks a flow's account with Composio, never trusting the callback (rule 74): `failed` from the callback is `consent_failed`; otherwise the
 * callback's account must be the one the link made, Composio must list it under the person's user, `ACTIVE`, on the flow's auth config and
 * the binding's toolkit, or `account_unknown`. Then the provider names the account, through the proxy, as the binding's identity says.
 */
export async function verifyAccount(client: ComposioAccounts, input: ToVerify, signal: AbortSignal): Promise<Verified> {
  if (input.status === "failed") {
    return { ok: false, code: "consent_failed" };
  }
  if (input.returned !== input.account) {
    return { ok: false, code: "account_unknown" };
  }
  // The person came back from the provider's page having consented: a grant stands at the provider unless Composio says its account is not usable.
  const keep = (verified: Verified): Verified => (verified.ok ? verified : { ...verified, held: true });
  try {
    const listed = await client.list({ user: input.user, accounts: [input.account] }, signal);
    const found = listed.find((state) => state.id === input.account);
    const refused = refusal(found, input);
    if (refused !== undefined) {
      return refused;
    }
    const account = { account: input.account, user: input.user, auth: input.auth };
    const named = await identityOf(client, input, account, signal);
    if (named === undefined) {
      return keep({ ok: false, code: "account_unknown" });
    }
    return keep(verdictOn(await checkGrant(client, { ...input, account }, signal), named));
  } catch (error) {
    if (error instanceof CallFailure) {
      return keep({ ok: false, code: error.code === "limit_reached" ? "limit_reached" : "unavailable" });
    }
    throw error;
  }
}

/**
 * What a grant check makes of a flow's account: refused when the grant is a bot's (`grant_beyond`, with who it is of, where the provider said), or when the provider
 * did not say it is a person's grant (`account_unknown`); otherwise sealed, a grant wider than the level included (`wider`). Where the provider names who the grant is of, that is the subject, so the same person and workspace
 * connecting again at another level is the same account (its earlier grant goes); a connector's tools binding has only Composio's account id, new at each connect.
 */
function verdictOn(checked: Checked | undefined, named: { readonly subject: string; readonly label: string }): Verified {
  if (checked?.grant === "bot") {
    return { ok: false, code: "grant_beyond", ...(checked.subject === undefined ? {} : { subject: checked.subject }) };
  }
  if (checked !== undefined && checked.grant !== "within" && checked.grant !== "wide") {
    // An answer that states no scopes may still say whose grant it is: the evidence of the flow is then that subject's.
    return { ok: false, code: "account_unknown", ...(checked.subject === undefined ? {} : { subject: checked.subject }) };
  }
  return { ok: true, ...named, subject: checked?.subject ?? named.subject, ...(checked?.grant === "wide" ? { wider: true as const } : {}) };
}

/**
 * The account's grant read from the provider and held to the level's table (connectors rule 71, amended in 1.31), for a connector whose levels are held to
 * one: one request through the proxy, its answer judged by `judgeGrant`. `undefined` for a connector with no probe, whose grant is not checked. A request
 * Composio or the provider does not answer is a throw (`CallFailure`), never `within`.
 */
export async function checkGrant(
  client: ComposioAccounts,
  input: {
    readonly connector: string;
    readonly level: PermissionLevel;
    readonly account: ComposioAccount;
    readonly binding: ComposioBinding;
    readonly connection: string;
  },
  signal: AbortSignal,
): Promise<Checked | undefined> {
  const probe = grantProbe(input.connector);
  if (probe === undefined) {
    return undefined;
  }
  const answer = await client.identify(
    {
      account: input.account,
      connection: input.connection,
      toolkit: input.binding.toolkit,
      version: input.binding.version,
      method: "GET",
      url: probe.url,
      headers: { accept: "application/json" },
    },
    signal,
  );
  return { grant: judgeGrant(input.connector, input.level, answer), subject: probeSubject(input.connector, answer) };
}

/**
 * Whether a grant check that threw was an ask the provider or Composio failed to answer (a miss), and not one Sylo's own cap kept from leaving: a refusal by the
 * person's minute of requests to Composio asked nothing, so it says nothing about whether the grant can be asked about.
 */
export function wasAsked(failure: CallFailure): boolean {
  return failure.limit === undefined;
}

/** What a grant check found, and who the provider says the grant is of (undefined when its answer did not say). */
export interface Checked {
  readonly grant: GrantCheck;
  readonly subject: string | undefined;
}

/** An account Composio can call through now. */
export function isUsable(state: ComposioAccountState): boolean {
  return state.status === "ACTIVE" && !state.disabled && !state.configDisabled;
}

/**
 * The account's subject and label (rule 74): through the proxy, the binding's identity request, its JSON answer's two members, each text (a
 * subject may be a number) within the record's limits. A binding on tools has no request of its own: the account's id at Composio is its
 * subject and the connector's own name its label, so the same account connected again is a new connection.
 */
async function identityOf(
  client: ComposioAccounts,
  input: ToVerify,
  account: ComposioAccount,
  signal: AbortSignal,
): Promise<{ readonly subject: string; readonly label: string } | undefined> {
  const { binding, connection } = input;
  const { via } = binding;
  if (via.kind !== "proxy") {
    return { subject: account.account, label: input.name };
  }
  const answer = await client.identify(
    { account, connection, toolkit: binding.toolkit, version: binding.version, method: "GET", url: via.identity.url, headers: { accept: "application/json" } },
    signal,
  );
  if (answer.status !== 200 || answer.truncated) {
    return undefined;
  }
  const json = parseObject(answer.text);
  const subject = json === undefined ? undefined : textOf(json[via.identity.subject]);
  const label = json === undefined ? undefined : textOf(json[via.identity.label]);
  return subject === undefined || label === undefined ? undefined : { subject, label };
}

/** What the reconcile found (rule 78): connections whose grant ended or went, and accounts nothing of ours names. */
export interface Reconciled {
  readonly lapsed: readonly string[];
  readonly orphans: readonly string[];
}

/**
 * Compares the person's accounts at Composio with their records and the flows under way (rule 78): a record whose account isn't listed, or is
 * listed with an ended status, lapses; a listed account no record and no live flow names, stuck at `INITIATED` or connected and abandoned, is
 * an orphan, deleted without revoking, as revoking one grant of an OAuth client can end the person's others.
 */
export function reconcile(
  listed: readonly ComposioAccountState[],
  records: readonly { readonly connection: string; readonly account: string; readonly lapsed: boolean }[],
  flows: readonly string[],
): Reconciled {
  const byId = new Map(listed.map((state) => [state.id, state]));
  const named = new Set([...records.map((record) => record.account), ...flows]);
  const lapsed = records.filter((record) => {
    const state = byId.get(record.account);
    return !record.lapsed && (state === undefined || hasEnded(state.status) || state.disabled || state.configDisabled);
  });
  return { lapsed: lapsed.map((record) => record.connection), orphans: listed.filter((state) => !named.has(state.id)).map((state) => state.id) };
}

/**
 * Deletes every account of the person's at Composio before their Sylo is wiped (rule 80): the ones waiting for deletion, then every account
 * Composio lists under their user, revoked at the provider, until a list comes back empty. Composio out of reach, or no adapter while there is
 * something to delete, throws, so the purge answers `unavailable` and the backend asks again.
 */
export async function purgeAccounts(
  client: ComposioAccounts | undefined,
  user: string | undefined,
  waiting: readonly { readonly account: string }[],
  signal: AbortSignal,
): Promise<number> {
  if (user === undefined && waiting.length === 0) {
    return 0;
  }
  if (client === undefined) {
    throw new CallFailure("unavailable", { unsent: true });
  }
  let deleted = 0;
  for (const { account } of waiting) {
    await client.delete(account, { revoke: true }, signal);
    deleted += 1;
  }
  if (user === undefined) {
    return deleted;
  }
  for (let round = 0; round < 3; round += 1) {
    const listed = await client.list({ user }, signal);
    if (listed.length === 0) {
      return deleted;
    }
    for (const state of listed) {
      await client.delete(state.id, { revoke: true }, signal);
      deleted += 1;
    }
  }
  throw new CallFailure("unavailable");
}

function parseObject(text: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const json: unknown = JSON.parse(text);
    return typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Readonly<Record<string, unknown>>) : undefined;
  } catch {
    return undefined;
  }
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  return typeof value === "string" && value !== "" ? value : undefined;
}
