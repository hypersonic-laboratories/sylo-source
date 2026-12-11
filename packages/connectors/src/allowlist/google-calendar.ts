// Google Calendar's connector entry (connectors spec, rules 67 and 102): our own Google client, and Composio's managed Google Calendar app
// through the proxy. Both serve `sylo calendar` with the Google Calendar client in packages/cli; which one new connections use is the edge's
// `CONNECTOR_GOOGLE_CALENDAR`.
import { idTokenEmailAccount } from "../account.ts";
import type { ExchangeAnswer, ProviderDefinition } from "../definition.ts";
import type { ConnectorEntry } from "../entry.ts";

const GOOGLE_READ = ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/calendar.events.readonly"] as const;
const GOOGLE_ACT = [...GOOGLE_READ, "https://www.googleapis.com/auth/calendar.events"] as const;

/**
 * Google Calendar (rule 102): the Google family's client (rule 97), confidential, with PKCE, as Gmail's. The client reads and writes events of
 * the primary calendar alone, so the events scopes (sensitive, not restricted) are the narrowest that serve it; there is no `draft` level, as
 * every write to a calendar is an `act` (an event can invite people). The account is named by the address, as Composio's connection is, so
 * connecting again with our own client replaces it.
 */
export const GOOGLE_CALENDAR: ProviderDefinition = Object.freeze({
  id: "google-calendar",
  name: "Google Calendar",
  namespaces: ["calendar"],
  client: "confidential",
  pkce: true,
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  scopes: { read: GOOGLE_READ, act: GOOGLE_ACT },
  params: [
    ["access_type", "offline"],
    ["prompt", "consent"],
  ],
  refresh: "standard",
  api: ["https://www.googleapis.com"],
  family: "google",
  account: async (answer: ExchangeAnswer) => idTokenEmailAccount(answer),
} as const);

/**
 * The person's primary calendar names the account on Composio: its id is the Google account's address. Calendar API v3 is served from Google's
 * shared `www.googleapis.com`, so the grant's scopes, not the origin, keep a call to the calendar.
 */
export const GOOGLE_CALENDAR_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "google-calendar",
  name: "Google Calendar",
  serves: ["calendar"],
  native: GOOGLE_CALENDAR,
  composio: {
    toolkit: "googlecalendar",
    version: "20261010_00",
    auth: "managed",
    levels: ["read", "act"],
    via: {
      kind: "proxy",
      api: ["https://www.googleapis.com"],
      identity: { url: "https://www.googleapis.com/calendar/v3/calendars/primary", subject: "id", label: "id" },
    },
  },
} as const);
