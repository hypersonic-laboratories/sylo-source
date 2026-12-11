// What the loop takes from pi, checked on every upgrade, since pi changes its API in patch releases: its entry points load with the provider SDKs
// the workspace removes, and an Agent streams, runs a tool and takes steering through the stream function it's given. No network.
import { Agent, type AgentEvent, type AgentTool, type StreamFn } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, type AssistantMessageEvent, createAssistantMessageEventStream, type Message } from "@earendil-works/pi-ai";
import { describe, expect, test } from "vitest";

const USAGE: AssistantMessage["usage"] = {
  input: 10,
  output: 2,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

type Reply = AssistantMessage & { stopReason: "stop" | "toolUse" };

function assistant(content: AssistantMessage["content"], stopReason: Reply["stopReason"]): Reply {
  return { role: "assistant", content, api: "openai-completions", provider: "test", model: "test", usage: USAGE, stopReason, timestamp: 0 };
}

/** The events a provider stream sends for `message`, each content block opened, filled and closed in order. */
function eventsOf(message: Reply): AssistantMessageEvent[] {
  const partial = { ...message, content: [] };
  const events: AssistantMessageEvent[] = [{ type: "start", partial }];
  for (const [contentIndex, block] of message.content.entries()) {
    if (block.type === "text") {
      events.push({ type: "text_start", contentIndex, partial });
      events.push({ type: "text_delta", contentIndex, delta: block.text, partial });
      events.push({ type: "text_end", contentIndex, content: block.text, partial });
    } else if (block.type === "toolCall") {
      events.push({ type: "toolcall_start", contentIndex, partial });
      events.push({ type: "toolcall_end", contentIndex, toolCall: block, partial });
    }
  }
  events.push({ type: "done", reason: message.stopReason, message });
  return events;
}

/** A stream function answering each call with the next reply, and recording the transcript each call was given. */
function scripted(...replies: Reply[]): { streamFn: StreamFn; seen: Message[][] } {
  const seen: Message[][] = [];
  const streamFn: StreamFn = (_model, context) => {
    seen.push([...context.messages]);
    const stream = createAssistantMessageEventStream();
    const reply = replies[seen.length - 1];
    queueMicrotask(() => {
      for (const event of reply === undefined ? [] : eventsOf(reply)) {
        stream.push(event);
      }
      stream.end();
    });
    return stream;
  };
  return { streamFn, seen };
}

const COMMAND_SCHEMA = {
  type: "object",
  properties: { command: { type: "string", description: "The command line." } },
  required: ["command"],
  additionalProperties: false,
};

function textOf(message: Message | undefined): string {
  if (message === undefined || message.role === "system" || typeof message.content === "string") {
    return typeof message?.content === "string" ? message.content : "";
  }
  return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

describe("pi", () => {
  test("an Agent streams a reply through the stream function it's given", async () => {
    const { streamFn, seen } = scripted(assistant([{ type: "text", text: "Hello there" }], "stop"));
    const agent = new Agent({ streamFn, initialState: { systemPrompt: "Be brief." } });
    const deltas: string[] = [];
    agent.subscribe((event: AgentEvent) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        deltas.push(event.assistantMessageEvent.delta);
      }
    });
    await agent.prompt("hi");
    expect(deltas).toEqual(["Hello there"]);
    expect(seen[0]?.map((message) => message.role)).toEqual(["system", "user"]);
    expect(textOf(agent.state.messages.at(-1))).toBe("Hello there");
  });

  test("runs the tool the model calls, sends its result back, and takes steering at the next step", async () => {
    const { streamFn, seen } = scripted(
      assistant([{ type: "toolCall", id: "call-1", name: "sylo", arguments: { command: "sylo help" } }], "toolUse"),
      assistant([{ type: "text", text: "Done." }], "stop"),
    );
    const commands: unknown[] = [];
    const agent = new Agent({ streamFn });
    const tool: AgentTool = {
      name: "sylo",
      label: "sylo",
      description: "Run one sylo command line.",
      parameters: COMMAND_SCHEMA,
      execute: async (_id, params) => {
        commands.push(params);
        agent.steer({ role: "user", content: "and tomorrow?", timestamp: 1 });
        return { content: [{ type: "text", text: "the index" }], details: undefined };
      },
    };
    agent.state.tools = [tool];
    await agent.prompt("what's on?");
    expect(commands).toEqual([{ command: "sylo help" }]);
    const second = seen[1] ?? [];
    expect(second.map((message) => message.role).slice(-3)).toEqual(["assistant", "toolResult", "user"]);
    expect(textOf(second.at(-2))).toBe("the index");
    expect(textOf(second.at(-1))).toBe("and tomorrow?");
  });
});
