// Which credential the terminal client connects with: a session token from dev sign-in where a backend signs people in (staging, or any
// environment given a backend's address), or a dev token where none does (local). Staging's backend has only the address
// Railway generated, which the repository doesn't hold, so it comes from --api or SYLO_API_URL.

import { decodeBase64url } from "@sylo/protocol/base64url";
import type { SessionSigner } from "@sylo/protocol/client/session";
import { type KeySetRead, newest, readKeySet, readKeySetText } from "@sylo/protocol/keyrelease/key-set";
import { type Approver, DevApprover } from "./approver.ts";
import { DEV_ENV_FILE, devEnvApi, devEnvKeySet } from "./dev-env.ts";
import { loadSigningDevice, type SigningDevice, unlockLog } from "./device.ts";
import { deviceIdentity, enroll, GenesisRefused } from "./enroll.ts";
import { apiUrl, type Environment, UsageError } from "./options.ts";
import { API_ENV, DevSession, SignInError } from "./sign-in.ts";
import { DevStillOpener, type StillOpener } from "./stills.ts";
import { loadToken } from "./tokens.ts";

export interface Credentials {
  /** Where the token comes from, for messages; never the token. */
  readonly source: string;
  /** The user it signs in, when that's known. */
  readonly userId: string | undefined;
  /** Present and true for the lab device's, which a person can remove from their device list. */
  readonly isRemovable?: true;
  /** A token to connect with now. A session token is renewed as it nears its end. */
  token(): Promise<string>;
  /**
   * The dev device that signs sessions for the user's sealed Sylo, which writes each to their Unlock Log; none for a dev token's plaintext one.
   * Asked once the first token is had, so the device has enrolled.
   */
  signer?(): Promise<SessionSigner>;
  /**
   * What signs approvals of the cards your Sylo opens: the dev device a dev user's own account started from, which production refuses. A lab
   * device joined to a person's account never has one, and a dev token's plaintext Sylo opens no approval cards.
   */
  approver?(): Promise<Approver>;
  /** What opens your Sylo's page stills of its browser tasks: the same dev device, which only a dev user's own account has. */
  stills?(): Promise<StillOpener>;
}

export interface CredentialsInput {
  readonly home: string;
  readonly env: Environment;
  readonly user: string;
  /** `--api`: the backend to sign in at. */
  readonly api: string | undefined;
  readonly environ: Readonly<Record<string, string | undefined>>;
}

/** The backend to sign in at: `--api`, then `SYLO_API_URL`; none means dev tokens, which staging no longer takes. */
export function apiFor(input: Pick<CredentialsInput, "env" | "api" | "environ"> & { readonly home?: string }): string | undefined {
  const fromEnv = input.environ[API_ENV];
  if (input.api === undefined && (fromEnv === undefined || fromEnv === "") && input.env === "dev" && input.home !== undefined) {
    return devEnvApi(input.home);
  }
  if (input.api !== undefined || fromEnv === undefined || fromEnv === "") {
    return input.api;
  }
  try {
    return apiUrl(fromEnv, API_ENV);
  } catch (error) {
    throw new SignInError(error instanceof UsageError ? error.message : `${API_ENV} isn't a backend's address`, { cause: error });
  }
}

/**
 * On a server of a person's own, the key id of its identity key (base64url, 32 bytes: what a server proof names), which the dev device's every head
 * then names (crypto objects spec, rule 367). Unset for Sylo's own deployments.
 */
export const SERVER_SETTING = "SYLO_CHAT_SERVER";

/** The server `SERVER_SETTING` names, or none; anything but a key id's 32 bytes refuses, as a device would make an account under nothing. */
export function serverOf(environ: Readonly<Record<string, string | undefined>>): Uint8Array | undefined {
  const text = environ[SERVER_SETTING];
  if (text === undefined || text === "") {
    return undefined;
  }
  const server = decodeBase64url(text);
  if (server?.length !== 32) {
    throw new SignInError(`${SERVER_SETTING} is a server's key id: 32 bytes in base64url`);
  }
  return server;
}

