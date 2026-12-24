// What a debug trace keeps (client protocol, rule 649): the turn's messages as the model saw them, scrubbed of codes, card numbers and tokens.
// biome-ignore-all lint/security/noSecrets: the strings here are made up, to be masked.
import { describe, expect, it } from "vitest";
import {
  comparable,
  distinctiveWords,
  FROM_THE_START,
  MAX_TRACE_BYTES,
  MAX_TRACE_TEXT,
  type SkeletonReason,
  scrubText,
  type TraceInput,
  traceText,
} from "./debug-trace-text.ts";
import type { Message } from "./model/contract.ts";

const REPORT = { outcome: "done", steps: 2, toolCalls: 1, durationMs: 1500, usage: { input: 900, output: 80, cacheRead: 0, costUsd: 0.0004 } };

function input(messages: readonly unknown[]): TraceInput {
  return {
    kind: "turn",
    id: "turn-1",
    endedAt: Date.UTC(2026, 9, 20, 12),
    report: REPORT,
    messages: messages as readonly Message[],
    commands: [{ action: "note add", outcome: "error", code: "bad_flag", durationMs: 12 }],
    errors: [],
  };
}

// Made in two parts, so no scanner takes the test for a leak.
const awsSecret = ["wJalrXUtnFEM", "IK7MDENG"].join("");

