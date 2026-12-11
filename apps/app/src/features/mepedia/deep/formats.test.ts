// What each service's export is reduced to: only what the person wrote, from the branch a conversation ended on, with the service read from the shape.
import { describe, expect, it } from "vitest";

import { CHATGPT, CLAUDE, CLAUDE_DESIGN, CLAUDE_MEMORY, chatgptTalk, GEMINI, HERMES_LINES } from "./export.fixtures";
import { takeJson, takeJsonLines } from "./formats";

const words = (taken: ReturnType<typeof takeJson>) => taken?.talks.flatMap((talk) => talk.said.map((said) => said.text));

describe("ChatGPT's conversations", () => {
  it("keeps the person's messages on the branch the conversation ended on, in order, and nothing else", () => {
    const taken = takeJson(CHATGPT);
    expect(taken?.service).toBe("chatgpt");
    expect(taken?.talks[0]?.said.map((s) => s.text)).toEqual([
      "I'm moving to Porto in March and I work as a nurse.",
      "Which neighbourhood is quiet, near the hospital?",
    ]);
    // the edited message's first try, the replies, the custom instructions and the empty system node are not the person's words here
    expect(words(taken)?.join(" ")).not.toMatch(/first try|Boavista|Custom instructions|Congratulations/);
    expect(taken?.messages).toBe(3);
  });

  it("dates a message by its own time, in milliseconds", () => {
    expect(takeJson(CHATGPT)?.talks[0]?.said[0]?.at).toBe(1_760_000_100_000);
  });
});

describe("Claude's conversations, memories and design chats", () => {
  it("keeps what the human wrote, from the text or from its content blocks", () => {
    const taken = takeJson(CLAUDE);
    expect(taken?.service).toBe("claude");
    expect(words(taken)).toEqual(["My daughter is allergic to peanuts, so nothing with nuts please.", "I cook for four on weeknights."]);
  });

  it("reads its own memory as notes, the files with their paths", () => {
    const taken = takeJson(CLAUDE_MEMORY);
    expect(taken?.service).toBe("claude");
    expect(taken?.talks).toEqual([]);
    expect(taken?.memory).toEqual([
      "The person lives in Lisbon.\nThey cook for four on weeknights.",
      "Project Alder is a bakery app.",
      "=== /people/sam.md ===\nSam is a friend from university.",
    ]);
  });

  it("reads a design chat's user messages out of their wrapper", () => {
    expect(words(takeJson(CLAUDE_DESIGN))).toEqual(["I run a small bakery called Alder."]);
  });
});

describe("Gemini's activity and Hermes's sessions", () => {
  it("takes the prompts of Gemini's activity, without the word that starts each", () => {
    const taken = takeJson(GEMINI);
    expect(taken?.service).toBe("gemini");
    expect(words(taken)).toEqual(["I have two cats called Mo and Bo"]);
  });

  it("takes a Hermes export line by line, skipping what is not a session, and a message's content as a string or as blocks", () => {
    const taken = takeJsonLines(HERMES_LINES);
    expect(taken?.service).toBe("hermes");
    expect(words(taken)).toEqual(["I keep my notes in Obsidian.", "My server is a small Hetzner box."]);
    expect(takeJsonLines("nothing\nhere")).toBeUndefined();
  });
});

describe("the reply each message answers", () => {
  const replies = (taken: ReturnType<typeof takeJson>) => taken?.talks.flatMap((talk) => talk.said.map((said) => said.reply));

  it("is the assistant's message before it, on the branch the conversation ended on, in ChatGPT's export", () => {
    // the first message follows none; the second follows "Congratulations!", not the edited message's first try or anything the person wrote
    expect(replies(takeJson(CHATGPT))).toEqual([undefined, "Congratulations! Here is a long answer about Porto.", undefined]);
  });

  it("is the assistant's message before it in Claude's conversations and design chats, and in a Hermes session", () => {
    expect(replies(takeJson(CLAUDE))).toEqual([undefined, "Of course. Here is a nut-free plan."]);
    expect(replies(takeJson(CLAUDE_DESIGN))).toEqual([undefined]);
    const hermes = takeJson([
      {
        id: "s",
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "Hello." },
          { role: "tool", content: "x" },
          { role: "user", content: "again" },
        ],
      },
    ]);
    expect(replies(hermes)).toEqual([undefined, "Hello."]);
  });

  it("is none for Gemini's activity, which holds the prompts alone", () => {
    expect(replies(takeJson(GEMINI))).toEqual([undefined]);
  });

  it("holds the start of a long reply as it was written, not the whole of it", () => {
    const long = "x".repeat(5000);
    const taken = takeJson([
      {
        id: "s",
        messages: [
          { role: "assistant", content: long },
          { role: "user", content: "ok then" },
        ],
      },
    ]);
    expect(Array.from(taken?.talks[0]?.said[0]?.reply ?? "")).toHaveLength(1000);
  });
});

