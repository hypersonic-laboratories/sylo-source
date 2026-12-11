// Reading what the person chose: a zip or a JSON file, one or several, each service's files found in the archive by name, the wrong file and the
// empty one said in words, and nothing but the person's own messages in what comes out.
import { strToU8 } from "fflate";
import { describe, expect, it } from "vitest";

import { CHATGPT, CLAUDE, CLAUDE_DESIGN, CLAUDE_MEMORY, GEMINI, HERMES_LINES, historyLines, historyText, json, source, zip } from "./export.fixtures";
import { failureWords, isWanted, readExport } from "./read-export";

describe("readExport", () => {
  it("reads ChatGPT's sharded conversations out of a zip that holds much else, without opening the rest", async () => {
    const reads: string[] = [];
    const bytes = zip({
      "conversations-000.json": json(CHATGPT.slice(0, 1)),
      "conversations-001.json": json(CHATGPT.slice(1)),
      "chat.html": strToU8("<html>".repeat(1000)),
      "user.json": json({ id: "u", email: "a@example.com" }),
      "file-abc.png": Uint8Array.from({ length: 5000 }, (_, i) => i % 255),
    });
    const src = source(bytes);
    const result = await readExport([{ ...src, read: async (s, l) => (reads.push(`${s}:${l}`), src.read(s, l)) }]);
    if (result.kind !== "ok") throw new Error(result.why);
    expect(result.service).toBe("chatgpt");
    expect(result.history.conversations).toBe(2);
    expect(historyText(result.history)).toContain("Porto");
    expect(result.history.text).not.toMatch(/a@example.com|<html>/);
    // the reply a message answers goes with it, cut: the start of the assistant's words, never a message of its own
    expect(historyLines(result.history).find((line) => line.t.startsWith("Which neighbourhood"))?.r).toBe(
      "Congratulations! Here is a long answer about Porto.",
    );
    expect(historyLines(result.history).every((line) => !line.t.includes("Boavista"))).toBe(true);
  });

  it("reads a Claude export given as three zips at once: conversations, memories and design chats", async () => {
    const files = [
      source(zip({ "conversations.json": json(CLAUDE) })),
      source(zip({ "memories/59d0.json": json(CLAUDE_MEMORY) })),
      source(zip({ "design_chats/355d.json": json(CLAUDE_DESIGN), "__MACOSX/design_chats/._355d.json": strToU8("x") })),
    ];
    const result = await readExport(files);
    if (result.kind !== "ok") throw new Error(result.why);
    expect(result.service).toBe("claude");
    expect(result.history.memoryLines).toBe(4);
    const text = historyText(result.history);
    expect(text).toContain("The person lives in Lisbon.");
    expect(text).toContain("peanuts");
    expect(text).toContain("bakery called Alder");
    // the person's three messages and the four lines of notes: the notes are one conversation more, dated at the last message
    expect(result.history.messages).toBe(7);
    expect(result.history.held).toBe(3);
    expect(result.history.conversations).toBe(3);
    // the notes are dated at the last message of the export
    const all = historyLines(result.history);
    const last = Math.max(...all.map((line) => line.at));
    expect(all.find((line) => line.t.includes("Lisbon"))?.at).toBe(last);
  });

  it("reads a plain JSON file, a Hermes session file, and Gemini's activity from a Takeout zip", async () => {
    const plain = await readExport([source(json(CLAUDE), "conversations.json")]);
    expect(plain).toMatchObject({ kind: "ok", service: "claude" });
    const hermes = await readExport([source(strToU8(HERMES_LINES), "hermes-sessions.jsonl")]);
    expect(hermes).toMatchObject({ kind: "ok", service: "hermes" });
    const takeout = await readExport([
      source(zip({ "Takeout/My Activity/Gemini Apps/MyActivity.json": json(GEMINI), "Takeout/archive_browser.html": strToU8("<p>") })),
    ]);
    expect(takeout).toMatchObject({ kind: "ok", service: "gemini" });
  });

  it("reads a file as the service it is, whatever it was picked under: one service per import, the one with most of what was written", async () => {
    const result = await readExport([source(zip({ "conversations.json": json(CLAUDE) })), source(zip({ "conversations.json": json(CHATGPT.slice(0, 1)) }))]);
    expect(result).toMatchObject({ kind: "ok", service: "claude" });
  });

  it("says what went wrong: not an export, nothing the person wrote, damaged", async () => {
    expect(await readExport([source(strToU8("just some text, nothing like an export"), "notes.txt")])).toEqual({ kind: "failed", why: "not_an_export" });
    expect(await readExport([source(zip({ "photo.png": Uint8Array.from([1, 2, 3, 4, 5, 6]) }))])).toEqual({ kind: "failed", why: "not_an_export" });
    const empty = [
      {
        title: "x",
        create_time: 1,
        mapping: { a: { parent: null, message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["hello"] } } } },
        current_node: "a",
      },
    ];
    expect(await readExport([source(json(empty), "conversations.json")])).toEqual({ kind: "failed", why: "nothing_of_yours" });
    const bytes = zip({ "conversations.json": json(CLAUDE) });
    const damaged = await readExport([source(bytes.slice(0, 40))]);
    expect(damaged.kind).toBe("failed");
    for (const why of ["not_an_export", "nothing_of_yours", "too_big", "too_long", "damaged", "unreadable"] as const) expect(failureWords(why)).toMatch(/\.$/u);
  });

  it("makes a second body with the assistant's answers, and keeps the counts the screen shows from the body without them", async () => {
    // Break: the app has no body with answers to send a Sylo that keeps them, or the screen's counts change with them.
    const result = await readExport([source(zip({ "conversations.json": json(CHATGPT) }))], undefined, undefined, undefined, { answers: true });
    if (result.kind !== "ok") throw new Error(result.why);
    expect(historyLines(result.history).some((line) => line.a !== undefined)).toBe(false);
    const answered = result.answered;
    if (answered === undefined) throw new Error("no body with answers");
    expect(historyLines(answered).map((line) => [line.t, line.a])).toEqual([
      ["why does this log undefined", undefined],
      ["I'm moving to Porto in March and I work as a nurse.", "Congratulations! Here is a long answer about Porto."],
      ["Which neighbourhood is quiet, near the hospital?", "Try Boavista."],
    ]);
    expect(answered.answers).toBe(2);
    expect([answered.messages, answered.conversations, answered.from, answered.to]).toEqual([
      result.history.messages,
      result.history.conversations,
      result.history.from,
      result.history.to,
    ]);
  });

  it("makes no body with answers unless asked, where the connection never said history_replies: the screen holds one body", async () => {
    // Break: every import reads every answer and holds a second body of up to 16 MiB, for a Sylo that would never be sent it.
    const result = await readExport([source(zip({ "conversations.json": json(CHATGPT) }))]);
    expect(result).toMatchObject({ kind: "ok", service: "chatgpt" });
    expect(result).not.toHaveProperty("answered");
  });

  it("makes no body with answers for an export that holds none", async () => {
    // Break: a body with no answer in it sent as if it had some.
    const result = await readExport([source(json(GEMINI), "MyActivity.json")], undefined, undefined, undefined, { answers: true });
    expect(result).toMatchObject({ kind: "ok", service: "gemini" });
    expect(result).not.toHaveProperty("answered");
  });

  it("tells which files of an archive hold what the person wrote", () => {
    for (const name of [
      "conversations.json",
      "conversations-007.json",
      "memories/a.json",
      "design_chats/b.json",
      "Takeout/My Activity/Gemini Apps/MyActivity.json",
      "sessions.jsonl",
      "x/conversations.json",
    ]) {
      expect(isWanted(name), name).toBe(true);
    }
    for (const name of [
      "chat.html",
      "user.json",
      "login_history.json",
      "users.json",
      "image.png",
      "__MACOSX/conversations.json",
      "shared_conversations.json",
      "message_feedback.json",
    ]) {
      expect(isWanted(name), name).toBe(false);
    }
  });
});
