// Dropbox's connector entry (connectors spec, rule 83): Composio's managed Dropbox app and its tools, under `sylo app`. A new folder
// stays in the person's Dropbox and can be removed there.
import type { ConnectorEntry } from "../entry.ts";

export const DROPBOX_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "dropbox",
  name: "Dropbox",
  serves: ["app"],
  composio: {
    toolkit: "dropbox",
    version: "20261001_00",
    auth: "managed",
    levels: ["read", "draft"],
    via: {
      kind: "tools",
      tools: [
        { name: "dropbox.search", tool: "DROPBOX_SEARCH_FILE_OR_FOLDER", class: "read", output: "dropbox.search@1" },
        { name: "dropbox.item", tool: "DROPBOX_GET_METADATA", class: "read", output: "dropbox.item@1" },
        { name: "dropbox.add-folder", tool: "DROPBOX_CREATE_FOLDER", class: "draft", output: "dropbox.add-folder@1" },
      ],
    },
  },
} as const);
