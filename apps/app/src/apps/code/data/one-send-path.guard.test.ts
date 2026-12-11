import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

// ONE SEND PATH: a message is minted by one `enqueue` and sent by one `deliver`, whatever its place in its thread. A message handled differently because it is the first of its
// session needs a second minter or a second sender, and this scan fails on either.
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: "utf8"): string;
};
const root = filePathOf(new URL("../", import.meta.url));
const sources = fs
  .readdirSync(root, { recursive: true })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => ({
    file,
    text: fs
      .readFileSync(`${root}${file}`, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, ""),
  }));
const filesWith = (pattern: RegExp): string[] =>
  sources
    .filter((s) => pattern.test(s.text))
    .map((s) => s.file)
    .sort();

describe("the Code app has one send path", () => {
  it("calls enqueue( in one file, inside sendTo", () => {
    expect(filesWith(/\benqueue\(/).filter((file) => file !== "data/outboxes.ts")).toEqual(["data/useThread.ts"]);
    const thread = sources.find((s) => s.file === "data/useThread.ts")?.text ?? "";
    expect(thread.match(/\benqueue\(/g)).toHaveLength(1);
    const sendTo = thread.slice(thread.indexOf("export function sendTo("), thread.indexOf("export function useThread("));
    expect(sendTo).toMatch(/\benqueue\(/);
  });

  it("writes a frame (transport.send, transport.start, the edge's start) only in deliver.ts", () => {
    expect(filesWith(/\b(?:transport|getTransport\(\))\??\.(?:send|start)\(/)).toEqual(["data/deliver.ts"]);
    expect(filesWith(/\buseCode\s*\.getState\(\)\s*\.start\(/)).toEqual(["data/deliver.ts"]);
  });

  it("keeps copies, holds uploads and seals the outbox only in outboxes.ts", () => {
    for (const call of [/\bsaveOutbox\(/, /\bkeepCopies\(/, /\bholdUploads\(/]) {
      const defs = filesWith(call).filter((file) => !["data/cache.ts", "data/sentCopies.ts", "data/uploads.ts"].includes(file));
      expect(defs).toEqual(["data/outboxes.ts"]);
    }
  });

  it("builds no outbox entry anywhere else", () => {
    expect(filesWith(/:\s*(?:StoredSend|Pending)\s*=\s*\{|\bas (?:StoredSend|Pending)\b/)).toEqual(["data/outboxes.ts"]);
  });

  it("has no first-message branch left", () => {
    for (const name of ["startFirst", "takeSeed", "madeSession", "startUnanswered", "startFailureText", "useMadeSession", "forgetMade"])
      expect(filesWith(new RegExp(`\\b${name}\\b`)), name).toEqual([]);
  });

  it("makes the new-session screen a composer in front of the same thread: it sends through sendTo and reaches neither the store nor the sender", () => {
    const screen = sources.find((s) => s.file === "NewThread.tsx")?.text ?? "";
    expect(screen).toMatch(/\bsendTo\(/);
    expect(screen).not.toMatch(/data\/outboxes|data\/deliver|saveOutbox|\.start\(/);
  });
});
