// Todoist's connector entry (connectors spec, rule 83): Composio's managed Todoist app and its tools, under `sylo app`. Adding or completing
// a task stays inside the person's account and can be undone there; deleting one can't, so it waits for the person's approval.
import type { ConnectorEntry } from "../entry.ts";

export const TODOIST_CONNECTOR: ConnectorEntry = Object.freeze({
  id: "todoist",
  name: "Todoist",
  serves: ["app"],
  composio: {
    toolkit: "todoist",
    version: "20260731_00",
    auth: "managed",
    levels: ["read", "draft", "act"],
    via: {
      kind: "tools",
      tools: [
        { name: "todoist.tasks", tool: "TODOIST_GET_ALL_TASKS", class: "read", output: "todoist.tasks@1" },
        { name: "todoist.projects", tool: "TODOIST_GET_ALL_PROJECTS", class: "read", output: "todoist.projects@1" },
        { name: "todoist.add-task", tool: "TODOIST_CREATE_TASK", class: "draft", output: "todoist.add-task@1" },
        { name: "todoist.complete-task", tool: "TODOIST_CLOSE_TASK_V1", class: "draft", output: "todoist.complete-task@1" },
        { name: "todoist.delete-task", tool: "TODOIST_DELETE_TASK", class: "act", kind: "delete", output: "todoist.delete-task@1" },
      ],
    },
  },
} as const);