/** Set to `1` in the environment, the client signs in as this computer's lab device (a person's own account) instead of a dev user. */
export const LAB_DEVICE_SETTING = "SYLO_CHAT_LAB_DEVICE";

/**
 * The key-release Worker's newest recipient for this client's environment (key release spec, rules 4 and 5): staging's is compiled in, the dev
 * environment's is the owner's, kept in `~/.sylo/dev-env.json`, and a local stack's is `KEYRELEASE_KEY_SET`. None puts no deposit, as a build with no set.
 */
function depositRecipient(input: Pick<CredentialsInput, "env" | "home" | "environ">): Uint8Array | undefined {
  try {
    const devText = input.env === "dev" ? devEnvKeySet(input.home) : undefined;
    let read: KeySetRead | undefined;
    if (input.env === "dev") {
      read = devText === undefined ? undefined : readKeySetText(devText, "staging");
    } else {
      read = readKeySet(input.env, input.env === "local" ? input.environ.KEYRELEASE_KEY_SET : undefined);
    }
    return read?.ok === true && read.set !== undefined ? newest(read.set).recipient : undefined;
  } catch {
    return undefined;
  }
}

export function credentialsFor(input: CredentialsInput): Credentials {
  const api = apiFor(input);
  if (api === undefined && input.env === "staging") {
    throw new SignInError(`staging signs in at its backend: give its address with --api or ${API_ENV} (GitHub's STAGING_API_URL variable holds it)`);
  }
  if (api === undefined && input.env === "dev") {
    throw new SignInError(
      `dev signs in at its backend: give its address with --api or ${API_ENV}, or run pnpm dev:deploy once, which keeps it in ${DEV_ENV_FILE}`,
    );
  }
  if (api === undefined) {
    const devToken = loadToken(input);
    return { source: devToken.source, userId: devToken.userId, token: () => Promise.resolve(devToken.token) };
  }
  const server = serverOf(input.environ);
  const device = { home: input.home, env: input.env, user: input.user, ...(server === undefined ? {} : { server }) };
  // The sign-in names this terminal's identity key, so the account can start only from this terminal's genesis.
  const session = new DevSession({ ...device, api, identity: () => deviceIdentity(device) });
  // One device for the sessions it signs and the approvals, loaded once it is asked for (after the first token has enrolled it); a load
  // that failed is tried again at the next ask.
  let loaded: Promise<SigningDevice> | undefined;
  const signing = (): Promise<SigningDevice> => {
    loaded ??= loadSigningDevice(device, unlockLog({ api, backendToken: async () => (await session.token()).backendToken })).catch((error: unknown) => {
      loaded = undefined;
      throw error;
    });
    return loaded;
  };
  return {
    source: session.source,
    userId: input.user,
    signer: signing,
    approver: async () =>
      new DevApprover(await signing(), Date.now, { api, backendToken: async () => (await session.token()).backendToken, recipient: depositRecipient(input) }),
    stills: async () => new DevStillOpener(await signing()),
    // The edge token, the one the connection offers; the backend token goes to the backend alone.
    async token() {
      const current = await session.token();
      if (current.account !== undefined) {
        return current.edgeToken;
      }
      // No account, so no Sylo to reach yet: this terminal becomes the account's first device. A session signed in under another identity
      // (this device's file lost or replaced) can't start the account: it signs in again, naming this one, once.
      try {
        await enroll({ ...device, api, token: current.backendToken });
      } catch (error) {
        if (!(error instanceof GenesisRefused && error.detail === "key_mismatch")) {
          throw error;
        }
        const fresh = await session.signInAgain();
        await enroll({ ...device, api, token: fresh.backendToken });
      }
      const renewed = await session.renewed();
      if (renewed.account === undefined) {
        throw new SignInError(`${new URL(api).host} still gives ${input.user} no account after enrolling`);
      }
      return renewed.edgeToken;
    },
  };
}
