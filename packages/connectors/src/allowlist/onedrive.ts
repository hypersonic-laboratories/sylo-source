// OneDrive's connector entry (connectors spec, rule 83): Composio's managed OneDrive app and its tools, under `sylo app`. A new folder
// stays in the person's OneDrive and can be removed there.
import type { ConnectorEntry } from "../entry.ts";

export const ONEDRIVE_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "onedrive",
  name: "OneDrive",
  serves: ["app"],
  composio: {
    toolkit: "one_drive",
    version: "20261013_00",
    auth: "managed",
    levels: ["read", "draft"],
    via: {
      kind: "tools",
      tools: [
        { name: "onedrive.search", tool: "ONE_DRIVE_SEARCH_ITEMS", class: "read", output: "onedrive.search@1" },
        { name: "onedrive.item", tool: "ONE_DRIVE_GET_ITEM", class: "read", output: "onedrive.item@1" },
        { name: "onedrive.add-folder", tool: "ONE_DRIVE_ONEDRIVE_CREATE_FOLDER", class: "draft", output: "onedrive.add-folder@1" },
      ],
    },
  },
} as const);
