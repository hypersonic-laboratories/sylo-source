// Google Tasks' connector entry (connectors spec, rule 83): Composio's managed Google Tasks app and its tools, under `sylo app`. Adding
// and completing a task stay in the person's account and can be undone there.
import type { ConnectorEntry } from "../entry.ts";

export const GOOGLE_TASKS_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "google-tasks",
  name: "Google Tasks",
  serves: ["app"],
  composio: {
    toolkit: "googletasks",
    version: "20260911_00",
    auth: "managed",
    levels: ["read", "draft"],
    via: {
      kind: "tools",
      tools: [
        { name: "google-tasks.lists", tool: "GOOGLETASKS_LIST_TASK_LISTS", class: "read", output: "google-tasks.lists@1" },
        { name: "google-tasks.tasks", tool: "GOOGLETASKS_LIST_TASKS", class: "read", output: "google-tasks.tasks@1" },
        { name: "google-tasks.add-task", tool: "GOOGLETASKS_INSERT_TASK", class: "draft", output: "google-tasks.add-task@1" },
        { name: "google-tasks.complete-task", tool: "GOOGLETASKS_PATCH_TASK", class: "draft", output: "google-tasks.complete-task@1" },
      ],
    },
  },
} as const);