describe("a debug trace's text", () => {
  it("keeps a run's finer outcome and the limit of its wrap-up as codes beside how its devices heard it end", () => {
    const run = traceText({ ...input([]), kind: "run", report: { ...REPORT, runOutcome: "step_cap", wrapUp: "steps" } });
    expect(JSON.parse(run)).toMatchObject({ outcome: "done", runOutcome: "step_cap", wrapUp: "steps" });
    const plain = JSON.parse(traceText(input([]))) as Record<string, unknown>;
    expect(plain).not.toHaveProperty("runOutcome");
    expect(plain).not.toHaveProperty("wrapUp");
  });

  it("keeps the person's words, the command line with its flags, what came back and the reply, with the turn's numbers", () => {
    const trace = JSON.parse(
      traceText(
        input([
          { role: "user", content: "I prefer soju", timestamp: 1 },
          {
            role: "assistant",
            content: [{ type: "toolCall", id: "c1", name: "sylo", arguments: { command: 'sylo note add --about drinks --text "prefers soju"' } }],
            model: "test-model",
            stopReason: "toolUse",
            usage: { input: 1, output: 2 },
            timestamp: 2,
          },
          {
            role: "toolResult",
            toolCallId: "c1",
            toolName: "sylo",
            content: [{ type: "text", text: "error: unknown flag --about" }],
            isError: true,
            timestamp: 3,
          },
          { role: "assistant", content: [{ type: "text", text: "Noted." }], model: "test-model", stopReason: "stop", usage: {}, timestamp: 4 },
        ]),
      ),
    );
    expect(trace).toMatchObject({ v: 1, kind: "turn", id: "turn-1", outcome: "done", steps: 2, durationMs: 1500, commands: [{ code: "bad_flag" }] });
    expect(trace.messages[0].content).toEqual([{ text: "I prefer soju" }]);
    expect(trace.messages[1].content[0].call.arguments.command).toContain("--about drinks");
    expect(trace.messages[2]).toMatchObject({ role: "toolResult", callId: "c1", isError: true, content: [{ text: "error: unknown flag --about" }] });
    expect(trace.messages[3]).toMatchObject({ model: "test-model", stopReason: "stop" });
  });

  it("keeps a picture as its kind and size, never its bytes", () => {
    const trace = JSON.parse(
      traceText(input([{ role: "user", content: [{ type: "image", data: "QUJDRA".repeat(100), mimeType: "image/png" }], timestamp: 1 }])),
    );
    expect(trace.messages[0].content).toEqual([{ image: { mimeType: "image/png", bytes: 450 } }]);
  });

  it("masks one-time codes, card numbers and tokens", () => {
    expect(scrubText("Your verification code is 482913.")).toBe("Your verification code is ••••••.");
    expect(scrubText("sign-in code: 12 34 56")).not.toMatch(/\d/);
    expect(scrubText("card 4242 4242 4242 4242 on file")).toBe("card •••• •••• •••• •••• on file");
    expect(scrubText("order 1234567890123 shipped")).toBe("order 1234567890123 shipped");
    expect(scrubText("Authorization: Bearer abcdefghijklmnop123")).toBe("Authorization: Bearer [token]");
    expect(scrubText("key sk-abcdefghijklmnopqrstuvwx")).toBe("key [token]");
    expect(scrubText("meet at 10:30 on 2026-10-21, room 42")).toBe("meet at 10:30 on 2026-10-21, room 42");
  });

  it("masks a code before the word that names it, over a line break, and with a dot or a few spaces between the digits", () => {
    expect(scrubText("482913 is your verification code")).toBe("•••••• is your verification code");
    expect(scrubText("Your code:\n\n482913")).toBe("Your code:\n\n••••••");
    expect(scrubText("code is 48.29.13")).not.toMatch(/\d/);
    expect(scrubText("one-time code   4 8 2 9 1 3")).not.toMatch(/\d/);
    expect(scrubText("1234 is your PIN")).toBe("•••• is your PIN");
    expect(scrubText("the code is in 42 places")).toBe("the code is in 42 places");
  });

  it("masks a password or secret written out, a flag's value, a query string's secret, and more key forms", () => {
    expect(scrubText("my password is hunter2xyz")).toBe("my password is [secret]");
    expect(scrubText('password: "correct horse battery"')).toBe("password: [secret]");
    expect(scrubText("passphrase=open-sesame-42")).toBe("passphrase=[secret]");
    expect(scrubText("sylo login --password hunter2xyz --site example.com")).toBe("sylo login --password [secret] --site example.com");
    expect(scrubText("https://example.com/cb?state=ok&token=abc123def456&x=1")).toBe("https://example.com/cb?state=ok&token=[token]&x=1");
    expect(scrubText("Authorization: Basic dXNlcjpwYXNzd29yZA==")).toBe("Authorization: Basic [token]");
    expect(scrubText("github_pat_11ABCDEFG0abcdefghijklmnop and ya29.a0AfH6SMBxabcdefghijklmnop")).toBe("[token] and [token]");
    expect(scrubText("the password reset page loaded")).toBe("the password reset page loaded");
  });

  it("keeps no error message, only the error's name", () => {
    const trace = JSON.parse(traceText({ ...input([]), errors: [{ action: "note add", error: "TypeError" }] }));
    expect(trace.errors).toEqual([{ action: "note add", error: "TypeError" }]);
  });

  it.each<SkeletonReason>(["sensitive_work", "work_open", "conversation_marked", "quotes_sensitive_fact"])(
    "marks a command skeleton left for %s with that reason, as a code",
    (reason) => {
      const skeleton = JSON.parse(traceText({ ...input([]), skeleton: reason })) as Record<string, unknown>;
      expect(skeleton).toMatchObject({ skeleton: true, reason, commands: [{ action: "note add", outcome: "error", code: "bad_flag" }] });
    },
  );

  it("names no reason on a full trace", () => {
    const full = JSON.parse(traceText(input([{ role: "user", content: "I prefer soju", timestamp: 1 }]))) as Record<string, unknown>;
    expect(full).not.toHaveProperty("skeleton");
    expect(full).not.toHaveProperty("reason");
  });

  it("keeps nothing a sensitive fact may have reached: from the result of the command that read it, no result, reply or arguments", () => {
    const messages = [
      { role: "user", content: "what is my passport number", timestamp: 1 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c0", name: "sylo", arguments: { command: "sylo note search --query trip" } }],
        usage: {},
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "c0",
        toolName: "sylo",
        content: [{ type: "text", text: "1 note: flights on the 14th" }],
        isError: false,
        timestamp: 3,
      },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "sylo", arguments: { command: "sylo note search --query passport" } }],
        usage: {},
        timestamp: 4,
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "sylo",
        content: [{ type: "text", text: "1 note: passport X1234567" }],
        details: { note: "X1234567" },
        isError: false,
        timestamp: 5,
      },
      { role: "assistant", content: [{ type: "text", text: "Your passport number is X1234567." }], usage: {}, timestamp: 6 },
      { role: "user", content: "thanks", timestamp: 7 },
    ];
    // Read by the second command, which ended at 5.
    const text = traceText({ ...input(messages), sensitiveAt: 5 });
    expect(text).not.toContain("X1234567");
    expect(text).toContain("flights on the 14th");
    expect(text).toContain("sylo note search --query passport");
    const trace = JSON.parse(text);
    expect(trace.messages[4].content).toEqual([{ text: "[sensitive fact, not kept]" }]);
    expect(trace.messages[4].details).toBeUndefined();
    expect(trace.messages[5].content).toEqual([{ text: "[sensitive fact, not kept]" }]);
    expect(trace.messages[6].content).toEqual([{ text: "thanks" }]);
    // Without the mark, the same messages are kept whole.
    expect(traceText(input(messages))).toContain("X1234567");
  });

  it("keeps nothing of calls that ran together when the one that read the fact ended after another", () => {
    // Two commands of one step: [search passport, time now]. Whichever of their results the time of the read points at, both are covered.
    const messages = [
      { role: "user", content: "passport?", timestamp: 1 },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "a", name: "sylo", arguments: { command: "sylo note search --query passport" } },
          { type: "toolCall", id: "b", name: "sylo", arguments: { command: "sylo time now" } },
        ],
        usage: {},
        timestamp: 2,
      },
      { role: "toolResult", toolCallId: "a", toolName: "sylo", content: [{ type: "text", text: "passport X1234567" }], isError: false, timestamp: 3 },
      { role: "toolResult", toolCallId: "b", toolName: "sylo", content: [{ type: "text", text: "14:02" }], isError: false, timestamp: 4 },
      { role: "assistant", content: [{ type: "text", text: "It is X1234567." }], usage: {}, timestamp: 5 },
    ];
    for (const sensitiveAt of [3, 4]) {
      const text = traceText({ ...input(messages), sensitiveAt });
      expect(text).not.toContain("X1234567");
      expect(text).toContain("sylo note search --query passport");
    }
    // A fact read after the last result recorded: what follows the last result is covered.
    expect(traceText({ ...input(messages), sensitiveAt: 9 })).not.toContain("It is X1234567");
  });

  it("covers what a contact wrote and all after it from the messages alone, with no time, as after a restart", () => {
    const call = (id: string, command: string, ended: number) => [
      { role: "assistant", content: [{ type: "toolCall", id, name: "sylo", arguments: { command } }], usage: {}, timestamp: ended - 1 },
      { role: "toolResult", toolCallId: id, toolName: "sylo", content: [{ type: "text", text: `answer to ${id}` }], isError: false, timestamp: ended },
    ];
    const messages = [...call("a", "sylo time now", 3), ...call("b", "sylo people inbox", 5), ...call("c", 'sylo note add --text "Jack wrote"', 7)];
    for (const sensitiveAt of [undefined, 4, 7, 9]) {
      const text = traceText({ ...input(messages), ...(sensitiveAt === undefined ? {} : { sensitiveAt }) });
      expect(text).toContain("answer to a");
      expect(text).toContain("sylo people inbox");
      expect(text).not.toMatch(/answer to b|answer to c|Jack wrote/u);
    }
  });

  it("covers a run's mail and brief after the fact was read, not the person's words in a turn", () => {
    const messages = [
      { role: "user", content: "find a flight", timestamp: 1 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "a", name: "sylo", arguments: { command: "sylo note search --query passport" } }],
        usage: {},
        timestamp: 2,
      },
      { role: "toolResult", toolCallId: "a", toolName: "sylo", content: [{ type: "text", text: "passport X1234567" }], isError: false, timestamp: 3 },
      { role: "user", content: "the traveller's passport is X1234567", timestamp: 4 },
    ];
    expect(traceText({ ...input(messages), kind: "run", sensitiveAt: 3 })).not.toContain("X1234567");
    expect(traceText({ ...input(messages), kind: "turn", sensitiveAt: 3 })).toContain("the traveller's passport");
  });

  it("keeps nothing from the reply that gave `sylo details` a value, however it was written", () => {
    const asks = (command: string) => [
      { role: "user", content: "keep my address", timestamp: 1 },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Saving 12 Quollzib Street." },
          { type: "toolCall", id: "a", name: "sylo", arguments: { command } },
        ],
        usage: {},
        timestamp: 2,
      },
      { role: "toolResult", toolCallId: "a", toolName: "sylo", content: [{ type: "text", text: "Quollzib" }], isError: true, timestamp: 3 },
    ];
    for (const line of [
      "sylo details add --value Quollzib",
      "details save Quollzib",
      "sylo time now\nsylo details --value Quollzib",
      "sylo details remove --value Quollzib",
      "sylo details list --value Quollzib",
      "sylo detail add --value Quollzib",
      "sylo time now\ndetails add --value Quollzib",
      "sylo time now && details add --value Quollzib",
      "SYLO  'details' add --value Quollzib",
      "sylo --json details:add --value Quollzib",
      "sylo --type address details add --value Quollzib",
      "sylo --label 'My home' --type=address details add --value Quollzib",
    ]) {
      const text = traceText(input(asks(line)));
      expect(text).not.toContain("Quollzib");
      expect(text).toContain("keep my address");
    }
    for (const line of ["sylo help details add", "sylo web search --query 'trip details here'"]) {
      expect(traceText(input(asks(line)))).toContain("Saving 12 Quollzib Street.");
    }
  });

  it("keeps nothing of work handed what another read", () => {
    const messages = [{ role: "user", content: "send it to 12 Quollzib Street", timestamp: 1 }];
    expect(traceText({ ...input(messages), kind: "run", sensitiveAt: FROM_THE_START })).not.toContain("Quollzib");
  });

  it("lists every model call with the line typed and the words a failure gave back", () => {
    const call = (id: string, command: string) => ({ type: "toolCall", id, name: "sylo", arguments: { command } });
    const result = (id: string, text: string, isError: boolean, details?: unknown) => ({
      role: "toolResult",
      toolCallId: id,
      toolName: "sylo",
      content: [{ type: "text", text }],
      isError,
      ...(details === undefined ? {} : { details }),
      timestamp: 3,
    });
    const messages = [
      { role: "user", content: "remember I like soju", timestamp: 1 },
      { role: "assistant", content: [call("m", "sylo note add --help")], stopReason: "toolUse", usage: {}, timestamp: 2 },
      result("m", "usage: sylo note add TEXT", false, { manual: true }),
      { role: "assistant", content: [call("n", "sylo note search soju")], stopReason: "toolUse", usage: {}, timestamp: 4 },
      result("n", "error: unexpected argument 'soju'", true),
      { role: "assistant", content: [call("o", "sylo note add --kind food 'I like soju'")], stopReason: "toolUse", usage: {}, timestamp: 6 },
      result("o", "error: unknown flag --kind", true),
      { role: "assistant", content: [{ type: "text", text: "I ran out of room." }], stopReason: "stop", usage: {}, timestamp: 8 },
    ];
    const trace = JSON.parse(traceText({ ...input(messages), report: { ...REPORT, steps: 4 } }));
    expect(trace.stepLog.map((step: { step: number }) => step.step)).toEqual([1, 2, 3, 4]);
    expect(trace.stepLog[0].calls[0].line).toBe("sylo note add --help");
    expect(trace.stepLog[1].calls[0]).toMatchObject({ line: "sylo note search soju", failed: true, seen: "error: unexpected argument 'soju'" });
    expect(trace.stepLog[2].calls[0]).toMatchObject({ line: "sylo note add --kind food 'I like soju'", failed: true, seen: "error: unknown flag --kind" });
    expect(trace.stepLog[3]).toMatchObject({ calls: [], stopReason: "stop" });
  });

  it("masks what the first review found let through", () => {
    for (const text of [
      "Use 482913 to sign in to Uber",
      "security code 123",
      "CVV: 123",
      "4111.1111.1111.1111",
      "Password: correct horse battery staple",
      "the password for my bank is hunter2",
      "pw: hunter2",
      "app password abcd efgh ijkl mnop",
      "your Steam Guard code: F7K2Q",
      "Authorization: Token abcdef0123456789",
      "login: jack@example.com / Hunter2!",
      "postgres://admin:s3cr3tPass@db.example.com/app",
      "Cookie: session=abcDEF123456; theme=dark",
      `aws_secret_access_key=${awsSecret}`,
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
    ]) {
      const out = scrubText(text);
      for (const secret of [
        "482913",
        "123",
        "4111",
        "correct horse",
        "hunter2",
        "Hunter2",
        "abcd efgh",
        "F7K2Q",
        "abcdef0123456789",
        "s3cr3tPass",
        "abcDEF123456",
        awsSecret,
        "MIIEowIBAAKCAQEA",
      ]) {
        if (text.includes(secret)) {
          expect(out, text).not.toContain(secret);
        }
      }
    }
    // What a debugger needs stays: an error code word, a flag name, an ordinary sentence.
    expect(scrubText("error code: ENOENT on --kind")).toBe("error code: ENOENT on --kind");
    expect(scrubText("password reset email sent")).toBe("password reset email sent");
  });

  it("cuts a long text, and drops messages from the middle of a trace too long to seal", () => {
    expect(scrubText("a".repeat(MAX_TRACE_TEXT + 5))).toMatch(/\[cut: 5 more characters\]$/);
    const many = Array.from({ length: 80 }, (_, i) => ({ role: "user", content: `${i} ${"b".repeat(MAX_TRACE_TEXT)}`, timestamp: i }));
    const text = traceText(input(many));
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(MAX_TRACE_BYTES);
    const trace = JSON.parse(text);
    expect(trace.dropped).toBeGreaterThan(0);
    expect(trace.messages[0].content[0].text.startsWith("0 ")).toBe(true);
    expect(trace.messages.at(-1).content[0].text.startsWith("79 ")).toBe(true);
  });
});

