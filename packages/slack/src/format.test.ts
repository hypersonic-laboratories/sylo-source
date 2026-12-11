import { describe, expect, it } from "vitest";
import { redactSecrets, toSlackMrkdwn } from "./format.ts";

describe("toSlackMrkdwn", () => {
  it("turns Markdown emphasis, headings, bullets and links into Slack's", () => {
    const out = toSlackMrkdwn(
      "# Plan\n\nThis is **bold**, *italic*, __also bold__ and ~~gone~~ with [a link](https://example.com/a?b=1&c=2).\n\n- one\n* two\n  - nested",
    );
    expect(out).toBe("*Plan*\n\nThis is *bold*, _italic_, *also bold* and ~gone~ with <https://example.com/a?b=1&amp;c=2|a link>.\n\n• one\n• two\n  • nested");
    expect(out).not.toContain("**");
  });

  it("leaves code alone, drops the fence language, and puts pipe tables in a block", () => {
    const out = toSlackMrkdwn("Run `a **b**` then:\n\n```ts\nconst x = **y** < 2;\n```\n\n| a | b |\n|---|---|\n| 1 | `2` |");
    expect(out).toBe("Run `a **b**` then:\n\n```\nconst x = **y** < 2;\n```\n\n```\n| a | b |\n|---|---|\n| 1 | `2` |\n```");
  });

  it("escapes Slack's control characters but keeps its own mentions, links and quotes", () => {
    expect(toSlackMrkdwn("a < b & c > d, ping <@U123> or <https://x.dev|x>\n> quoted")).toBe(
      "a &lt; b &amp; c &gt; d, ping <@U123> or <https://x.dev|x>\n> quoted",
    );
  });

  it("does not read arithmetic as italics and drops horizontal rules", () => {
    expect(toSlackMrkdwn("2 * 3 * 4\n\n---\n\nend")).toBe("2 * 3 * 4\n\nend");
  });
});

describe("redactSecrets", () => {
  it("replaces anything shaped like a credential", () => {
    const out = redactSecrets(`a xoxb-1234567890-abcdef b ghp_${"a".repeat(36)} c sk-${"b".repeat(20)}`);
    expect(out).not.toMatch(/xoxb|ghp_|sk-b/);
    expect(out).toContain("[redacted]");
  });
});
