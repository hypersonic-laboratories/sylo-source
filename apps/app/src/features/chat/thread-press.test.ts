// What a press under one of the person's messages does, by whose thread the message is in (./send-foot.ts `pressFor`): a coding session's Retry and Try now
// both act on that session's send, and never on the main chat's connection.
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { pressFor } from "./send-foot";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const messages = fs.readFileSync(filePathOf(new URL("./Messages.tsx", import.meta.url)), "utf8");
const newThread = fs.readFileSync(filePathOf(new URL("../../apps/code/NewThread.tsx", import.meta.url)), "utf8");

describe("a press under a message", () => {
  it("in a coding session's thread, Try now and Retry both call the thread's own send and never the chat's connection", () => {
    const resend = vi.fn();
    const chat = { resend: vi.fn(), reach: vi.fn() };
    pressFor({ resend }, chat, "try_now", "row-1");
    pressFor({ resend }, chat, "retry", "row-1");
    expect(resend).toHaveBeenCalledTimes(2);
    expect(resend).toHaveBeenNthCalledWith(1, "row-1");
    expect(resend).toHaveBeenNthCalledWith(2, "row-1");
    expect(chat.reach).not.toHaveBeenCalled();
    expect(chat.resend).not.toHaveBeenCalled();
  });

  it("in Chat, Retry sends the message again and Try now asks the connection to reach your Sylo", () => {
    const chat = { resend: vi.fn(), reach: vi.fn() };
    pressFor({ resend: undefined }, chat, "retry", "row-2");
    pressFor({ resend: undefined }, chat, "try_now", "row-2");
    expect(chat.resend).toHaveBeenCalledWith("row-2");
    expect(chat.reach).toHaveBeenCalledTimes(1);
  });

  it("is the only way the row presses: the row never calls the chat's reconnect itself", () => {
    expect(messages).toContain('pressFor(scope, CHAT_PRESS, "try_now", item.id)');
    expect(messages).toContain('pressFor(scope, CHAT_PRESS, "retry", item.id)');
    // reachLive is named once, as the chat's own press, never called from a row
    expect(messages.match(/reachLive\(/g) ?? []).toEqual([]);
  });

  it("under the starting bubble of a new Remote session, Try now acts on the start's connection rather than doing nothing", () => {
    expect(newThread).not.toMatch(/resend:\s*\(\)\s*=>\s*\{\s*\}/);
    expect(newThread).toContain("draft, resend: () => reachLive()");
  });
});
