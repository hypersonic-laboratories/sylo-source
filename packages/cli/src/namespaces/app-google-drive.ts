// Google Drive's tools under `sylo app`, at the toolkit version its connector entry pins, and the reading of Drive's file lists that Docs'
// and Sheets' searches answer with too. Adding a file from text stays in the person's Drive and can be removed there.
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { dayOf, idOf, items, lineWords, member, namedItem, oneLine, text } from "./app-tool.ts";

/** A Google Drive id (of a file, a folder, a document or a spreadsheet). */
export const GOOGLE_FILE_ID = /^[A-Za-z0-9_-]{10,100}$/;

/** A Drive member as the API names it, or as Composio writes it in snake case (`modifiedTime`, `modified_time`). */
function either(file: Json, camel: string, snake: string): Json {
  return member(file, camel) ?? member(file, snake);
}

const KINDS: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.folder": "folder",
  "application/vnd.google-apps.document": "document",
  "application/vnd.google-apps.spreadsheet": "spreadsheet",
  "application/vnd.google-apps.presentation": "presentation",
  "application/pdf": "PDF",
};

/** A Drive file list (`files`, or `spreadsheets` for Sheets' search): each file's name, kind, last change and id. */
export function driveFiles(list: readonly Json[], none: string): string {
  if (list.length === 0) {
    return none;
  }
  return list
    .slice(0, 30)
    .map((file, index) => {
      const name = text(member(file, "name")) ?? "";
      const kind = KINDS[text(either(file, "mimeType", "mime_type")) ?? ""] ?? "file";
      const modified = dayOf(either(file, "modifiedTime", "modified_time"));
      const id = idOf(member(file, "id"), GOOGLE_FILE_ID);
      return [
        `${index + 1}. ${oneLine(name, 200) || "(untitled)"} (${kind}${modified === undefined ? "" : `, changed ${modified}`})`,
        ...(id === undefined ? [] : [`   Id ${id}`]),
      ].join("\n");
    })
    .join("\n\n");
}

function fileWords(data: Json, _values: ArgValues): string {
  const name = text(member(data, "name")) ?? "";
  const description = text(member(data, "description")) ?? "";
  const kind = KINDS[text(member(data, "mimeType")) ?? ""] ?? "file";
  const facts = [
    kind,
    ...(member(data, "shared") === true ? ["shared"] : []),
    ...(dayOf(member(data, "modifiedTime")) === undefined ? [] : [`changed ${dayOf(member(data, "modifiedTime"))}`]),
  ];
  const id = idOf(member(data, "id"), GOOGLE_FILE_ID);
  return [
    `${oneLine(name, 200) || "(untitled)"} (${facts.join(", ")})`,
    ...(id === undefined ? [] : [`Id ${id}`]),
    ...(description.trim() === "" ? [] : [oneLine(description, 500)]),
  ].join("\n");
}

function addedWords(data: Json, values: ArgValues): string {
  const id = idOf(member(data, "id"), GOOGLE_FILE_ID);
  return `Added the file ${oneLine(String(values.name), 200)} to Google Drive${id === undefined ? "" : ` (file ${id})`}. The person can change or remove it there.`;
}

export const GOOGLE_DRIVE_TOOLS: AppTools = {
  app: "google-drive",
  name: "Google Drive",
  version: "20261022_00",
  tools: [
    {
      name: "google-drive.find",
      class: "read",
      summary: "Find files and folders in the person's Google Drive by their words.",
      description: "Matches names and what files hold. Read a document with google-docs.read, a spreadsheet with google-sheets.read.",
      args: [
        { name: "query", type: "string", description: "Words to find, such as lease 2026.", required: true, maxLength: 200 },
        { name: "limit", type: "integer", description: "Most files to list.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [{ command: 'sylo app run --tool google-drive.find --arg "query=lease"', description: "Files about the lease." }],
      mapper: "google-drive.find@1",
      arguments: (values) => ({ q: values.query, pageSize: values.limit }),
      map: (data, _values) => driveFiles(items(member(data, "files")), "No files match."),
    },
    {
      name: "google-drive.file",
      class: "read",
      summary: "One Google Drive file's details: its name, kind, sharing and last change.",
      args: [{ name: "file", type: "string", description: "The file's id, from google-drive.find.", required: true, maxLength: 100 }],
      output: { maxChars: 1500 },
      examples: [
        { command: "sylo app run --tool google-drive.file --arg file=1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", description: "A file's details." },
      ],
      mapper: "google-drive.file@1",
      arguments: (values) => ({ fileId: values.file, fields: "id,name,mimeType,modifiedTime,shared,description" }),
      map: fileWords,
      failed: { code: "not_found", message: "Google Drive has no file of that id the person can see.", hint: "Take an id from google-drive.find." },
    },
    {
      name: "google-drive.add-text",
      class: "draft",
      reaches: "self",
      summary: "Add a plain text file to the person's Google Drive.",
      description: "In a folder when given, otherwise at the top of My Drive. The person can change or remove it there.",
      args: [
        { name: "name", type: "string", description: "The file's name, such as Packing list.txt.", required: true, maxLength: 200 },
        { name: "text", type: "string", description: "What the file holds.", required: true, maxLength: 20000 },
        { name: "folder", type: "string", description: "A folder's id, from google-drive.find.", maxLength: 100 },
      ],
      output: { maxChars: 500 },
      examples: [
        {
          command: 'sylo app draft --tool google-drive.add-text --arg "name=Packing list.txt" --arg "text=Passport, charger"',
          description: "Add a short list.",
        },
      ],
      mapper: "google-drive.add-text@1",
      // The folder is an id from a read: where the file goes, not what it says.
      written: (values) => [String(values.name), ...lineWords(values.text)],
      destination: {
        arg: "folder",
        label: "In the folder",
        read: { tool: "google-drive.file", args: (id) => [`file=${id}`], name: namedItem(undefined, "name") },
      },
      arguments: (values) => ({
        file_name: values.name,
        text_content: values.text,
        mime_type: "text/plain",
        ...(values.folder === undefined ? {} : { parent_id: values.folder }),
      }),
      map: addedWords,
    },
  ],
};