describe("the words of a sensitive fact that give it away", () => {
  it("keeps a long word and a token with a digit, lower-cased and without separators, and leaves short plain words out", () => {
    expect(distinctiveWords("Passport number is X1234567, kept at Zebraplum Street")).toEqual(["x1234567", "zebraplum"]);
    expect(distinctiveWords("my pin is 4821 ok")).toEqual(["4821"]);
    expect(distinctiveWords("I like tea")).toEqual([]);
  });

  it("finds a value written against its label, and a long word with an apostrophe", () => {
    expect(distinctiveWords("Passport:X1234567")).toContain("x1234567");
    expect(distinctiveWords("Passport no.X1234567")).toContain("x1234567");
    expect(distinctiveWords("Account#12345678")).toContain("12345678");
    expect(distinctiveWords("PIN=4821")).toContain("4821");
    expect(distinctiveWords("Login jsmith/Hunter2024")).toContain("hunter2024");
    expect(distinctiveWords("IBAN:GB29NWBK60161331926819")).toContain("gb29nwbk60161331926819");
    expect(distinctiveWords("Diagnosed with Huntington's disease")).toContain("huntington");
  });

  it("finds a number written with spaces or dashes, and a Latin number inside Japanese text", () => {
    expect(distinctiveWords("Passport X-1234-567")).toEqual(["x1234567"]);
    expect(comparable("typed X123 4567 here")).toContain("x1234567");
    expect(distinctiveWords("パスポート番号はTK7654321です")).toContain("tk7654321");
  });
});
