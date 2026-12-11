// Words your Sylo sent into a session (capability `remote_by_sylo`): where a tap leads, the words around the bubble, and that the shared user row draws them as Sylo's.
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { SYLO_SENT_HINT, syloSentCaption, syloSentLabel, syloSentTarget } from "./sylo-sent";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

const from = (more: Partial<WorkSource> = {}): WorkSource => ({ app: "chat", by: "sylo", ...more });

describe("where a tap on the bubble leads (guard 6)", () => {
  it("opens the asking message of the main chat by its seq", () => {
    expect(syloSentTarget(from({ seq: 41 }))).toEqual({ kind: "message", seq: 41 });
  });
  it("opens the asking message of a side chat by its seq and thread", () => {
    expect(syloSentTarget(from({ seq: 7, thread: "side-1" }))).toEqual({ kind: "message", seq: 7, thread: "side-1" });
  });
  it("opens the task when a task sent it", () => {
    expect(syloSentTarget({ app: "tasks", by: "sylo", run: "r0123456789abcdef" })).toEqual({ kind: "task", run: "r0123456789abcdef" });
    expect(syloSentTarget(from({ run: "r1" }))).toEqual({ kind: "task", run: "r1" });
  });
  it("opens nothing when the source says nothing it can open", () => {
    expect(syloSentTarget(undefined)).toBeUndefined();
    expect(syloSentTarget(from())).toBeUndefined();
    expect(syloSentTarget({ app: "routine", by: "sylo", routine: "daily" })).toBeUndefined();
  });
  it("prefers the chat message to the task that carried it", () => {
    expect(syloSentTarget(from({ seq: 3, run: "r1" }))).toEqual({ kind: "message", seq: 3 });
  });
  it("never reads an address out of a source's words", () => {
    // the target holds only a seq, a thread and a run: nothing else of the source is carried into what opens
    const t = syloSentTarget(from({ seq: 2, thread: "t", action: "javascript:alert(1)", session: "x" }));
    expect(Object.keys(t ?? {}).sort()).toEqual(["kind", "seq", "thread"]);
  });
});

describe("the words around the bubble", () => {
  it("says who sent it, by the name the person gave their Sylo, or by 'your Sylo'", () => {
    expect(syloSentCaption("Mochi")).toBe("From Mochi");
    expect(syloSentCaption("your Sylo")).toBe("From your Sylo");
    expect(syloSentLabel("Mochi", "Run the tests again")).toBe("From Mochi: Run the tests again");
  });
  it("keeps to the copy rules", () => {
    for (const words of [syloSentCaption("Mochi"), SYLO_SENT_HINT()]) {
      expect(words).not.toMatch(/\b(agent|assistant|bot|worker)\b/i);
      expect(words).not.toContain("—");
    }
  });
});

describe("the shared user row draws a Sylo-sent line as Sylo's and no other (guard 2b)", () => {
  const messages = read("./Messages.tsx");
  const remote = read("../../apps/code/thread/Row.tsx");
  const remoteItems = read("../../apps/code/thread/items.ts");
  it("chooses in UserBubble itself, by the item's mark, with no hook of its own", () => {
    const at = messages.indexOf("export const UserBubble = memo(function UserBubble");
    expect(at).toBeGreaterThan(0);
    const body = messages.slice(at, messages.indexOf("});", at));
    expect(body).toContain("item.bySylo ? <SyloSentRow item={item} /> : <PersonBubble item={item} thumbs={thumbs} />");
    expect(body).not.toMatch(/\buse[A-Z]/);
  });
  it("leaves the person's bubble to PersonBubble, which nothing else draws", () => {
    expect(messages).toMatch(/const PersonBubble = memo\(function PersonBubble/);
    expect(messages).not.toMatch(/export const PersonBubble/);
  });
  it("lets the Remote thread keep drawing UserBubble, and hands it the marks", () => {
    expect(remote).toMatch(/l\.item\.bySylo \?\s*\(?\s*<UserBubble item=\{l\.item\} thumbs \/>/);
    expect(remoteItems).toContain("...(row.bySylo ? { bySylo: {} } : null)");
  });
});
