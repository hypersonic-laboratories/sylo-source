// Rule 240's calls with the real crypto core: the messages, cards and accounts are the talk vectors' own (docs/specs/crypto-objects-talk/v1.vectors.json,
// the `direct_chat` and `check_chat_message` cases), since a message is signed with a talk signing key on a person's device and the backend holds none.
// What the fake core can't show is here: the name of a direct chat as the core works it out, a real message and card decoded to what they say of themselves,
// and the core's own word on a real signature and on which identity signed the card. chat-evidence.test.ts has the route with the fake core.
import { readFileSync } from "node:fs";
import { parseVectorFile, type VectorCase, vectorFilePath } from "@sylo/vectors/vectors";
import { beforeAll, describe, expect, it } from "vitest";
import type { Core } from "../core.ts";
import { realCore } from "../test/core.ts";
import { namedMessages } from "./chat-evidence.ts";

const SPEC = "crypto-objects-talk";
const repoRoot = new URL("../../../../", import.meta.url);
const cases = parseVectorFile(readFileSync(new URL(vectorFilePath(SPEC, 1), repoRoot), "utf8"), SPEC, 1).cases;

function vector(id: string): VectorCase {
  const found = cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`the talk vectors have no ${id}`);
  }
  return found;
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

let core: Core;
beforeAll(async () => {
  core = await realCore();
});

describe("a direct chat's name", () => {
  it("is the core's, the same either way round, and two equal accounts have none", () => {
    for (const id of ["direct-chat", "direct-chat-swapped", "direct-chat-other"]) {
      const { inputs, expected } = vector(id) as Extract<VectorCase, { expected: unknown }>;
      expect(core.directChat(inputs.bytes("a"), inputs.bytes("b")), id).toEqual({ ok: true, chat: expected.text("chat") });
    }
    const alone = vector("direct-chat-alone").inputs;
    expect(core.directChat(alone.bytes("a"), alone.bytes("b"))).toEqual({ ok: false, code: "wrong_account" });
  });
});

describe("a chat's message and talk card, decoded and checked", () => {
  const good = () => vector("check-chat-message-identity") as Extract<VectorCase, { expected: unknown }>;

  it("decode to what they say of themselves, which is what the check names", () => {
    const { inputs, expected } = good();
    const names = core.decodeChatMessage(inputs.bytes("message"));
    const card = expected.object("card");
    expect(names).toEqual({
      ok: true,
      chat: expected.text("chat"),
      from: expected.bytes("from"),
      card: { rotations: card.integer("rotations"), n: card.integer("n") },
    });
    const talk = core.decodeTalkCard(inputs.bytes("card"));
    expect(talk).toEqual({ ok: true, account: expected.bytes("from"), rotations: card.integer("rotations"), n: card.integer("n") });
    expect(core.decodeChatMessage(inputs.bytes("card")).ok).toBe(false);
    expect(core.decodeTalkCard(inputs.bytes("message")).ok).toBe(false);
  });

  it("say whether the identity given signed the card, and nothing without one", () => {
    for (const id of ["check-chat-message-good", "check-chat-message-identity", "check-chat-message-identity-other"]) {
      const { inputs, expected } = vector(id) as Extract<VectorCase, { expected: unknown }>;
      const identity = inputs.names().includes("identity") ? inputs.bytes("identity") : null;
      const checked = core.checkChatMessage(inputs.bytes("message"), inputs.bytes("card"), identity);
      const signed = expected.names().includes("signed") ? expected.get("signed") : null;
      expect(checked.ok && checked.cardSigned, id).toBe(signed);
    }
  });

  it("is refused with the spec's code for a card of someone else, another number, another key, a changed message and one that doesn't decode", () => {
    for (const id of [
      "check-chat-message-wrong-account",
      "check-chat-message-other-number",
      "check-chat-message-other-key",
      "check-chat-message-changed",
      "check-chat-message-card-first",
    ]) {
      const found = vector(id);
      if (!("error" in found)) {
        throw new Error(`${id} isn't a refusal`);
      }
      const checked = core.checkChatMessage(found.inputs.bytes("message"), found.inputs.bytes("card"), null);
      expect(checked, id).toEqual({ ok: false, code: found.error });
    }
  });
});

describe("rule 240's refusal with the real core", () => {
  it("takes a real message of the two accounts' chat under its card, and refuses it as another chat's or with a third account's card", () => {
    const { inputs, expected } = vector("check-chat-message-identity") as Extract<VectorCase, { expected: unknown }>;
    const named = vector("direct-chat") as Extract<VectorCase, { expected: unknown }>;
    const [a, b] = [named.inputs.bytes("a"), named.inputs.bytes("b")];
    const from = expected.bytes("from");
    const [reporter, reported] = hex(from) === hex(a) ? [b, a] : [a, b];
    const message = { message: inputs.bytes("message"), seq: 1 };
    const chat = { name: named.expected.text("chat"), messages: [message], cards: [inputs.bytes("card")] };
    expect(namedMessages(core, reporter, reported, chat)?.map((each) => [each.mine, each.seq])).toEqual([[false, 1]]);
    const other = vector("direct-chat-other").inputs.bytes("b");
    expect(namedMessages(core, reporter, other, chat)).toBeUndefined();
    expect(namedMessages(core, reporter, reported, { ...chat, cards: [vector("check-chat-message-wrong-account").inputs.bytes("card")] })).toBeUndefined();
  });
});
