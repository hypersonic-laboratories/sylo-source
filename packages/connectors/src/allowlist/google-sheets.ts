// Google Sheets' connector entry (connectors spec, rule 83): Composio's managed Google Sheets app and its tools, under `sylo app`. A row
// is added as raw values, never as formulas, and can be removed there.
import type { ConnectorEntry } from "../entry.ts";

export const GOOGLE_SHEETS_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "google-sheets",
  name: "Google Sheets",
  serves: ["app"],
  composio: {
    toolkit: "googlesheets",
    version: "20261018_00",
    auth: "managed",
    levels: ["read", "draft"],
    via: {
      kind: "tools",
      tools: [
        { name: "google-sheets.search", tool: "GOOGLESHEETS_SEARCH_SPREADSHEETS", class: "read", output: "google-sheets.search@1" },
        { name: "google-sheets.read", tool: "GOOGLESHEETS_VALUES_GET", class: "read", output: "google-sheets.read@1" },
        { name: "google-sheets.add-row", tool: "GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND", class: "draft", output: "google-sheets.add-row@1" },
      ],
    },
  },
} as const);
