import { describe, expect, it } from "vitest";
import { type Known, parseInput } from "./commands.ts";

const NOTE_USAGE = "/notes [more] · /note add <text> · /note edit <id> <text> · /note topic <id> [topic] · /note remove <id> [id ...] · /note restore <id>";

const PAGE_USAGE = "/pages [more] · /page <id or kind/name>";

const known: Known = { isRun: (id) => id === "run-1", isCard: (id) => id === "card-1" };

describe("typed lines", () => {
  it.each([
    ["   ", { kind: "nothing" }],
    ["  hello there ", { kind: "send", text: "hello there" }],
    ["//etc/hosts is a file", { kind: "send", text: "/etc/hosts is a file" }],
    ["/stop", { kind: "stop" }],
    ["/stop run-1", { kind: "stop", runId: "run-1" }],
    ["/steer only  Saturdays", { kind: "steer", text: "only  Saturdays" }],
    ["/steer run-1 only Saturdays", { kind: "steer", text: "only Saturdays", runId: "run-1" }],
    ["/steer run-1", { kind: "steer", text: "run-1" }],
    ["/steer", { kind: "usage", usage: "/steer [run] <text>" }],
    ["/name Sy", { kind: "name", name: "Sy", character: "hedgehog" }],
    ["/name Sy fox", { kind: "name", name: "Sy", character: "fox" }],
    ["/name", { kind: "usage", usage: "/name <name> [character], for example /name Sy hedgehog" }],
    ["/apps add remote", { kind: "apps_add", app: "remote" }],
    ["/apps add", { kind: "usage", usage: "/apps add <app>, for example /apps add remote" }],
    ["/apps remove remote", { kind: "usage", usage: "/apps add <app>, for example /apps add remote" }],
    ["/card 2", { kind: "card", choices: [2] }],
    ["/card card-1 1 3", { kind: "card", choices: [1, 3], cardId: "card-1" }],
    ["/card two", { kind: "usage", usage: "/card [card] <number> [number ...]" }],
    ["/card", { kind: "usage", usage: "/card [card] <number> [number ...]" }],
    ["/pages", { kind: "pages", more: false }],
    ["/pages more", { kind: "pages", more: true }],
    ["/pages more please", { kind: "usage", usage: PAGE_USAGE }],
    ["/page person/ana-lima", { kind: "page", which: { address: "person/ana-lima" } }],
    ["/page AAECAwQFBgcICQoLDA0ODw", { kind: "page", which: { page: "AAECAwQFBgcICQoLDA0ODw" } }],
    ["/page", { kind: "usage", usage: PAGE_USAGE }],
    ["/page Ana Lima", { kind: "usage", usage: PAGE_USAGE }],
    ["/page person/Ana", { kind: "usage", usage: PAGE_USAGE }],
    ["/notes", { kind: "notes", more: false }],
    ["/notes more", { kind: "notes", more: true }],
    ["/notes all", { kind: "usage", usage: NOTE_USAGE }],
    ["/note add The spare key  is with Ana", { kind: "note_add", text: "The spare key  is with Ana" }],
    ["/note add", { kind: "usage", usage: NOTE_USAGE }],
    ["/note edit 7 The spare key is with Ben", { kind: "note_edit", note: 7, text: "The spare key is with Ben" }],
    ["/note edit seven words", { kind: "usage", usage: NOTE_USAGE }],
    ["/note edit 7", { kind: "usage", usage: NOTE_USAGE }],
    ["/note topic 7 Home", { kind: "note_topic", note: 7, topic: "Home" }],
    ["/note topic 7", { kind: "note_topic", note: 7 }],
    ["/note remove 7 3", { kind: "note_remove", notes: [7, 3] }],
    ["/note remove 7 all", { kind: "usage", usage: NOTE_USAGE }],
    ["/note remove 0", { kind: "usage", usage: NOTE_USAGE }],
    ["/note restore 7", { kind: "note_restore", note: 7 }],
    ["/note restore 7 8", { kind: "usage", usage: NOTE_USAGE }],
    ["/note forget 7", { kind: "usage", usage: NOTE_USAGE }],
    ["/note constructor 7", { kind: "usage", usage: NOTE_USAGE }],
    ["/note", { kind: "usage", usage: NOTE_USAGE }],
    ["/HELP", { kind: "help" }],
    ["/quit", { kind: "quit" }],
    ["/dance", { kind: "unknown", name: "/dance" }],
  ])("reads %j", (line, expected) => {
    expect(parseInput(line, known)).toEqual(expected);
  });
});
