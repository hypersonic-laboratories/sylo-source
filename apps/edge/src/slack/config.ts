// The Slack gateway's switch and secrets at the edge. Every `/slack/` route answers 404, as a path that was never there, until the app's secrets are
// set in a shape the gateway can use (docs: the Slack gateway's "Creating the app" order: the routes exist first, so Slack can verify the events URL
// once the app, and with it the signing secret, exists). None of these reaches a model, a device, a log or a Durable Object's storage.

import { decodeBase64url } from "@sylo/protocol/base64url";

/** The edge's bindings for the Slack gateway; all Worker secrets, set outside the repo. */
export interface SlackEnv {
  /** The app's signing secret, which every event Slack posts to `/slack/events` is signed with. */
  readonly SLACK_SIGNING_SECRET?: string;
  /** The app's id (`A...`), which every event of ours names as `api_app_id`: an event for another app is refused. */
  readonly SLACK_APP_ID?: string;
  /** The app's OAuth client id and secret, for "Add to Slack" (`/slack/install`, `/slack/oauth/callback`). */
  readonly SLACK_CLIENT_ID?: string;
  readonly SLACK_CLIENT_SECRET?: string;
  /** The key a workspace's bot token is sealed under at rest: base64url of 32 bytes. Held by the edge alone. */
  readonly SLACK_TOKEN_KEY?: string;
  /** The gateway's own service key for the backend (`<name>:<base64url of the 32-byte private key>`): the class that reaches the Slack routes and no other. */
  readonly SLACK_SERVICE_KEY?: string;
}

export const SLACK_PATHS = Object.freeze({
  events: "/slack/events",
  install: "/slack/install",
  oauthCallback: "/slack/oauth/callback",
  linkStart: "/slack/link/start",
  linkCallback: "/slack/link/callback",
});

export interface SlackConfig {
  readonly signingSecret: string;
  readonly appId: string;
}

const SECRET = /^[\x21-\x7e]{16,128}$/u;
const APP_ID = /^A[A-Z0-9]{2,20}$/u;

/** The gateway's configuration, or undefined while the app's secrets are missing or malformed: then every `/slack/` path is not there. */
export function readSlackConfig(env: SlackEnv): SlackConfig | undefined {
  const { SLACK_SIGNING_SECRET: signingSecret, SLACK_APP_ID: appId } = env;
  if (signingSecret === undefined || appId === undefined || !SECRET.test(signingSecret) || !APP_ID.test(appId)) {
    return undefined;
  }
  return { signingSecret, appId };
}

export interface InstallConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** The raw 32 bytes of `SLACK_TOKEN_KEY`. */
  readonly tokenKey: Uint8Array;
}

const CLIENT_ID = /^[0-9]{6,20}\.[0-9]{6,20}$/u;

/** The install flow's configuration, or undefined while any of its three secrets is missing or malformed: then `/slack/install` and its callback are not there. */
export function readInstallConfig(env: SlackEnv): InstallConfig | undefined {
  const { SLACK_CLIENT_ID: clientId, SLACK_CLIENT_SECRET: clientSecret, SLACK_TOKEN_KEY: key } = env;
  if (clientId === undefined || clientSecret === undefined || key === undefined || !CLIENT_ID.test(clientId) || !SECRET.test(clientSecret)) {
    return undefined;
  }
  const tokenKey = decodeBase64url(key);
  return tokenKey?.length === 32 ? { clientId, clientSecret, tokenKey } : undefined;
}
