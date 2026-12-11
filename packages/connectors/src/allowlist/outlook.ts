// Outlook's connector entry (connectors spec, rules 68 and 103): our own Microsoft client, and Composio's managed Outlook app through the proxy,
// one connection serving both `sylo mail` and `sylo calendar` with the Microsoft Graph clients in packages/cli. Which one new connections use is
// the edge's `CONNECTOR_OUTLOOK`.
import { graphMeAccount } from "../account.ts";
import type { ApiCall, ExchangeAnswer, ProviderDefinition } from "../definition.ts";
import type { ConnectorEntry } from "../entry.ts";

/**
 * Outlook (rule 103): a Microsoft Entra app registration for any work or school account and personal accounts (the `common` tenant),
 * confidential, with PKCE. Graph has no scope that drafts without reading the whole mailbox, so `draft` asks `Mail.ReadWrite`, which Sylo's
 * handlers hold to drafts; `act` adds `Mail.Send` and `Calendars.ReadWrite`. A refresh token is replaced at every renewal, and the old one stays
 * good, so a renewal whose answer was lost may go again with it (rule 100). Microsoft answers scopes in its own spelling, without
 * `offline_access`, and has no revocation endpoint: the person removes the app in their Microsoft account, which the app says (rule 27).
 * The account is Graph's `/me`, named as Composio's connection is.
 */
export const OUTLOOK: ProviderDefinition = Object.freeze({
  id: "outlook",
  name: "Outlook",
  namespaces: ["mail", "calendar"],
  client: "confidential",
  pkce: true,
  authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  scopes: {
    read: ["openid", "email", "offline_access", "User.Read", "Mail.Read", "Calendars.Read"],
    draft: ["openid", "email", "offline_access", "User.Read", "Mail.Read", "Calendars.Read", "Mail.ReadWrite"],
    act: ["openid", "email", "offline_access", "User.Read", "Mail.Read", "Calendars.Read", "Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"],
  },
  refresh: "rotating",
  refreshGraceMs: 60_000,
  granted: { prefix: "https://graph.microsoft.com/", ignoreCase: true, implied: ["offline_access", "openid", "email"] },
  deadGrant: { statuses: [400], errors: ["invalid_grant", "interaction_required", "consent_required"] },
  api: ["https://graph.microsoft.com"],
  account: async (_answer: ExchangeAnswer, api: ApiCall) => graphMeAccount(api),
} as const);

/**
 * Graph's `/me` names the account: `id` is stable, and `userPrincipalName` is the sign-in address, which a personal account always has where
 * `mail` may be empty.
 */
export const OUTLOOK_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "outlook",
  name: "Outlook",
  serves: ["mail", "calendar"],
  native: OUTLOOK,
  composio: {
    toolkit: "outlook",
    version: "20261022_00",
    auth: "managed",
    levels: ["read", "draft", "act"],
    via: {
      kind: "proxy",
      api: ["https://graph.microsoft.com"],
      identity: { url: "https://graph.microsoft.com/v1.0/me", subject: "id", label: "userPrincipalName" },
    },
  },
} as const);
