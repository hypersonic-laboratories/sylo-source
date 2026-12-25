// The lab device in use: its file opened in a crypto core of its own, the account's chain read from the backend with the session pairing gave it and
// checked against the pin the device kept (a chain the backend rolled back or forked is refused), and the device still listed in the last head.
// A device the person removed from their device list is not listed, and its session is ended: both are said plainly and nothing is signed.
import { type BundleChain, SyloCrypto } from "@sylo/crypto";
import { authPaths, tokenSchema } from "@sylo/protocol/api/auth";
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SessionSigner } from "@sylo/protocol/client/session";
import { loadCore } from "./core-module.ts";
import type { Credentials } from "./credentials.ts";
import { SigningDevice, unlockLog } from "./device.ts";
import { LabBackend, LabError } from "./lab-backend.ts";
import { lists } from "./lab-join.ts";
import { type LabRecord, readLab, writeLab } from "./lab-store.ts";
import { deploymentOf, type Environment } from "./options.ts";
import { diskFiles, type Files, SignInError } from "./sign-in.ts";

const RENEW_BEFORE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface OpenInput {
  readonly home: string;
  readonly env: Environment;
  /** The edge's http origin, for the backend client (its place route is not used here). */
  readonly edge: string;
  readonly files?: Files;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export interface LabDevice {
  readonly record: LabRecord;
  readonly credentials: Credentials;
  /** The device is dropped from the core's memory; call it when done. */
  close(): void;
}

/** The lab session's tokens: the saved secret renews them, and a secret the backend refuses is a session that ended (the device was removed). */
class LabSession {
  readonly #api: string;
  readonly #secret: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #current: { readonly edgeToken: string; readonly backendToken: string; readonly expires: number } | undefined;

  constructor(api: string, secret: string, fetchFn: typeof fetch, now: () => number) {
    this.#api = api;
    this.#secret = secret;
    this.#fetch = fetchFn;
    this.#now = now;
  }

  async token(): Promise<{ readonly edgeToken: string; readonly backendToken: string; readonly expires: number }> {
    const current = this.#current;
    if (current !== undefined && current.expires - RENEW_BEFORE_MS > this.#now()) {
      return current;
    }
    let response: Response;
    try {
      response = await this.#fetch(new URL(authPaths.token, this.#api), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session: this.#secret }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SignInError(`couldn't reach the backend at ${new URL(this.#api).host}`, { cause: error });
    }
    if (response.status === 401) {
      throw new SignInError(
        "the backend refuses this lab device's session: it was removed from the device list (or signed out). Join again with: pnpm chat lab join",
      );
    }
    const parsed = tokenSchema.safeParse(await response.json().catch(() => undefined));
    if (response.status !== 200 || !parsed.success) {
      throw new SignInError(`${new URL(this.#api).host} didn't renew the lab session: HTTP ${response.status}`);
    }
    this.#current = { edgeToken: parsed.data.edgeToken, backendToken: parsed.data.backendToken, expires: parsed.data.expires };
    return this.#current;
  }
}

/** The account's chain as the backend serves it, checked against the pin the device kept, with the device still listed in its last head. */
async function verifiedChain(
  crypto: SyloCrypto,
  backend: LabBackend,
  token: string,
  record: LabRecord,
): Promise<{ readonly chain: BundleChain; readonly seq: number; readonly head: Uint8Array }> {
  const heads = await backend.chain(token).catch((error: unknown) => {
    throw error instanceof LabError ? new SignInError(`couldn't read the account's chain: ${error.code}`, { cause: error }) : error;
  });
  const account = decodeBase64url(record.account);
  const pinHead = decodeBase64url(record.pin.head);
  const id = decodeBase64url(record.device);
  if (account === undefined || pinHead === undefined || id === undefined) {
    throw new SignInError("the lab device's file is damaged; join again with: pnpm chat lab join");
  }
  if (record.pending === true && !lists(crypto, heads[heads.length - 1] ?? new Uint8Array(), id)) {
    throw new SignInError(
      "the join of this lab device didn't finish: it is not on the account's device list. Run: pnpm chat lab forget, then join again (if your phone lists it, remove it there first)",
    );
  }
  const opened = crypto.openChain({ heads, pinned: { account, seq: record.pin.seq, head: pinHead } });
  if (!opened.ok) {
    throw new SignInError(`the account's chain doesn't verify against what this device last saw (${opened.code}); nothing was signed`);
  }
  if (!lists(crypto, heads[heads.length - 1] ?? new Uint8Array(), id)) {
    opened.chain.drop();
    throw new SignInError("this lab device is no longer on the account's device list: it was removed. Join again with: pnpm chat lab join");
  }
  const last = opened.chain.last();
  return { chain: opened.chain, seq: last.seq, head: last.head };
}

/**
 * Keeps the pin the chain just verified, and finishes a join that was cut short (the device is listed, so it is not pending any more). The record is
 * read again first, so a command running at the same time that already moved the pin further is never set back (the pin only moves forward).
 */
function keepPin(files: Files, home: string, env: Environment, read: LabRecord, verified: { readonly seq: number; readonly head: Uint8Array }): void {
  const now = readLab(files, home, env) ?? read;
  if (verified.seq <= now.pin.seq && now.pending !== true) {
    return;
  }
  const { pending: _pending, ...settled } = now;
  const pin = verified.seq > now.pin.seq ? { seq: verified.seq, head: encodeBase64url(verified.head) } : now.pin;
  writeLab(files, home, { ...settled, pin });
}

/** Opens the lab device saved for `env`; rejects with `SignInError` and words the person can act on. */
export async function openLab(input: OpenInput): Promise<LabDevice> {
  const files = input.files ?? diskFiles;
  const record = readLab(files, input.home, input.env);
  if (record === undefined) {
    throw new SignInError(`this computer has no lab device for ${input.env}: join one with: pnpm chat lab join --env ${input.env}`);
  }
  const fetchFn = input.fetch ?? fetch;
  const session = new LabSession(record.api, record.session, fetchFn, input.now ?? Date.now);
  const backend = new LabBackend({ api: record.api, edge: input.edge, fetch: fetchFn });
  const crypto = SyloCrypto.instantiate(await loadCore(), { environment: deploymentOf(input.env) });
  try {
    const file = decodeBase64url(record.file);
    const imported = file === undefined ? undefined : crypto.importDevDevice(file);
    if (imported === undefined || !imported.ok) {
      throw new SignInError("the lab device's file doesn't open; join again with: pnpm chat lab join");
    }
    const verified = await verifiedChain(crypto, backend, (await session.token()).backendToken, record);
    keepPin(files, input.home, input.env, record, verified);
    const signing = new SigningDevice({
      crypto,
      device: imported.device,
      chain: verified.chain,
      ...(input.now === undefined ? {} : { now: input.now }),
      log: unlockLog({ api: record.api, backendToken: async () => (await session.token()).backendToken, fetch: fetchFn }),
    });
    const user = parseSessionToken((await session.token()).edgeToken);
    const credentials: Credentials = {
      source: `the lab device "${record.label}" on ${new URL(record.api).host}`,
      userId: user.ok ? user.claims.sub : undefined,
      isRemovable: true,
      token: async () => (await session.token()).edgeToken,
      signer: (): Promise<SessionSigner> => Promise.resolve(signing),
    };
    return { record, credentials, close: () => crypto.dropAll() };
  } catch (error) {
    crypto.dropAll();
    throw error;
  }
}
