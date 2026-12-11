// A code typed in the chat's composer while a sign-in waits for one (client protocol, rule 744): sealed into that request as the card's form seals
// it, never sent to the chat; any other words, or no single code request, leave the message to go as a message.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ClientFrame, SIGNIN_LINK_MINOR, type SigninFrame } from "@sylo/protocol/client/frames";
import { codeOf, typedCodeOf } from "@sylo/protocol/client/typed-code";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
const ORIGIN = "https://login.example.com";
const TOP = "https://www.example.com";
const FILL = encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => index));

async function setup(minor = 64) {
  const clock = { now: NOW };
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  const keys = fakeVaultKeys(account, { now: () => clock.now });
  const vault = new VaultCore({
    keys: async () => keys,
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => clock.now,
  });
  await vault.refresh();
  const chat = sessionChat(clock, minor);
  const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now, later: () => () => undefined });
  const filler = fakeFiller();
  // the fake makes a new key every call: one per run, so the card's key and the reading's are the same
  const runKeys = new Map<string, Uint8Array>();
  const keyOf = (run: string): Uint8Array => runKeys.get(run) ?? runKeys.set(run, filler.key(run)).get(run) ?? new Uint8Array();
  const request = (requestId: string, more: Partial<SigninFrame> = {}): SigninFrame & { key: string } => ({
    type: "signin",
    requestId,
    state: "open",
    runId: "run-7",
    fill: FILL,
    key: encodeBase64url(keyOf(more.runId ?? "run-7")),
    origin: ORIGIN,
    top: TOP,
    field: "code",
    username: false,
    expires: clock.now + 86_400_000,
    ...more,
  });
  const answers = () => chat.sent.filter((frame): frame is Extract<ClientFrame, { type: "signin_answer" }> => frame.type === "signin_answer");
  const messages = () => chat.sent.filter((frame) => frame.type === "send");
  const opened = (requestId: string) => {
    const answer = answers().find((frame) => frame.requestId === requestId);
    const sealed = answer === undefined ? undefined : decodeBase64url(answer.sealed);
    if (sealed === undefined) {
      throw new Error("no answer");
    }
    return filler.open(sealed, {
      key: keyOf("run-7"),
      fill: decodeBase64url(FILL) ?? new Uint8Array(),
      field: "code",
      origin: ORIGIN,
      top: TOP,
      now: clock.now,
    });
  };
  return { core, chat, request, answers, messages, opened };
}

describe("words that are only a code", () => {
  it("are read as rule 32 reads a code: a number run or a letter run, the whole of what was typed", () => {
    expect(codeOf("482913")).toBe("482913");
    expect(codeOf("  482913 ")).toBe("482913");
    expect(codeOf("482 913")).toBe("482913");
    expect(codeOf("48-29-13")).toBe("482913");
    expect(codeOf("A1B2C3")).toBe("A1B2C3");
    for (const words of [
      "",
      "123",
      "12345678901",
      "1 2 3 4",
      "482913 thanks",
      "my code is 482913",
      "ABCDEF",
      "abc123",
      "A1B2C3D4E5F",
      "12-34-56-78",
      "hello",
    ]) {
      expect(codeOf(words), words).toBeUndefined();
    }
  });
});

