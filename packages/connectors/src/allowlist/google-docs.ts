// Google Docs' connector entry (connectors spec, rule 83): Composio's managed Google Docs app and its tools, under `sylo app`. A new
// document stays in the person's Drive, shared with no one, and can be removed there.
import type { ConnectorEntry } from "../entry.ts";

export const GOOGLE_DOCS_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "google-docs",
  name: "Google Docs",
  serves: ["app"],
  composio: {
    toolkit: "googledocs",
    version: "20261008_00",
    auth: "managed",
    levels: ["read", "draft"],
    via: {
      kind: "tools",
      tools: [
        { name: "google-docs.search", tool: "GOOGLEDOCS_SEARCH_DOCUMENTS", class: "read", output: "google-docs.search@1" },
        { name: "google-docs.read", tool: "GOOGLEDOCS_GET_DOCUMENT_PLAINTEXT", class: "read", output: "google-docs.read@1" },
        { name: "google-docs.write", tool: "GOOGLEDOCS_CREATE_DOCUMENT_MARKDOWN", class: "draft", output: "google-docs.write@1" },
      ],
    },
  },
} as const);
