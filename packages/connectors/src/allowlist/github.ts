// GitHub's connector entry (connectors spec, rule 83): Composio's managed GitHub app and its tools, under `sylo app`. An issue or a comment
// is public to everyone who can see the repository and notifies its watchers, so both wait for the person's approval, as `app` actions.
import type { ConnectorEntry } from "../entry.ts";

export const GITHUB_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "github",
  name: "GitHub",
  serves: ["app"],
  composio: {
    toolkit: "github",
    version: "20261023_00",
    auth: "managed",
    levels: ["read", "act"],
    via: {
      kind: "tools",
      tools: [
        { name: "github.repos", tool: "GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER", class: "read", output: "github.repos@1" },
        { name: "github.search", tool: "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS", class: "read", output: "github.search@2" },
        { name: "github.pulls", tool: "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS", class: "read", output: "github.pulls@1" },
        { name: "github.commits", tool: "GITHUB_LIST_COMMITS", class: "read", output: "github.commits@1" },
        { name: "github.read-issue", tool: "GITHUB_GET_AN_ISSUE", class: "read", output: "github.read-issue@2" },
        { name: "github.create-issue", tool: "GITHUB_CREATE_AN_ISSUE", class: "act", kind: "app", output: "github.create-issue@1" },
        { name: "github.comment", tool: "GITHUB_CREATE_AN_ISSUE_COMMENT", class: "act", kind: "app", output: "github.comment@1" },
      ],
    },
  },
} as const);
