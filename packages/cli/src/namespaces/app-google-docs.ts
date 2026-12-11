// Google Docs' tools under `sylo app`, at the toolkit version its connector entry pins. A new document stays in the person's Drive and can be
// removed there, so writing one is a draft.
import { driveFiles, GOOGLE_FILE_ID } from "./app-google-drive.ts";
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { idOf, items, lines, lineWords, member, oneLine, text } from "./app-tool.ts";

function documentWords(data: Json, _values: ArgValues): string {
  const title = text(member(data, "title")) ?? "";
  const body = lines(text(member(data, "plain_text")) ?? "");
  return `${oneLine(title, 300) || "(untitled)"}\n\n${body === "" ? "The document has no text." : body}`;
}

function createdWords(data: Json, values: ArgValues): string {
  const id = idOf(member(data, "documentId") ?? member(data, "document_id"), GOOGLE_FILE_ID);
  return `Wrote the document ${oneLine(String(values.title), 200)} in Google Docs${id === undefined ? "" : ` (document ${id})`}. The person can change or remove it there.`;
}

export const GOOGLE_DOCS_TOOLS: AppTools = {
  app: "google-docs",
  name: "Google Docs",
  version: "20261008_00",
  tools: [
    {
      name: "google-docs.search",
      class: "read",
      summary: "Find documents in the person's Google Docs by their words, newest change first.",
      args: [
        { name: "query", type: "string", description: "Words the document holds, such as trip itinerary.", required: true, maxLength: 200 },
        { name: "limit", type: "integer", description: "Most documents to list.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [{ command: 'sylo app run --tool google-docs.search --arg "query=trip itinerary"', description: "Documents about the trip." }],
      mapper: "google-docs.search@1",
      arguments: (values) => ({ query: values.query, max_results: values.limit }),
      map: (data, _values) => driveFiles(items(member(data, "files")), "No documents match."),
    },
    {
      name: "google-docs.read",
      class: "read",
      summary: "Read one Google Doc's whole text, tables included.",
      args: [{ name: "document", type: "string", description: "The document's id, from google-docs.search.", required: true, maxLength: 100 }],
      output: { maxChars: 8000 },
      examples: [
        { command: "sylo app run --tool google-docs.read --arg document=1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", description: "Read a document." },
      ],
      mapper: "google-docs.read@1",
      arguments: (values) => ({ document_id: values.document }),
      map: documentWords,
      failed: { code: "not_found", message: "Google Docs has no document of that id the person can see.", hint: "Take an id from google-docs.search." },
    },
    {
      name: "google-docs.write",
      class: "draft",
      reaches: "self",
      summary: "Write a new document in the person's Google Docs, from Markdown.",
      description: "It lands in their Drive, shared with no one. The person can change or remove it there.",
      args: [
        { name: "title", type: "string", description: "The document's title.", required: true, maxLength: 200 },
        { name: "text", type: "string", description: "What it says, as Markdown.", maxLength: 20000 },
      ],
      output: { maxChars: 500 },
      examples: [{ command: 'sylo app draft --tool google-docs.write --arg "title=Trip plan" --arg "text=# Day 1"', description: "Start a trip plan." }],
      mapper: "google-docs.write@1",
      written: (values) => [String(values.title), ...lineWords(values.text)],
      arguments: (values) => ({ title: values.title, ...(values.text === undefined ? {} : { markdown_text: values.text }) }),
      map: createdWords,
    },
  ],
};
