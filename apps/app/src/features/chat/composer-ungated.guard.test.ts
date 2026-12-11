// Send is never gated on the connection: the field is typed in and Send lights from the words alone, so words said while the session is being made again are
// held for it (./live-chat.ts) and the composer never has to wait. `ConnectionBar` is the one place that says the link is down.
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string | URL, encoding: "utf8"): string };
const code = (relative: string) =>
  fs
    .readFileSync(new URL(relative, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const COMPOSERS = ["./Composer.tsx", "./Trailing.tsx", "../../apps/code/CodeComposer.tsx"];

describe("no composer reads the connection", () => {
  it.each(COMPOSERS)("%s reads no socket, link or session state", (file) => {
    const text = code(file);
    expect(text).not.toMatch(/\bisOpen\b/);
    expect(text).not.toMatch(/\bConnectionBar\b/);
    expect(text).not.toMatch(/\buseSession\(/);
    expect(text).not.toMatch(/useChat\(\(?\w*\)? ?=> ?\w+\.(reach|link|synced|signedOut)\b/);
    expect(text).not.toMatch(/\bstatus\.kind\b|\bconnecting\b|\bstatus === /);
  });

  it("lights Send from the words and the chips alone, and the field is never disabled", () => {
    const composer = code("./Composer.tsx");
    expect(composer).toContain("canSend(staged, hasText)");
    expect(composer).not.toMatch(/\bsendable\b[^;\n]*(reach|link|synced|isOpen)/);
    expect(composer).not.toMatch(/editable=\{[^}]*(reach|link|synced|isOpen)/);
  });
});
