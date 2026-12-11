// Google Tasks' tools under `sylo app`, at the toolkit version its connector entry pins. Adding or completing a task stays in the person's
// account and can be undone there, so both are drafts.
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { dayOf, idOf, items, member, namedItem, oneLine, text } from "./app-tool.ts";

/** A Google Tasks id, of a list or a task; `@default` names the person's own list. */
const TASKS_ID = /^(?:@default|[A-Za-z0-9_-]{1,100})$/;

const LIST = {
  name: "list",
  type: "string",
  description: "A list's id, from google-tasks.lists; the person's own list when absent.",
  maxLength: 100,
} as const;

/** The list a call names: the person's own unless `--arg list` names another. */
function listOf(values: ArgValues): string {
  return values.list === undefined ? "@default" : String(values.list);
}

function listsWords(data: Json, _values: ArgValues): string {
  const found = items(member(data, "items")).slice(0, 100);
  if (found.length === 0) {
    return "The person has no task lists.";
  }
  return found
    .map((list, index) => {
      const title = text(member(list, "title")) ?? "";
      const id = idOf(member(list, "id"), TASKS_ID);
      return `${index + 1}. ${oneLine(title, 120) || "(untitled)"}${id === undefined ? "" : `, id ${id}`}`;
    })
    .join("\n");
}

function taskWords(task: Json, index: number): string {
  const title = text(member(task, "title")) ?? "";
  const notes = text(member(task, "notes")) ?? "";
  const due = dayOf(member(task, "due"));
  const done = member(task, "status") === "completed";
  const facts = [...(due === undefined ? [] : [`due ${due}`]), ...(done ? ["done"] : [])];
  const id = idOf(member(task, "id"), TASKS_ID);
  return [
    `${index + 1}. ${oneLine(title, 200) || "(no title)"}${facts.length === 0 ? "" : ` (${facts.join(", ")})`}`,
    ...(id === undefined ? [] : [`   Id ${id}`]),
    ...(notes.trim() === "" ? [] : [`   ${oneLine(notes, 300)}`]),
  ].join("\n");
}

function tasksWords(data: Json, _values: ArgValues): string {
  const found = items(member(data, "tasks")).slice(0, 100);
  return found.length === 0 ? "No tasks in that list." : found.map((task, index) => taskWords(task, index)).join("\n\n");
}

function addedWords(data: Json, values: ArgValues): string {
  const task = member(data, "task") ?? data;
  const id = idOf(member(task, "id"), TASKS_ID);
  const due = dayOf(member(task, "due"));
  return `Added the task ${oneLine(String(values.task), 200)} to Google Tasks${id === undefined ? "" : ` (task ${id})`}${due === undefined ? "" : `, due ${due}`}. The person can change or remove it there.`;
}

export const GOOGLE_TASKS_TOOLS: AppTools = {
  app: "google-tasks",
  name: "Google Tasks",
  version: "20260911_00",
  tools: [
    {
      name: "google-tasks.lists",
      class: "read",
      summary: "List the person's Google Tasks lists, with their ids.",
      args: [],
      output: { maxChars: 3000 },
      examples: [{ command: "sylo app run --tool google-tasks.lists", description: "Every task list." }],
      mapper: "google-tasks.lists@1",
      arguments: () => ({}),
      map: listsWords,
    },
    {
      name: "google-tasks.tasks",
      class: "read",
      summary: "List the tasks of one of the person's Google Tasks lists, with what's due.",
      args: [LIST, { name: "done", type: "boolean", description: "Include the tasks already done." }],
      output: { maxChars: 6000 },
      examples: [{ command: "sylo app run --tool google-tasks.tasks", description: "The person's own list, open tasks." }],
      mapper: "google-tasks.tasks@1",
      arguments: (values) => ({ tasklist_id: listOf(values), showCompleted: values.done, maxResults: 100 }),
      map: tasksWords,
      failed: { code: "not_found", message: "Google Tasks has no list of that id.", hint: "Take an id from google-tasks.lists." },
    },
    {
      name: "google-tasks.add-task",
      class: "draft",
      reaches: "self",
      summary: "Add a task to one of the person's Google Tasks lists.",
      description: "Google Tasks keeps a due day, never a time. The person can change or remove it there.",
      args: [
        { name: "task", type: "string", description: "What to do, short.", required: true, maxLength: 1000 },
        { name: "due", type: "string", description: "The day it's due, as YYYY-MM-DD.", maxLength: 10 },
        { name: "notes", type: "string", description: "More about it.", maxLength: 8000 },
        LIST,
      ],
      output: { maxChars: 500 },
      examples: [{ command: 'sylo app draft --tool google-tasks.add-task --arg "task=Buy milk" --arg due=2026-10-23', description: "A task due tomorrow." }],
      mapper: "google-tasks.add-task@1",
      // The list is an id from a read; the due day is a text like any other (rule 149), so a page cannot choose it.
      written: (values) => [
        String(values.task),
        ...(values.due === undefined ? [] : [String(values.due)]),
        ...(values.notes === undefined ? [] : [String(values.notes)]),
      ],
      arguments: (values) => ({
        tasklist_id: listOf(values),
        title: values.task,
        ...(values.due === undefined ? {} : { due: `${String(values.due)}T00:00:00.000Z` }),
        ...(values.notes === undefined ? {} : { notes: values.notes }),
      }),
      map: addedWords,
      failed: {
        code: "invalid_flag_value",
        message: "Google Tasks couldn't add that task.",
        hint: "Give the due day as YYYY-MM-DD, and a list's id from google-tasks.lists.",
      },
    },
    {
      name: "google-tasks.complete-task",
      class: "draft",
      reaches: "self",
      summary: "Mark one of the person's Google Tasks done.",
      description: "The person can mark it not done again there.",
      args: [{ name: "task", type: "string", description: "The task's id, from google-tasks.tasks.", required: true, maxLength: 100 }, LIST],
      output: { maxChars: 300 },
      examples: [{ command: "sylo app draft --tool google-tasks.complete-task --arg task=taskaaaaaaaaaaaa1", description: "Complete a task from the list." }],
      mapper: "google-tasks.complete-task@1",
      // An id from a read and nothing else: no text is put into the account.
      written: () => [],
      // The task by the name its list gives it, the list the call names.
      destination: {
        arg: "task",
        label: "The task",
        read: {
          tool: "google-tasks.tasks",
          args: (_id, values) => (values.list === undefined ? [] : [`list=${String(values.list)}`]),
          name: namedItem("tasks", "title"),
        },
      },
      arguments: (values) => ({ tasklist_id: listOf(values), task_id: values.task, status: "completed" }),
      map: (_data, values) => `Marked task ${String(values.task)} done in Google Tasks. The person can undo it there.`,
      failed: { code: "not_found", message: "Google Tasks has no task of that id in that list.", hint: "Take an id from google-tasks.tasks." },
    },
  ],
};
