// Small exports in each service's shape, made of invented people, for the tests: nothing here is a real person's words.
import { parseHistory } from "@sylo/protocol/client/history";
import { strToU8, zipSync } from "fflate";

import type { ByteSource } from "./zip";

export const source = (bytes: Uint8Array, name = "export.zip"): ByteSource => ({
  name,
  size: bytes.length,
  async read(start, length) {
    return bytes.slice(start, Math.min(bytes.length, start + length));
  },
});

type Node = { id: string; parent?: string; role: string; type?: string; parts: unknown[]; at?: number; recipient?: string; hidden?: true };

/** One ChatGPT conversation: a tree of nodes, `current` the one it ended on. */
export function chatgptTalk(title: string, at: number, nodes: Node[], current: string) {
  const mapping: Record<string, unknown> = {};
  for (const n of nodes) {
    mapping[n.id] = {
      id: n.id,
      parent: n.parent ?? null,
      children: nodes.filter((c) => c.parent === n.id).map((c) => c.id),
      message: {
        id: n.id,
        author: { role: n.role },
        create_time: n.at ?? at,
        content: { content_type: n.type ?? "text", parts: n.parts },
        ...(n.recipient === undefined ? {} : { recipient: n.recipient }),
        metadata: n.hidden === true ? { is_visually_hidden_from_conversation: true } : {},
      },
    };
  }
  return { title, create_time: at, mapping, current_node: current };
}

export const CHATGPT = [
  chatgptTalk(
    "Trip",
    1_760_000_000,
    [
      { id: "a", role: "system", parts: [""] },
      { id: "b", parent: "a", role: "user", parts: ["I'm moving to Porto in March and I work as a nurse."], at: 1_760_000_100 },
      { id: "c", parent: "b", role: "assistant", parts: ["Congratulations! Here is a long answer about Porto."] },
      // an edited message: the branch the conversation ended on keeps "d2", not "d1"
      { id: "d1", parent: "c", role: "user", parts: ["Which neighbourhood is best? (first try)"], at: 1_760_000_200 },
      { id: "d2", parent: "c", role: "user", parts: ["Which neighbourhood is quiet, near the hospital?"], at: 1_760_000_300 },
      { id: "e", parent: "d2", role: "assistant", parts: ["Try Boavista."] },
      { id: "f", parent: "e", role: "user", type: "user_editable_context", parts: ["Custom instructions: be brief"] },
    ],
    "e",
  ),
  chatgptTalk("Code", 1_750_000_000, [{ id: "a", role: "user", parts: ["```js\nconst x = 1;\n```\nwhy does this log undefined"], at: 1_750_000_050 }], "a"),
];

export const CLAUDE = [
  {
    uuid: "11111111-1111-4111-8111-111111111111",
    name: "Recipes",
    created_at: "2026-03-02T10:00:00.000Z",
    chat_messages: [
      { sender: "human", text: "My daughter is allergic to peanuts, so nothing with nuts please.", created_at: "2026-03-02T10:00:05.000Z", content: [] },
      { sender: "assistant", text: "Of course. Here is a nut-free plan.", created_at: "2026-03-02T10:00:09.000Z", content: [] },
      { sender: "human", text: "", created_at: "2026-03-02T10:01:00.000Z", content: [{ type: "text", text: "I cook for four on weeknights." }] },
    ],
  },
];

export const CLAUDE_MEMORY = {
  conversations_memory: "The person lives in Lisbon.\nThey cook for four on weeknights.",
  project_memories: { p1: "Project Alder is a bakery app." },
  memory_files: [{ path: "/people/sam.md", content: "Sam is a friend from university.", updated_at: "2026-02-01T00:00:00Z" }],
  account_uuid: "22222222-2222-4222-8222-222222222222",
};

export const CLAUDE_DESIGN = {
  uuid: "33333333-3333-4333-8333-333333333333",
  title: "Logo",
  created_at: "2026-04-01T09:00:00.000Z",
  messages: [
    {
      uuid: "m1",
      role: "user",
      created_at: "2026-04-01T09:00:01.000Z",
      content: { role: "user", content: "I run a small bakery called Alder.", attachments: [] },
    },
    { uuid: "m2", role: "assistant", content: { role: "assistant", content: "Nice." } },
  ],
};

export const GEMINI = [
  { header: "Gemini Apps", title: "Prompted I have two cats called Mo and Bo", time: "2026-05-01T08:00:00.000Z", products: ["Gemini Apps"] },
  { header: "Gemini Apps", title: "Used a Gems feature", time: "2026-05-01T08:01:00.000Z", products: ["Gemini Apps"] },
];

export const HERMES_LINES = [
  JSON.stringify({
    id: "s1",
    started_at: 1_760_000_000,
    messages: [
      { role: "user", content: "I keep my notes in Obsidian." },
      { role: "assistant", content: "Noted." },
    ],
  }),
  "",
  "not json",
  JSON.stringify({ id: "s2", messages: [{ role: "user", content: [{ type: "text", text: "My server is a small Hetzner box." }] }] }),
].join("\n");

export const json = (value: unknown): Uint8Array => strToU8(JSON.stringify(value));

export function zip(files: Record<string, Uint8Array>, level: 0 | 6 = 6): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, [bytes, { level }]])));
}

/** The lines of a history body, parsed back by the protocol's own reader: the body is refused whole if it is not exactly the format. */
export function historyLines(history: { readonly text: string }) {
  const parsed = parseHistory(history.text);
  if (!parsed.ok) throw new Error(`the body is not a history: ${parsed.code}`);
  return parsed.lines;
}

/** What a history body says, one message a line, oldest first: for a test that looks for a word in it, or the lack of one. */
export const historyText = (history: { readonly text: string }): string =>
  historyLines(history)
    .map((line) => line.t)
    .join("\n");
