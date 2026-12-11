// Notion's connector entry (connectors spec, rules 83 and 111): Notion's own hosted MCP server, which the person signs in to with Notion and which
// acts as that person, so it reaches whatever they can see and searches the words inside pages; and, for connections made before it, Composio's
// managed Notion app and its tools, under `sylo app`. Composio's Notion shares with a connection only the pages the person picked at consent, and
// searches titles alone. Which one new connections use is the edge's `CONNECTOR_NOTION`.
import type { Account, ExchangeAnswer, ProviderDefinition } from "../definition.ts";
import type { ConnectorEntry } from "../entry.ts";

const CONTROL = /\p{Cc}/u;

/** The server's origin and the one URL its JSON-RPC messages go to (rule 111). */
export const NOTION_MCP_ORIGIN = "https://mcp.notion.com";
export const NOTION_MCP_ENDPOINT = `${NOTION_MCP_ORIGIN}/mcp`;

/**
 * Notion MCP (rule 111): a public OAuth client, registered once per environment by dynamic client registration (RFC 7591) with the
 * environment's callback as its only redirect URI, so there is no secret to hold. PKCE with S256 is required. The one scope is `default`: Notion
 * gives the grant whatever the person can see, so there are no scopes to choose between: both levels ask for it, and the level the person
 * chooses at connect is what our client keeps to, not something Notion enforces (rule 111): `read` calls the read tools, `draft` also the
 * tools that create and change pages, rows and comments in the person's own Notion. Every renewal
 * rotates the refresh token, and Notion keeps the one before it valid for a short while (the grace), which is what a lost answer retries with.
 * The refresh token ends 180 days after consent or after 30 days without a renewal, whichever is first: a connection unused for a month lapses.
 */
export const NOTION_MCP: ProviderDefinition = Object.freeze({
  id: "notion",
  name: "Notion",
  namespaces: ["app"],
  client: "public",
  pkce: true,
  authorize: `${NOTION_MCP_ORIGIN}/authorize`,
  token: `${NOTION_MCP_ORIGIN}/token`,
  revoke: `${NOTION_MCP_ORIGIN}/token`,
  scopes: { read: ["default"], draft: ["default"] },
  params: [["prompt", "consent"]],
  refresh: "rotating",
  refreshGraceMs: 60_000,
  granted: { implied: ["default"] },
  api: [NOTION_MCP_ORIGIN],
  account: async (answer: ExchangeAnswer) => notionAccount(answer),
} as const);

/**
 * The account a Notion MCP code exchange connected (rule 111): the workspace and the person in it, which the token endpoint names in the
 * exchange's answer alone (`workspace_id`, `user_id`, `workspace_name`), so the same person in the same workspace connected again replaces
 * the earlier connection. The label is the workspace's name, which is what the person knows it by.
 */
export function notionAccount(answer: ExchangeAnswer): Account | undefined {
  const workspace = text(answer.workspace_id, 120);
  const user = text(answer.user_id, 120);
  if (workspace === undefined || user === undefined) {
    return undefined;
  }
  return { subject: `${workspace}:${user}`, label: text(answer.workspace_name, 120) ?? "Notion" };
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || !value.isWellFormed() || CONTROL.test(value)) {
    return undefined;
  }
  const length = [...value].length;
  return length >= 1 && length <= max ? value : undefined;
}

export const NOTION_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "notion",
  name: "Notion",
  serves: ["app"],
  native: NOTION_MCP,
  mcp: {
    endpoint: NOTION_MCP_ENDPOINT,
    version: "20261029_01",
    tools: [
      { name: "notion.search", tool: "notion-search", class: "read" },
      { name: "notion.read-page", tool: "notion-fetch", class: "read" },
      { name: "notion.children", tool: "notion-fetch", class: "read" },
      { name: "notion.add-page", tool: "notion-create-pages", class: "draft" },
      { name: "notion.add-row", tool: "notion-create-pages", class: "draft" },
      { name: "notion.append", tool: "notion-update-page", class: "draft" },
      { name: "notion.update-page", tool: "notion-update-page", class: "draft" },
      { name: "notion.comment", tool: "notion-create-comment", class: "draft" },
    ],
  },
  supersedes: "composio",
  composio: {
    toolkit: "notion",
    version: "20261018_00",
    auth: "managed",
    levels: ["read", "draft"],
    via: {
      kind: "tools",
      tools: [
        { name: "notion.search", tool: "NOTION_SEARCH_NOTION_PAGE", class: "read", output: "notion.search@5" },
        { name: "notion.read-page", tool: "NOTION_GET_PAGE_MARKDOWN", class: "read", output: "notion.read-page@1" },
        { name: "notion.children", tool: "NOTION_FETCH_BLOCK_CONTENTS", class: "read", output: "notion.children@1" },
        { name: "notion.query-database", tool: "NOTION_QUERY_DATABASE_WITH_FILTER", class: "read", output: "notion.query-database@2" },
        { name: "notion.add-page", tool: "NOTION_CREATE_NOTION_PAGE", class: "draft", output: "notion.add-page@1" },
        { name: "notion.add-row", tool: "NOTION_INSERT_ROW_DATABASE", class: "draft", output: "notion.add-row@1" },
        { name: "notion.append", tool: "NOTION_ADD_MULTIPLE_PAGE_CONTENT", class: "draft", output: "notion.append@1" },
        { name: "notion.update-page", tool: "NOTION_UPDATE_PAGE_MARKDOWN", class: "draft", output: "notion.update-page@1" },
      ],
    },
  },
} as const);
