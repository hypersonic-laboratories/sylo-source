import { STAGING_EDGE_CONNECT, STAGING_EDGE_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { type ChatOptions, parseChatArgs, UsageError } from "./options.ts";

function options(...argv: string[]): ChatOptions {
  return optionsIn({}, ...argv);
}

function optionsIn(environ: Readonly<Record<string, string>>, ...argv: string[]): ChatOptions {
  const command = parseChatArgs(argv, environ);
  if (command.kind !== "chat") {
    throw new Error("expected options");
  }
  return command.options;
}

describe("sylo-chat's arguments", () => {
  it("chats with your local Sylo as dev-me by default", () => {
    expect(options()).toEqual({
      env: "local",
      url: "ws://127.0.0.1:8787/connect",
      user: "dev-me",
      isUserGiven: false,
      afterSeq: undefined,
      timeoutMs: 20_000,
      mode: { kind: "chat" },
    });
  });

  it("takes the dev user from SYLO_DEV_USER when --user is left out, and dev-me when it's unset or empty", () => {
    expect(optionsIn({ SYLO_DEV_USER: "dev-test" })).toMatchObject({ user: "dev-test", isUserGiven: false });
    expect(optionsIn({ SYLO_DEV_USER: "dev-test" }, "--user", "dev-other")).toMatchObject({ user: "dev-other", isUserGiven: true });
    expect(optionsIn({ SYLO_DEV_USER: "" }).user).toBe("dev-me");
    expect(options().user).toBe("dev-me");
  });

  it("refuses a SYLO_DEV_USER that isn't a user id, and says so by name", () => {
    expect(() => parseChatArgs([], { SYLO_DEV_USER: "dev me" })).toThrow(UsageError);
    expect(() => parseChatArgs([], { SYLO_DEV_USER: "x".repeat(65) })).toThrow("SYLO_DEV_USER takes a user id: 1 to 64 letters, digits, - and _");
  });

  it("finds staging, or the address --url gives", () => {
    expect(options("--env", "staging").url).toBe(STAGING_EDGE_CONNECT);
    expect(options("--env", "staging", "--url", "ws://localhost:9000").url).toBe("ws://localhost:9000/connect");
    expect(() => options("--env", "staging", "--url", `ws://${STAGING_EDGE_HOST}`)).toThrow(/wss/);
    expect(options("--url", "wss://example.com/elsewhere").url).toBe("wss://example.com/elsewhere");
  });

  it("reads the script modes", () => {
    expect(options("--send", "one", "--send", "two", "--wait-reply", "--user", "dev-test", "--after", "0", "--timeout", "5")).toMatchObject({
      user: "dev-test",
      isUserGiven: true,
      afterSeq: 0,
      timeoutMs: 5000,
      mode: { kind: "send", texts: ["one", "two"], shouldWaitForReply: true },
    });
    expect(options("--send", "hi", "--thread", "side-1", "--wait-reply").mode).toEqual({
      kind: "send",
      texts: ["hi"],
      shouldWaitForReply: true,
      thread: "side-1",
    });
    expect(options("--voice", "note.m4a", "--thread", "side-1").mode).toMatchObject({ kind: "voice", path: "note.m4a", thread: "side-1" });
    expect(options("--attach", "a.png", "--thread", "side-1").mode).toMatchObject({ kind: "send", attach: ["a.png"], thread: "side-1" });
    expect(options("--replay").mode).toEqual({ kind: "replay" });
    expect(options("--env", "staging", "--user", "dev-test", "--reset").mode).toEqual({ kind: "reset" });
    expect(parseChatArgs(["--help"], {})).toEqual({ kind: "help" });
  });

  it("reads files with a message, a voice note, and an answer to an approval card", () => {
    expect(options("--send", "the total?", "--attach", "invoice.pdf", "--attach", "receipt.jpg", "--wait-reply").mode).toEqual({
      kind: "send",
      texts: ["the total?"],
      attach: ["invoice.pdf", "receipt.jpg"],
      shouldWaitForReply: true,
    });
    expect(options("--attach", "bank.csv").mode).toEqual({ kind: "send", texts: [""], attach: ["bank.csv"], shouldWaitForReply: false });
    expect(options("--voice", "note.ogg", "--voice-ms", "4200", "--wait-reply").mode).toEqual({
      kind: "voice",
      path: "note.ogg",
      ms: 4200,
      shouldWaitForReply: true,
    });
    expect(options("--voice", "note.m4a").mode).toEqual({ kind: "voice", path: "note.m4a", ms: undefined, shouldWaitForReply: false });
    expect(options("--approve").mode).toEqual({ kind: "answer", choice: "approve", cardId: undefined, shouldWaitForReply: false });
    expect(options("--decline", "--card", "card-1", "--wait-reply").mode).toEqual({
      kind: "answer",
      choice: "decline",
      cardId: "card-1",
      shouldWaitForReply: true,
    });
    expect(options("--pick", "2").mode).toEqual({ kind: "pick", places: [2], cardId: undefined, shouldWaitForReply: false });
    expect(options("--pick", "1", "--pick", "3", "--card", "card-1", "--wait-reply").mode).toEqual({
      kind: "pick",
      places: [1, 3],
      cardId: "card-1",
      shouldWaitForReply: true,
    });
  });

  it("says what goes with what for files, voice notes and cards", () => {
    expect(() => options("--attach", "a.pdf", "--send", "one", "--send", "two")).toThrow("--attach goes with one --send at most");
    expect(() => options(...Array.from({ length: 9 }, (_, at) => ["--attach", `${at}.pdf`]).flat())).toThrow("--attach takes a file's path, up to 8");
    expect(() => options("--voice", "note.wav", "--send", "hi")).toThrow("--voice goes alone");
    expect(() => options("--voice-ms", "5")).toThrow("--voice-ms goes with --voice");
    expect(() => options("--approve", "--decline")).toThrow("--approve and --decline don't go together");
    expect(() => options("--approve", "--send", "hi")).toThrow("--approve and --decline go alone");
    expect(() => options("--card", "card-1")).toThrow("--card goes with --approve, --decline, --sign-routine or --pick");
    expect(() => options("--pick", "1", "--send", "hi")).toThrow("--pick goes alone");
    expect(() => options("--pick", "1", "--approve")).toThrow("--pick goes alone");
    for (const place of ["0", "13", "1.5", "two"]) {
      expect(() => options("--pick", place)).toThrow("--pick takes an option's place on the card, 1 to 12, each once");
    }
    expect(() => options("--pick", "2", "--pick", "2")).toThrow("each once");
    expect(() => options("--echo-host", "--attach", "a.pdf")).toThrow("--echo-host goes alone");
  });

  it("connects as an echo host only on its own", () => {
    expect(options("--env", "staging", "--echo-host").mode).toEqual({ kind: "echo-host" });
    for (const other of [["--send", "hi"], ["--replay"], ["--reset"]]) {
      expect(() => options("--echo-host", ...other)).toThrow("--echo-host goes alone: it connects as a host, not a client");
    }
  });

  it.each([
    [["--env", "production"]],
    [["--env", "preview"]],
    [["--preview", "x"]],
    [["--url", "https://example.com"]],
    [["--url", "wss://someone@example.com"]],
    [["--user", "a b"]],
    [["--after", "-1"]],
    [["--after", "1.5"]],
    [["--timeout", "0"]],
    [["--send", "hi", "--replay"]],
    [["--reset", "--send", "hi"]],
    [["--reset", "--replay"]],
    [["--wait-reply"]],
    [["--thread", "side-1"]],
    [["--replay", "--thread", "side-1"]],
    [["--approve", "--thread", "side-1"]],
    [["--send", "hi", "--thread", "a side"]],
    [["--echo-host", "--thread", "side-1"]],
    [["--send", ""]],
    [["--send", "x".repeat(16_001)]],
    [["--send", "When is my {tag} dentist appointment?"]],
    [["--send", "fine", "--send", "my locker is {n4}"]],
    [["--send", "mail {self}", "--attach", "a.pdf"]],
    [["--attach", "a.pdf", "--replay"]],
    [["--attach", "a.pdf", "--reset"]],
    [["--attach", ""]],
    [["--voice", ""]],
    [["--voice", "note.wav", "--voice-ms", "0"]],
    [["--voice", "note.wav", "--voice-ms", "300001"]],
    [["--voice", "note.wav", "--voice-ms", "1.5"]],
    [["--approve", "--card", "card 1"]],
    [["--decline", "--voice", "note.wav"]],
    [["hello"]],
    [["--token", "abc"]],
  ])("refuses %j", (argv) => {
    expect(() => parseChatArgs(argv, {})).toThrow(UsageError);
  });
});

describe("--import-history", () => {
  it("brings in a history file, alone; --wait-import follows it and --carry-on carries it on", () => {
    expect(options("--import-history", "history.json").mode).toEqual({ kind: "import-history", path: "history.json", shouldWait: false, carryOn: 0 });
    expect(options("--import-history", "history.json", "--wait-import", "--carry-on", "2", "--timeout", "3600")).toMatchObject({
      timeoutMs: 3_600_000,
      mode: { kind: "import-history", path: "history.json", shouldWait: true, carryOn: 2 },
    });
  });

  it.each([
    [["--import-history", ""]],
    [["--import-history", "history.json", "--send", "hi"]],
    [["--import-history", "history.json", "--wait-reply"]],
    [["--import-history", "history.json", "--replay"]],
    [["--import-history", "history.json", "--thread", "side-1"]],
    [["--import-history", "history.json", "--carry-on", "1"]],
    [["--import-history", "history.json", "--wait-import", "--carry-on", "6"]],
    [["--import-history", "history.json", "--wait-import", "--carry-on", "1.5"]],
    [["--wait-import"]],
    [["--send", "hi", "--carry-on", "1"]],
    [["--echo-host", "--import-history", "history.json"]],
  ])("refuses %j", (argv) => {
    expect(() => parseChatArgs(argv, {})).toThrow(UsageError);
  });
});

describe("a lab prompt's templates", () => {
  it("are never sent as they stand, but any other braces are the person's own words", () => {
    expect(() => parseChatArgs(["--send", "When is my {tag} dentist appointment?"], {})).toThrow(/unfilled lab template \(\{tag\}\)/u);
    expect(options("--send", "set it to {auto} and {1}").mode).toMatchObject({ kind: "send", texts: ["set it to {auto} and {1}"] });
  });
});
