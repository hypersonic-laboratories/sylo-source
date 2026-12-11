// Todoist's tools under `sylo app`, at the toolkit version its connector entry pins. Adding and completing a task stay inside the person's
// account and can be undone there, so they are drafts; deleting one can't be, so it is consequential, a `delete` of that task, which runs when the person asked for it.
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { count, idOf, items, member, namedItem, oneLine, text } from "./app-tool.ts";

/** A Todoist id: numeric, or the v1 API's alphanumeric ids. */
const TODOIST_ID = /^[A-Za-z0-9]{1,32}$/;
const PRIORITIES: Readonly<Record<number, string>> = { 4: "urgent", 3: "high", 2: "medium" };

function due(task: Json): string | undefined {
  const value = member(task, "due");
  const written = text(member(value, "string")) ?? text(member(value, "date"));
  return written === undefined ? undefined : oneLine(written, 60);
}

function tasksWords(data: Json, _values: ArgValues): string {
  const found = items(member(data, "tasks")).slice(0, 50);
  return found.length === 0 ? "No open tasks match." : found.map((task, index) => taskWords(task, index)).join("\n\n");
}

function taskWords(task: Json, index: number): string {
  const content = text(member(task, "content")) ?? "";
  const description = text(member(task, "description")) ?? "";
  const when = due(task);
  const priority = PRIORITIES[count(member(task, "priority")) ?? 1];
  const facts = [...(when === undefined ? [] : [`due ${when}`]), ...(priority === undefined ? [] : [priority])];
  const id = idOf(member(task, "id"), TODOIST_ID);
  const project = idOf(member(task, "project_id"), TODOIST_ID);
  const ids = [...(id === undefined ? [] : [`Id ${id}`]), ...(project === undefined ? [] : [`project ${project}`])];
  return [
    `${index + 1}. ${oneLine(content, 200) || "(no name)"}${facts.length === 0 ? "" : ` (${facts.join(", ")})`}`,
    ...(ids.length === 0 ? [] : [`   ${ids.join(", ")}`]),
    ...(description.trim() === "" ? [] : [`   ${oneLine(description, 300)}`]),
  ].join("\n");
}

function projectsWords(data: Json, _values: ArgValues): string {
  const found = items(member(data, "projects")).slice(0, 100);
  if (found.length === 0) {
    return "The person has no projects.";
  }
  return found
    .map((project, index) => {
      const name = text(member(project, "name")) ?? "";
      const id = idOf(member(project, "id"), TODOIST_ID);
      const inbox = member(project, "inbox_project") === true ? " (inbox)" : "";
      return `${index + 1}. ${oneLine(name, 120) || "(no name)"}${inbox}${id === undefined ? "" : `, id ${id}`}`;
    })
    .join("\n");
}

function addedWords(data: Json, values: ArgValues): string {
  const id = idOf(member(data, "id"), TODOIST_ID);
  const when = due(data);
  return `Added the task ${oneLine(String(values.task), 200)} to Todoist${id === undefined ? "" : ` (task ${id})`}${when === undefined ? "" : `, due ${when}`}. The person can change or remove it there.`;
}

const TASK_ID = { name: "task", type: "string", description: "The task's id, from todoist.tasks.", required: true, maxLength: 32, label: "Task" } as const;

