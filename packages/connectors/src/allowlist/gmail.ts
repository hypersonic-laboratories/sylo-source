// Gmail's connector entry (connectors spec, rules 28 and 50): our own Google client, and Composio's managed Gmail app through the proxy. Both
// serve `sylo mail` with the same Gmail client in packages/cli; which one new connections use is the edge's `CONNECTOR_GMAIL`.
import { idTokenAccount } from "../account.ts";
import type { ExchangeAnswer, ProviderDefinition } from "../definition.ts";
import type { ConnectorEntry } from "../entry.ts";

const GOOGLE_READ = ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/gmail.readonly"] as const;
const GOOGLE_DRAFT = [...GOOGLE_READ, "https://www.googleapis.com/auth/gmail.compose"] as const;
const GOOGLE_ACT = [...GOOGLE_DRAFT, "https://www.googleapis.com/auth/gmail.send"] as const;

/**
 * Gmail (rule 28): a Google OAuth client of type "Web application" per environment, confidential, with PKCE. Google answers the short `email`
 * scope in its long form, which is why the definition asks for that form; `access_type=offline` and `prompt=consent` make every consent
 * answer a refresh token. It is one of the Google family (rule 97): every Google connector shares the one client, and Google ends a grant for all
 * of them at once. At `draft`, `gmail.compose` would let a client send too: the handlers refuse a send below `act`.
 */
export const GMAIL: ProviderDefinition = Object.freeze({
  id: "gmail",
  name: "Gmail",
  namespaces: ["mail"],
  client: "confidential",
  pkce: true,
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  scopes: { read: GOOGLE_READ, draft: GOOGLE_DRAFT, act: GOOGLE_ACT },
  params: [
    ["access_type", "offline"],
    ["prompt", "consent"],
  ],
  refresh: "standard",
  api: ["https://gmail.googleapis.com"],
  family: "google",
  account: async (answer: ExchangeAnswer) => idTokenAccount(answer),
} as const);

/**
 * Gmail's entry: native, and Composio's managed app at a pinned toolkit version (rule 50). The profile names the account by its address
 * alone, so a Composio connection's subject is the address where a native one's is the ID token's `sub`.
 */
export const GMAIL_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "gmail",
  name: "Gmail",
  serves: ["mail"],
  native: GMAIL,
  composio: {
    toolkit: "gmail",
    version: "20261018_00",
    auth: "managed",
    levels: ["read", "draft", "act"],
    via: {
      kind: "proxy",
      api: ["https://gmail.googleapis.com"],
      identity: { url: "https://gmail.googleapis.com/gmail/v1/users/me/profile", subject: "emailAddress", label: "emailAddress" },
    },
  },
} as const);
