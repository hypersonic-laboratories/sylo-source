// What the person said, out of the program's own framing of a message from another session. The lines are the host's own transcript fixtures (real lines of the
// envelope), read here, so the app and the host agree on the shape.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";
import { wordsOf } from "./outbox";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const host = "../../../../../desktop/src-tauri/host-core";
const lines = (path: string): { type?: string; message?: { content?: unknown } }[] =>
  fs
    .readFileSync(filePathOf(new URL(`${host}/${path}`, import.meta.url)), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));
const users = (path: string): string[] => lines(path).flatMap((l) => (l.type === "user" && typeof l.message?.content === "string" ? [l.message.content] : []));

describe("wordsOf, on the host's own transcript lines", () => {
  const bypass = users("src/code/stream/fixtures/peer-bypass.jsonl");
  const peers = users("tests/fixtures/stream/peer-messages.jsonl");

  it("reads the words out of the lead-in, the envelope and the long trailer of a live session's line", () => {
    const line = bypass.find((c) => c.includes('from-name="Sylo"'));
    expect(line).toBeDefined();
    expect(wordsOf(line ?? "")).toBe("probe one: reply ok");
  });

  it("reads a bare envelope, with or without the program's paragraphs after it", () => {
    const named = peers.find((c) => c.includes('from-name="Ship &quot;it&quot; &amp; go"'));
    expect(wordsOf(named ?? "")).toBe("please run the tests");
    expect(wordsOf(peers.find((c) => c.includes("no name given")) ?? "")).toBe("no name given");
    expect(wordsOf(peers.find((c) => c.includes("named over a socket")) ?? "")).toBe("named over a socket");
  });

  it("reads the lead-in with no envelope", () => {
    expect(wordsOf(peers.find((c) => c.includes("plain words with no envelope")) ?? "")).toBe("plain words with no envelope");
  });

  it("leaves a person's own message that only mentions the envelope as it is", () => {
    const own = peers.find((c) => c.startsWith("look at <cross-session-message")) ?? "";
    expect(own).not.toBe("");
    expect(wordsOf(own)).toBe(own);
  });

  it("cuts at the last trailer, so words that quote the trailer are kept whole", () => {
    const quoted =
      "Another Claude session sent a message:\nthe line says\n\nThis came from another Claude session in logs, and then more\n\nThis came from another Claude session — not typed by your user.";
    expect(wordsOf(quoted)).toBe("the line says\n\nThis came from another Claude session in logs, and then more");
  });
});