export const TODOIST_TOOLS: AppTools = {
  app: "todoist",
  name: "Todoist",
  version: "20260731_00",
  tools: [
    {
      name: "todoist.tasks",
      class: "read",
      summary: "List the person's open Todoist tasks, with what's due.",
      description: "Completed tasks aren't listed. A filter is Todoist's own syntax; one it can't read fails.",
      args: [
        { name: "filter", type: "string", description: "A Todoist filter, such as today | overdue, or #Groceries.", maxLength: 200 },
        { name: "limit", type: "integer", description: "Most tasks to list.", min: 1, max: 50, default: 20 },
      ],
      output: { maxChars: 6000 },
      examples: [
        { command: 'sylo app run --tool todoist.tasks --arg "filter=today | overdue"', description: "What's due today or late." },
        { command: "sylo app run --tool todoist.tasks", description: "Every open task, up to 20." },
      ],
      mapper: "todoist.tasks@1",
      arguments: (values) => ({ ...(values.filter === undefined ? {} : { filter: values.filter }), limit: values.limit }),
      map: tasksWords,
      failed: {
        code: "invalid_flag_value",
        message: "Todoist couldn't read that filter.",
        hint: "Use Todoist's filter words, such as today, overdue or #Project.",
      },
    },
    {
      name: "todoist.projects",
      class: "read",
      summary: "List the person's Todoist projects, with their ids.",
      args: [],
      output: { maxChars: 4000 },
      examples: [{ command: "sylo app run --tool todoist.projects", description: "Every project, to add a task to one." }],
      mapper: "todoist.projects@1",
      arguments: () => ({}),
      map: projectsWords,
    },
    {
      name: "todoist.add-task",
      class: "draft",
      reaches: "self",
      summary: "Add a task to the person's Todoist, to their inbox or a project.",
      description: "Say when it's due in words, such as tomorrow at 9. The person can change or remove it in Todoist.",
      args: [
        { name: "task", type: "string", description: "What to do, short.", required: true, maxLength: 500 },
        { name: "due", type: "string", description: "When it's due, in words, such as every friday or tomorrow at 9.", maxLength: 100 },
        { name: "notes", type: "string", description: "More about it.", maxLength: 2000 },
        { name: "priority", type: "integer", description: "4 is urgent, 1 is normal.", min: 1, max: 4, default: 1 },
        { name: "project", type: "string", description: "A project's id, from todoist.projects; the inbox when absent.", maxLength: 32 },
      ],
      output: { maxChars: 500 },
      examples: [
        { command: 'sylo app draft --tool todoist.add-task --arg "task=Buy milk"', description: "Add a task to the inbox." },
        {
          command: 'sylo app draft --tool todoist.add-task --arg "task=Call the dentist" --arg "due=tomorrow at 9"',
          description: "Add a task due tomorrow morning.",
        },
      ],
      mapper: "todoist.add-task@1",
      // The priority is a number from 1 to 4, and the project an id from a read.
      written: (values) => [
        String(values.task),
        ...(values.due === undefined ? [] : [String(values.due)]),
        ...(values.notes === undefined ? [] : [String(values.notes)]),
      ],
      destination: { arg: "project", label: "In the project", read: { tool: "todoist.projects", args: () => [], name: namedItem("projects", "name") } },
      arguments: (values) => ({
        content: values.task,
        priority: values.priority,
        ...(values.due === undefined ? {} : { due_string: values.due }),
        ...(values.notes === undefined ? {} : { description: values.notes }),
        ...(values.project === undefined ? {} : { project_id: values.project }),
      }),
      map: addedWords,
    },
    {
      name: "todoist.complete-task",
      class: "draft",
      reaches: "self",
      summary: "Mark one of the person's Todoist tasks done.",
      description: "A repeating task moves to its next date. The person can reopen it in Todoist.",
      args: [TASK_ID],
      output: { maxChars: 300 },
      examples: [{ command: "sylo app draft --tool todoist.complete-task --arg task=task00000001", description: "Complete a task from the list." }],
      mapper: "todoist.complete-task@1",
      // An id from a read and nothing else: no text is put into the account.
      written: () => [],
      // The task by the name its open list gives it: one past the first 50 open tasks can't be named, and is held with no line.
      destination: { arg: "task", label: "The task", read: { tool: "todoist.tasks", args: () => ["limit=50"], name: namedItem("tasks", "content") } },
      arguments: (values) => ({ task_id: values.task }),
      map: (_data, values) => `Marked task ${String(values.task)} done in Todoist. The person can reopen it there.`,
      failed: { code: "not_found", message: "Todoist has no open task of that id.", hint: "Take an id from todoist.tasks." },
    },
    {
      name: "todoist.delete-task",
      class: "act",
      summary: "Delete one of the person's Todoist tasks, with its subtasks.",
      description: "It can't be undone, so delete only a task they named.",
      args: [TASK_ID],
      output: { maxChars: 300 },
      examples: [{ command: "sylo app act --tool todoist.delete-task --arg task=task00000001", description: "Ask to delete a task." }],
      mapper: "todoist.delete-task@1",
      approval: { kind: "delete", what: "task", item: "task" },
      arguments: (values) => ({ task_id: values.task }),
      map: (_data, values) => `Deleted task ${String(values.task)} from Todoist.`,
      failed: { code: "not_found", message: "Todoist has no task of that id.", hint: "Take an id from todoist.tasks." },
    },
  ],
};
