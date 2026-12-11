// A browser's companion connects accounts, and is told which ones are connected (client protocol, rules 1038 to 1042, minor 226). The browser holds no
// keys, so it never reads a connection's record: the server tells it, from what it keeps in the clear beside each sealed record, which accounts exist
// (`connections_held`), and it may start a connection (`connect_account`, with `return` `web`) that the server finishes under the keys the browser's grant brought, read only.

/** The minor that let a companion send `connect_account`, and told it `connections_held` and the `connectors` offer (rules 1038 to 1041). */
export const COMPANION_CONNECT_MINOR = 226;

/** What a connection of minor 226 or more sends to stop a connection it started (rule 1042). */
export const COMPANION_CONNECT_CLIENT_TYPES = ["connect_cancel"] as const;

export const COMPANION_CONNECT_SERVER_TYPES = ["connections_held"] as const;

/** The most connections `connections_held` lists: the connectors spec's count of accounts a person holds, with room. */
export const MAX_HELD_CONNECTIONS = 256;
