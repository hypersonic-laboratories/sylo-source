// The reads Sylo owns, for a toolkit whose token can hold more than its connection's level (connectors spec, rule 117, from 1.34).
//
// A catalogue tool's class normally comes from Composio's own hints, fetched live: a tool tagged read-only is a read. That tag is a statement by a third party
// about a tool Sylo has not looked at, and it was never the only thing between a Read connection and a write: the token's own scopes were. On Composio's managed
// app the token is the union of every scope ever granted to the app for that person, so a grant wider than the level is normal and is kept (rule 74), and the token
// bounds nothing. For such a toolkit this list is the boundary: a catalogue tool is a read only if its slug is on the list recorded here at the binding's
// pinned version (and still carries the read-only hint), and anything else is a change class (`act`), run only on an Read and act connection and after the
// person's yes in Chat. A toolkit with a list but a different pinned version has no reads until its list is recorded again, which fails closed.
//
// Recorded by hand from one listing of the toolkit's tools at the version (docs/ops/composio.md), read for what each tool does and left out where it does
// anything else as well (a tool that opens a conversation, marks something read, joins a channel, or makes a public link). The slugs are also in
// `composio-tools.json`, which a test keeps equal to this list. A connector whose levels are held to a table of scopes (`ENFORCED`) must have a list here.

const SLACK_READS = [
  "SLACK_FIND_CHANNELS",
  "SLACK_LIST_ALL_CHANNELS",
  "SLACK_LIST_CONVERSATIONS",
  "SLACK_RETRIEVE_CONVERSATION_INFORMATION",
  "SLACK_RETRIEVE_CONVERSATION_MEMBERS_LIST",
  "SLACK_FETCH_CONVERSATION_HISTORY",
  "SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION",
  "SLACK_RETRIEVE_MESSAGE_PERMALINK_URL",
  "SLACK_SEARCH_MESSAGES",
  "SLACK_SEARCH_FILES",
  "SLACK_SEARCH_ALL",
  "SLACK_ASSISTANT_SEARCH_CONTEXT",
  "SLACK_FIND_USERS",
  "SLACK_FIND_USER_BY_EMAIL_ADDRESS",
  "SLACK_LIST_ALL_USERS",
  "SLACK_RETRIEVE_DETAILED_USER_INFORMATION",
  "SLACK_RETRIEVE_USER_PROFILE_INFORMATION",
  "SLACK_GET_USER_PRESENCE",
  "SLACK_GET_USER_DND_STATUS",
  "SLACK_RETRIEVE_CURRENT_USER_DND_STATUS",
  "SLACK_FETCH_TEAM_INFO",
  "SLACK_LIST_USER_GROUPS",
  "SLACK_LIST_USER_GROUP_MEMBERS",
  "SLACK_LIST_PINNED_ITEMS",
  "SLACK_LIST_STARRED_ITEMS",
  "SLACK_LIST_USER_REACTIONS",
  "SLACK_FETCH_ITEM_REACTIONS",
  "SLACK_LIST_REMINDERS",
  "SLACK_GET_REMINDER",
  "SLACK_LIST_SCHEDULED_MESSAGES",
  "SLACK_LIST_FILES_WITH_FILTERS_IN_SLACK",
  "SLACK_RETRIEVE_DETAILED_INFORMATION_ABOUT_A_FILE",
  "SLACK_LIST_CUSTOM_EMOJIS",
  "SLACK_LIST_REMOTE_FILES",
  "SLACK_GET_REMOTE_FILE",
  "SLACK_LIST_SLACK_LIST_ITEMS",
  "SLACK_GET_SLACK_LIST_ITEM",
] as const;

/** The toolkits whose reads Sylo owns, with the version each list was recorded at. */
export const OWNED_READ_TOOLKITS: Readonly<Record<string, { readonly version: string; readonly reads: readonly string[] }>> = Object.freeze({
  slack: { version: "20261101_00", reads: SLACK_READS },
});

/**
 * The reads Sylo owns for `toolkit` at `version`: the slugs a catalogue tool may be a read by, empty where the toolkit's list was recorded for another version,
 * and undefined where the toolkit has no list (its tools are classed by the provider's hints alone).
 */
export function ownedReads(toolkit: string, version: string): ReadonlySet<string> | undefined {
  const owned = Object.hasOwn(OWNED_READ_TOOLKITS, toolkit) ? OWNED_READ_TOOLKITS[toolkit] : undefined;
  if (owned === undefined) {
    return undefined;
  }
  return new Set(owned.version === version ? owned.reads : []);
}
