// An existing thread on a computer with no `code_session_first` is gated like a new session: nothing is sent, and the words stay in the field.
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";
import { sendOrKeep } from "./oldHost";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const view = fs.readFileSync(filePathOf(new URL("./ThreadView.tsx", import.meta.url)), "utf8");

describe("a send in a thread on an old computer", () => {
  it("goes nowhere and hands the words back to the field", () => {
    const send = vi.fn();
    const set = vi.fn();
    expect(sendOrKeep(true, "hello", { set }, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith("hello");
  });

  it("goes on a computer that takes it", () => {
    const send = vi.fn();
    const set = vi.fn();
    expect(sendOrKeep(false, "hello", { set }, send)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
  });

  it("is what the thread's composer sends through, on the same test as the Update note", () => {
    expect(view).toContain("const oldHost = host !== undefined && host.online && host.first !== true;");
    expect(view).toMatch(/sendOrKeep\(oldHost, text, draft, \(\) => \{/);
    expect(view).toContain("{oldHost ? <UpdateHost");
  });
});

describe("the thread's composer on an old computer", () => {
  const composer = fs.readFileSync(filePathOf(new URL("../CodeComposer.tsx", import.meta.url)), "utf8");
  it("tells the composer to hold, so staged files are not taken out of it by the gate", () => {
    expect(view).toMatch(/retrying,\n\s+holds: oldHost,/);
    expect(composer).toContain("plane?.holds === true ? { holds: true } : {}");
  });
});
