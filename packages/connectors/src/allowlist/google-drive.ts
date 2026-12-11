// Google Drive's connector entry (connectors spec, rule 83): Composio's managed Google Drive app and its tools, under `sylo app`. Finding
// files and reading their details change nothing; adding a text file stays in the person's Drive and can be removed there.
import type { ConnectorEntry } from "../entry.ts";

export const GOOGLE_DRIVE_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "google-drive",
  name: "Google Drive",
  serves: ["app"],
  composio: {
    toolkit: "googledrive",
    version: "20261022_00",
    auth: "managed",
    levels: ["read", "draft"],
    via: {
      kind: "tools",
      tools: [
        { name: "google-drive.find", tool: "GOOGLEDRIVE_FIND_FILE", class: "read", output: "google-drive.find@1" },
        { name: "google-drive.file", tool: "GOOGLEDRIVE_GET_FILE_METADATA", class: "read", output: "google-drive.file@1" },
        { name: "google-drive.add-text", tool: "GOOGLEDRIVE_CREATE_FILE_FROM_TEXT", class: "draft", output: "google-drive.add-text@1" },
      ],
    },
  },
} as const);