describe("the other side's answer to each message", () => {
  // the answers are read only when asked for: on a connection that said history_replies (./read-export)
  const read = (value: unknown) => takeJson(value, { answers: true });
  const readLines = (text: string) => takeJsonLines(text, { answers: true });
  const answers = (taken: ReturnType<typeof takeJson>) => taken?.talks.flatMap((talk) => talk.said.map((said) => said.answer));

  it("is the assistant's messages after it on ChatGPT's branch, up to the person's next, and none for a message nothing answered", () => {
    // Break: answers never read from the mapping path, or read from a branch the conversation did not end on ("first try").
    expect(answers(read(CHATGPT))).toEqual(["Congratulations! Here is a long answer about Porto.", "Try Boavista.", undefined]);
  });

  it("joins every message the assistant showed with a blank line, and leaves out its tool calls, the tools' output, its thinking and what it hid", () => {
    // Break: a tool call, a tool's output or the model's thinking carried as if the person had been told it.
    const taken = read([
      chatgptTalk(
        "Rome",
        1_760_000_000,
        [
          { id: "a", role: "user", parts: ["Where should we eat in Rome?"], at: 1_760_000_100 },
          { id: "b", parent: "a", role: "assistant", type: "thoughts", parts: ["thinking about Rome"] },
          { id: "c", parent: "b", role: "assistant", type: "code", parts: ["search('rome food')"] },
          { id: "d", parent: "c", role: "tool", parts: ["RESULTS PAGE"] },
          { id: "e", parent: "d", role: "assistant", parts: ["Try Roscioli near Campo de' Fiori."] },
          { id: "f", parent: "e", role: "assistant", parts: ["Book ahead."] },
          { id: "g", parent: "f", role: "user", parts: ["Thanks!"], at: 1_760_000_200 },
          { id: "h", parent: "g", role: "assistant", parts: ["Enjoy your trip."] },
        ],
        "h",
      ),
    ]);
    expect(answers(taken)).toEqual(["Try Roscioli near Campo de' Fiori.\n\nBook ahead.", "Enjoy your trip."]);
  });

  it("is the assistant's text in Claude's conversations and design chats, never its thinking or its tool use", () => {
    // Break: Claude's answers not read, or its thinking and tool blocks read as what it said.
    expect(answers(read(CLAUDE))).toEqual(["Of course. Here is a nut-free plan.", undefined]);
    expect(answers(read(CLAUDE_DESIGN))).toEqual(["Nice."]);
    const blocks = read([
      {
        uuid: "44444444-4444-4444-8444-444444444444",
        chat_messages: [
          { sender: "human", text: "A book for a long flight?", created_at: "2026-03-02T10:00:05.000Z", content: [] },
          {
            sender: "assistant",
            text: "",
            created_at: "2026-03-02T10:00:09.000Z",
            content: [
              { type: "thinking", thinking: "They want fiction." },
              { type: "tool_use", name: "web_search", input: { query: "long novels" } },
              { type: "tool_result", content: [{ type: "text", text: "SEARCH RESULTS" }] },
              { type: "text", text: "Try Piranesi by Susanna Clarke." },
            ],
          },
        ],
      },
    ]);
    expect(answers(blocks)).toEqual(["Try Piranesi by Susanna Clarke."]);
  });

  it("is the assistant's messages in a Hermes session, not the tools'", () => {
    // Break: a Hermes session's answers not read, or a tool's output read as one.
    expect(answers(readLines(HERMES_LINES))).toEqual(["Noted.", undefined]);
    const hermes = read([
      {
        id: "s",
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "Hello." },
          { role: "tool", content: "TOOL OUTPUT" },
          { role: "assistant", content: [{ type: "text", text: "How can I help?" }] },
          { role: "user", content: "again" },
        ],
      },
    ]);
    expect(answers(hermes)).toEqual(["Hello.\n\nHow can I help?", undefined]);
  });

  it("is Gemini's response where its activity holds one, as text, and none where it does not", () => {
    // Break: Gemini's response in the activity never read, or read with its markup.
    const taken = read([
      {
        header: "Gemini Apps",
        title: "Prompted Best time to see the tulips in Lisse?",
        time: "2026-05-01T08:00:00.000Z",
        products: ["Gemini Apps"],
        safeHtmlItem: [{ html: "<p>Mid-April, at Keukenhof.</p><p>Go early &amp; avoid weekends.</p>" }],
      },
    ]);
    expect(answers(taken)).toEqual(["Mid-April, at Keukenhof.\nGo early & avoid weekends."]);
    expect(answers(read(GEMINI))).toEqual([undefined]);
  });

  it("ends at the person's next message even when that message is left out, and reads no more than its cap of a long answer", () => {
    // Break: an answer carried past the person's next message onto the wrong one, or a huge answer held whole while the export is open.
    const taken = read([
      {
        id: "s",
        messages: [
          { role: "user", content: "first" },
          { role: "assistant", content: "x".repeat(20_000) },
          { role: "user", content: "   " },
          { role: "assistant", content: "answers the empty message" },
        ],
      },
    ]);
    const said = taken?.talks[0]?.said ?? [];
    expect(said).toHaveLength(1);
    expect(Array.from(said[0]?.answer ?? "")).toHaveLength(8000);
  });
  it("reads none unless asked, so an import to a Sylo that keeps no answer pays nothing for them", () => {
    // Break: every import reads every answer (and builds a second body) though the connection never said history_replies.
    const plain = (taken: ReturnType<typeof takeJson>) => taken?.talks.flatMap((talk) => talk.said.map((said) => "answer" in said));
    expect(plain(takeJson(CHATGPT))).toEqual([false, false, false]);
    expect(plain(takeJson(CLAUDE))).toEqual([false, false]);
    expect(plain(takeJsonLines(HERMES_LINES))).toEqual([false, false]);
  });

  it("leaves out ChatGPT's text to a tool and the text it hid from the conversation", () => {
    // Break: a memory write (recipient "bio") or a hidden message carried as something the person was told.
    const taken = read([
      chatgptTalk(
        "Plans",
        1_760_000_000,
        [
          { id: "a", role: "user", parts: ["Remember I'm vegetarian. Where can I eat in Porto?"], at: 1_760_000_100 },
          { id: "b", parent: "a", role: "assistant", recipient: "bio", parts: ["User is vegetarian."] },
          { id: "c", parent: "b", role: "assistant", hidden: true, parts: ["HIDDEN CONTEXT"] },
          { id: "d", parent: "c", role: "assistant", recipient: "all", parts: ["Try Da Terra in Baixa."] },
        ],
        "d",
      ),
    ]);
    expect(answers(taken)).toEqual(["Try Da Terra in Baixa."]);
  });

  it("ends at a message the person's app sent for them mid-chat, which is not theirs to keep, so nothing after it joins the answer before", () => {
    // Break: the assistant's words after a system message or new custom instructions put on the person's message before them.
    const taken = read([
      chatgptTalk(
        "Mid",
        1_760_000_000,
        [
          { id: "a", role: "user", parts: ["Plan my Saturday."], at: 1_760_000_100 },
          { id: "b", parent: "a", role: "assistant", parts: ["Morning run, then the market."] },
          { id: "c", parent: "b", role: "user", type: "user_editable_context", parts: ["Custom instructions: be brief"] },
          { id: "d", parent: "c", role: "assistant", parts: ["Noted, I will be brief."] },
          { id: "e", parent: "d", role: "user", parts: ["And Sunday?"], at: 1_760_000_300 },
          { id: "f", parent: "e", role: "assistant", parts: ["Rest."] },
        ],
        "f",
      ),
    ]);
    expect(answers(taken)).toEqual(["Morning run, then the market.", "Rest."]);
  });
});

describe("what is none of them", () => {
  it("is nothing: an account file, an empty list, a plain value", () => {
    expect(takeJson({ id: "x", email: "a@example.com" })).toBeUndefined();
    expect(takeJson([])).toBeUndefined();
    expect(takeJson([{ login: "2026-01-01" }])).toBeUndefined();
    expect(takeJson("text")).toBeUndefined();
  });
});
