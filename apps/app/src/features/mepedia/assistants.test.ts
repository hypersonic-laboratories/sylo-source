// Who the import is offered from, and the prompt each is asked with: Muse has its own, as it keeps its memory in files the app knows the names of.
import { describe, expect, test } from "vitest";

import { originOf } from "../chat/paste/import-words";
import { MUSE_DATED, MUSE_REPLY } from "../chat/paste/muse-reply.fixtures";
import { ASSISTANTS, assistantOfWord, EXPORT_PROMPT, FETCHABLE, HERMES_PROMPT, IMPORT_FROM, IMPORT_PICK, MUSE_PROMPT, promptFor } from "./assistants";
import { readImport } from "./noted/import-lines";
import { NOTED_SOURCES } from "./noted/source";

describe("Muse is one of the assistants a person can bring memories in from", () => {
  test("it is offered, before the catch-all, with its site and the fixed word its lines are kept under", () => {
    expect(IMPORT_FROM).toContain("Muse");
    expect(IMPORT_FROM.at(-1)).toBe("Another app");
    expect(ASSISTANTS.Muse).toMatchObject({ id: "Muse", word: "muse", url: "https://muse.ai", domain: "muse.ai" });
    expect(NOTED_SOURCES.muse).toBe("Muse");
    expect(originOf("Muse")).toBe("muse");
  });

  test("it is pasted, not fetched: its answer is a long read of files that Sylo's browser is not asked to wait for", () => {
    expect(FETCHABLE).not.toContain("Muse");
  });
});

describe("the prompt each assistant is asked with", () => {
  test("Muse's own is the one shown for Muse, Hermes's for Hermes, and the same plain one for every other", () => {
    expect(promptFor("Muse")).toBe(MUSE_PROMPT);
    expect(promptFor("Hermes")).toBe(HERMES_PROMPT);
    for (const from of IMPORT_FROM.filter((each) => each !== "Muse" && each !== "Hermes")) {
      expect(promptFor(from), from).toBe(EXPORT_PROMPT);
    }
    expect(MUSE_PROMPT).not.toBe(EXPORT_PROMPT);
  });

  test("Muse's names the files it keeps, asks for them as they are, newest days first, with the date on each line, and leaves out what is secret", () => {
    for (const word of ["~/MEMORY.md", "~/memory/YYYY-MM-DD.md", "newest first", "~/USER.md", "~/docs/"]) {
      expect(MUSE_PROMPT, word).toContain(word);
    }
    expect(MUSE_PROMPT).toMatch(/word for word/);
    expect(MUSE_PROMPT).toMatch(/keep every date/);
    expect(MUSE_PROMPT).toMatch(/start every line of text under a note with that note's date/i);
    expect(MUSE_PROMPT).toMatch(/Leave out passwords/);
    for (const prompt of [MUSE_PROMPT, EXPORT_PROMPT]) {
      expect(prompt).toMatch(/other people's home addresses, and order, tracking and confirmation numbers/);
    }
    // the line the app reads a reply to it by (chat/paste/memory-paste MUSE_FILE)
    expect(MUSE_PROMPT).toContain('"=== <path> ==="');
  });

  test("the plain one has no files in it: no other assistant keeps its memory in any the app could name", () => {
    expect(EXPORT_PROMPT).not.toMatch(/MEMORY\.md|~\//);
  });
});

describe("a reply from Muse's prompt keeps the dates on its dated notes", () => {
  test("every line of a daily note still starts with its date once the reply is cut into lines", () => {
    const read = readImport(MUSE_REPLY);
    if (read.kind !== "lines") throw new Error(`the reply was not read: ${read.kind}`);
    for (const [day, words] of MUSE_DATED) {
      expect(read.lines, `${day} ${words}`).toContain(`${day}: ${words}`);
    }
    // and no date is made for a line of MEMORY.md, which has none
    expect(read.lines).toContain("Prefers window seats and morning flights.");
  });
});

describe("Hermes is one of the apps, and Meta AI is no longer offered", () => {
  test("the picker shows ChatGPT, Claude, Gemini, Muse, Hermes and Other, with Meta AI kept only so an import made from it still has its name", () => {
    expect(IMPORT_PICK).toEqual(["ChatGPT", "Claude", "Gemini", "Muse", "Hermes", "Another app"]);
    expect(IMPORT_PICK).not.toContain("Meta AI");
    expect(IMPORT_FROM).toContain("Meta AI");
    expect(FETCHABLE).not.toContain("Meta AI");
    expect(assistantOfWord("meta-ai")).toBe("Meta AI");
  });

  test("Hermes is kept under another app's word, which the notes call another app, and has no site to open", () => {
    expect(ASSISTANTS.Hermes).toMatchObject({ id: "Hermes", word: "paste", url: "" });
    expect(assistantOfWord("paste")).toBe("Another app");
    expect(originOf("Hermes")).toBe("unknown");
    expect(FETCHABLE).not.toContain("Hermes");
  });

  test("its prompt names the two files it keeps and the line the reply is read by, asks for them as they are, and leaves out what is secret", () => {
    for (const word of ["~/.hermes/memories/USER.md", "~/.hermes/memories/MEMORY.md", "word for word", "session search"]) {
      expect(HERMES_PROMPT, word).toContain(word);
    }
    expect(HERMES_PROMPT).toContain('"=== <path> ==="');
    expect(HERMES_PROMPT).toMatch(/Leave out passwords/);
    expect(HERMES_PROMPT).toMatch(/other people's home addresses, and order, tracking and confirmation numbers/);
  });
});
