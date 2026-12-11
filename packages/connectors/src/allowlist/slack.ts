// Slack's connector entry (connectors spec, rule 83): Composio's managed Slack app under `sylo app`, with one curated read. Its other tools
// are the toolkit's own catalogue, found on demand. Two levels, as every connector has a read and a write one: `read`, and `act`, under which every
// write the toolkit has (a post reaches other people) is an `act`, run only after the person's yes in Chat (rule 117; the person's Read-and-act pick).
import type { ConnectorEntry } from "../entry.ts";

export const SLACK_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "slack",
  name: "Slack",
  serves: ["app"],
  composio: {
    toolkit: "slack",
    version: "20261101_00",
    auth: "managed",
    levels: ["read", "act"],
    via: {
      kind: "tools",
      tools: [{ name: "slack.channels", tool: "SLACK_FIND_CHANNELS", class: "read", output: "slack.channels@2" }],
    },
  },
} as const);
