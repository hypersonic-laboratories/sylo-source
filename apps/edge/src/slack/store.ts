// The install store over the backend (docs/specs/backend-api/v1.md, rules 216 to 218): the Slack gateway's own service key, a class of its own that
// reaches the Slack routes and no other, signs every call, naming no account. The key is the Worker secret SLACK_SERVICE_KEY, never the edge's
// EDGE_SERVICE_KEY: the edge's key cannot make these calls, and this one can make no other. Slice 3's link routes go through the same client.

import type { CompiledModule } from "@sylo/crypto";
import { SLACK_ACCOUNT } from "@sylo/protocol/api/routes";
import { BackendClient } from "../backend.ts";
import { cryptoEnvironment, readDeployment, type SigningEnv } from "../env.ts";
import { coreSigner, readServiceKey } from "../service-key.ts";
import { backendFetchFor, serverIdentityFor } from "../services/choose.ts";
import { type InstanceFor, instanceOptions, ServerIdentityMissing } from "../services/services.ts";
import type { StandaloneEnv } from "../services/standalone.ts";
import type { InstallRow, InstallStore } from "./installs.ts";

/** The Worker variables the store reads. */
export interface SlackBackendEnv
  extends SigningEnv,
    Pick<StandaloneEnv, "BACKEND" | "SERVER_KEY" | "SERVER_KEY_ID" | "SERVER_ORIGIN" | "SIGN_IN_CODE" | "SYLO_RELEASE"> {
  readonly SYLO_ENV?: string | undefined;
  readonly BACKEND_URL?: string | undefined;
  readonly SLACK_SERVICE_KEY?: string | undefined;
}

const encoder = new TextEncoder();

/** The gateway's calls to the backend: one signed request each, naming no account. */
export class SlackBackend {
  readonly #client: BackendClient;

  constructor(client: BackendClient) {
    this.#client = client;
  }

  /** The backend's JSON answer to a Slack route; anything but 200 is an error, with no body in its message. */
  async call(method: string, target: string, body?: unknown): Promise<Record<string, unknown>> {
    const response = await this.#client.send(
      method,
      target,
      body === undefined ? {} : { body: encoder.encode(JSON.stringify(body)), headers: { "content-type": "application/json" } },
    );
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`the backend answered ${response.status} to a Slack route`);
    }
    const answer: unknown = await response.json();
    if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
      throw new Error("the backend's answer to a Slack route was not an object");
    }
    return answer as Record<string, unknown>;
  }
}

/** The gateway's backend client, or undefined while the backend, the environment or the gateway's key is missing: then the install routes are not there. */
export function slackBackend(env: SlackBackendEnv, module: CompiledModule, send?: typeof fetch): SlackBackend | undefined {
  const key = readServiceKey(env.SLACK_SERVICE_KEY);
  const deployment = readDeployment(env.SYLO_ENV);
  const environment = cryptoEnvironment(deployment, env);
  if (key === undefined || environment === undefined || deployment === "home" || env.BACKEND_URL === undefined || env.BACKEND_URL === "") {
    return undefined;
  }
  const instance = slackInstance(environment, env);
  if (instance === undefined) {
    return undefined;
  }
  const signer = coreSigner(module, { ...instance, name: key.name, seed: key.seed });
  // The place's own way to its backend, as every account's client takes (on a standalone server, its `BACKEND` binding), unless a test hands one.
  const way = send ?? backendFetchFor(env);
  return new SlackBackend(new BackendClient({ url: env.BACKEND_URL, account: SLACK_ACCOUNT, signer, ...(way === undefined ? {} : { fetch: way }) }));
}

/** The gateway's crypto instance's options, with the server where the place has one; none where its identity is missing, so no request is signed. */
function slackInstance(environment: InstanceFor["environment"], env: SlackBackendEnv): InstanceFor | undefined {
  try {
    return instanceOptions(environment, { serverIdentity: serverIdentityFor(env) });
  } catch (error) {
    if (error instanceof ServerIdentityMissing) {
      return undefined;
    }
    throw error;
  }
}

const teamPath = (teamId: string) => `/v1/slack/installs/${teamId}`;
const statePath = (hash: string) => `/v1/slack/states/${hash}`;

function rowOf(teamId: string, install: unknown): InstallRow | undefined {
  if (typeof install !== "object" || install === null) {
    return undefined;
  }
  const {
    team_name: teamName,
    app_id: appId,
    bot_user_id: botUserId,
    bot_token_ct: botTokenCt,
    scopes,
    installed_at: installedAt,
  } = install as Record<string, unknown>;
  if (
    typeof teamName !== "string" ||
    typeof appId !== "string" ||
    typeof botUserId !== "string" ||
    typeof botTokenCt !== "string" ||
    !Array.isArray(scopes) ||
    typeof installedAt !== "number"
  ) {
    return undefined;
  }
  // The row is the one asked for, under the team id the edge asked with: never one the backend names.
  return { teamId, teamName, appId, botUserId, botTokenCt, scopes: scopes.map(String), installedAt };
}

/** The `InstallStore` over the backend's Slack routes. */
export function backendInstallStore(backend: SlackBackend): InstallStore {
  return {
    async get(teamId) {
      return rowOf(teamId, (await backend.call("GET", teamPath(teamId))).install);
    },
    async put(row) {
      await backend.call("PUT", teamPath(row.teamId), {
        team_name: row.teamName,
        app_id: row.appId,
        bot_user_id: row.botUserId,
        bot_token_ct: row.botTokenCt,
        scopes: row.scopes,
      });
    },
    async remove(teamId) {
      await backend.call("DELETE", teamPath(teamId));
    },
    async issueState(hash, expiresAt) {
      await backend.call("PUT", statePath(hash), { expires_at: expiresAt });
    },
    async takeState(hash) {
      return (await backend.call("POST", `${statePath(hash)}/take`)).taken === true;
    },
  };
}
