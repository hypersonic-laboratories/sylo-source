// The whole account's notes.md is the notes as Mepedia's own export writes them: the same text, word for word, for the same notes in
// the order Mepedia lists them (newest first), with topics, lines of their own, every author, a source and a change among them.
import type { NoteSubjectKind } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import type { ExportNote } from "../../../core/export/payloads";
import { notesInOrder, notesMarkdown } from "../../../core/export/writing";
import { exportMarkdown } from "../../mepedia/noted/export";
import type { NotedLine } from "../../mepedia/noted/source";

const NOW = Date.UTC(2026, 9, 14, 9, 0, 0);
const DAY = 86_400_000;

const NOTES: ExportNote[] = [
  { store: "s", id: 1, at: NOW - 9 * DAY, by: "you", text: "Allergic to penicillin", topic: "Health" },
  { store: "s", id: 2, at: NOW - 2 * DAY, by: "sylo", text: "Prefers mornings\nbut not before 8", changed: NOW - DAY },
  { store: "s", id: 3, at: NOW - 5 * DAY, by: "import", text: "Lives in Lisbon", from: "ChatGPT", topic: "Home" },
  { store: "s", id: 4, at: NOW - 3 * DAY, by: "import", text: "Has a cat", topic: "Home" },
  { store: "s", id: 5, at: NOW - 3 * DAY, by: "sylo", text: "Runs on Sundays", topic: "Health" },
  // who or what a note is about, said under it as Mepedia's export says it: every kind's word among them
  {
    store: "s",
    id: 6,
    at: NOW - 4 * DAY,
    by: "sylo",
    text: "Ana moved to Lisbon",
    about: [
      { name: "Ana", kind: "person" },
      { name: "Lisbon", kind: "place" },
      { name: "Rex", kind: "pet" },
    ],
  },
  {
    store: "s",
    id: 7,
    at: NOW - 6 * DAY,
    by: "you",
    text: "Works at Acme",
    topic: "Work",
    about: [
      { name: "Acme", kind: "org" },
      { name: "Atlas", kind: "project" },
      { name: "Offsite", kind: "event" },
    ],
  },
  {
    store: "s",
    id: 8,
    at: NOW - 7 * DAY,
    by: "sylo",
    text: "Chose the slower lease",
    about: [
      { name: "Lease", kind: "decision" },
      { name: "Stoicism", kind: "concept" },
      { name: "Dune", kind: "work" },
    ],
  },
  { store: "s", id: 9, at: NOW - 8 * DAY, by: "sylo", text: "Climbs on Tuesdays", about: [{ name: "Climbing", kind: "interest" }] },
];

describe("notes.md", () => {
  it("is Mepedia's own Markdown export of the same facts", () => {
    const ordered = notesInOrder(NOTES);
    const lines: NotedLine[] = ordered.map((note) => ({
      id: String(note.id),
      text: note.text,
      at: note.at,
      by: note.by,
      ...(note.changed === undefined ? {} : { changed: note.changed }),
      ...(note.topic === undefined ? {} : { topic: note.topic }),
      ...(note.from === undefined ? {} : { from: note.from }),
      ...(note.about === undefined ? {} : { about: note.about.map(({ name, kind }) => ({ name, kind: kind as NoteSubjectKind })) }),
    }));
    expect(notesMarkdown(ordered, NOW)).toBe(exportMarkdown(lines, NOW));
    expect(ordered.map((note) => note.id)).toEqual([2, 5, 4, 6, 3, 7, 8, 9, 1]);
  });

  it("says nothing is noted the way Mepedia does", () => {
    expect(notesMarkdown([], NOW)).toBe(exportMarkdown([], NOW));
  });
});