describe("words typed in the composer that are a code", () => {
  it("are, with the field count known, a code of exactly that many characters", () => {
    expect(typedCodeOf("482913", 6)).toBe("482913");
    expect(typedCodeOf("482 913", 6)).toBe("482913");
    expect(typedCodeOf("A1B2C3", 6)).toBe("A1B2C3");
    expect(typedCodeOf("48291", 6)).toBeUndefined();
    expect(typedCodeOf("4829133", 6)).toBeUndefined();
  });

  it("are, with no field count, one unbroken run of 6 to 8 digits that is not a date, or a letter run holding digits", () => {
    expect(typedCodeOf("482913", undefined)).toBe("482913");
    expect(typedCodeOf("48291345", undefined)).toBe("48291345");
    // as a text message writes it: two equal groups
    expect(typedCodeOf("482 913", undefined)).toBe("482913");
    expect(typedCodeOf("482-913", undefined)).toBe("482913");
    expect(typedCodeOf("1234 5678", undefined)).toBe("12345678");
    expect(typedCodeOf("A1B2C3", undefined)).toBe("A1B2C3");
    // a year, a short number, a phone number, a date and a long number are messages
    for (const words of [
      "2026",
      "1234",
      "12345",
      "415 555 1234",
      "555-1234",
      "10-20",
      "2025-11-03",
      "20251103",
      "123456789",
      "4155551234",
      "2025 1103",
      "11-03-26",
    ]) {
      expect(typedCodeOf(words, undefined), words).toBeUndefined();
    }
  });
});

describe("a code typed in the chat", () => {
  it("is sealed into the one open code request as the card's form seals it, and sent to no chat", async () => {
    const { core, chat, request, answers, messages, opened } = await setup();
    chat.feed(request("req-1"));
    expect(core.answerWithCode("482913")).toEqual({ site: "login.example.com", sent: true });
    expect(answers().map((answer) => answer.requestId)).toEqual(["req-1"]);
    expect(messages()).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "typed" });
    expect(opened("req-1")).toMatchObject({ ok: true });
    expect(JSON.stringify(chat.sent)).not.toContain("482913");
  });

  it("is taken with its spaces and dashes out, and only at the length a split code's fields take", async () => {
    const { core, chat, request, answers } = await setup();
    chat.feed(request("req-1", { parts: 6 }));
    expect(core.answerWithCode("12345")).toBeUndefined();
    expect(core.answerWithCode("1234567")).toBeUndefined();
    expect(answers()).toEqual([]);
    expect(core.answerWithCode("482 913")).toEqual({ site: "login.example.com", sent: true });
    expect(answers()).toHaveLength(1);
  });

  it("is a message when it is any other words, when no code request is open, or when two are", async () => {
    const { core, chat, request, answers } = await setup();
    expect(core.answerWithCode("482913")).toBeUndefined();
    chat.feed(request("req-1"));
    for (const words of ["my code is 482913", "thanks", "482913 please", "", "2026", "415 555 1234", "2025-11-03"]) {
      expect(core.answerWithCode(words), words).toBeUndefined();
    }
    chat.feed(request("req-2", { runId: "run-8" }));
    expect(core.answerWithCode("482913")).toBeUndefined();
    expect(answers()).toEqual([]);
  });

  it("is a message when the open request asks for a password", async () => {
    const password = await setup();
    password.chat.feed(password.request("req-1", { field: "password", username: true }));
    expect(password.core.answerWithCode("482913")).toBeUndefined();
  });

  it("is never a message when the card could not take it: its key did not check", async () => {
    const unchecked = await setup();
    unchecked.chat.feed(unchecked.request("req-1", { key: encodeBase64url(new TextEncoder().encode("not a key")) }));
    expect(unchecked.core.answerWithCode("482913")).toEqual({ site: "login.example.com", sent: false });
    expect(unchecked.answers()).toEqual([]);
    expect(unchecked.messages()).toEqual([]);
    expect(unchecked.core.card("req-1")?.phase).toBe("open");
  });

  it("is a message when the one open request is for the link the site emailed: a link has no code to type", async () => {
    const link = await setup(SIGNIN_LINK_MINOR);
    const { fill: _fill, key: _key, ...rest } = link.request("req-1", { mail: true, origin: TOP, top: TOP });
    link.chat.feed({ ...rest, link: true });
    expect(link.core.card("req-1")).toMatchObject({ phase: "open", link: true });
    expect(link.core.answerWithCode("482913")).toBeUndefined();
    expect(link.answers()).toEqual([]);
  });
});
