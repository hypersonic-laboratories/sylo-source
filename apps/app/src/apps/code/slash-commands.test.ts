import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/core/macro", () => ({ t: (s: TemplateStringsArray) => s.join("") }));

const { claudeCommands, matchCommands, slashQuery } = await import("./slash-commands");

describe("the composer's slash commands", () => {
  it("reads a command being typed: a lone leading slash and a name, nothing after a space", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/com")).toBe("com");
    expect(slashQuery("/security-re")).toBe("security-re");
    expect(slashQuery("/compact now")).toBeUndefined();
    expect(slashQuery("say /compact")).toBeUndefined();
    expect(slashQuery("")).toBeUndefined();
  });

  it("filters as you type: names that start with it first, then names that hold it", () => {
    const names = (q: string) => matchCommands(claudeCommands(), q).map((c) => c.name);
    expect(names("")).toHaveLength(claudeCommands().length);
    expect(names("co")).toEqual(["compact", "context", "cost", "pr-comments"]);
    expect(names("review")).toEqual(["review", "security-review"]);
    expect(names("zz")).toEqual([]);
  });

  it("says what each one does", () => {
    for (const c of claudeCommands()) expect(c.about.length).toBeGreaterThan(10);
  });
});
