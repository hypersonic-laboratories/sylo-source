// What a report would hold, read by the real crypto core from signed items laid out as crypto objects rule 351 says: shown in the order they came, held to the two
// accounts and to the card, and cut off where they no longer fit or can't be read.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { readReportItems } from "./report-items.ts";
import type { RequestCard } from "./request-cards.ts";
import { withAnswer, withCard } from "./request-cards.ts";
import { accountOf } from "./test-contacts.ts";
import { cardOf, idOf } from "./test-requests.ts";

const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const [THEM, OWN, OTHER] = [accountOf(1), accountOf(2), accountOf(3)];
const bytes = (account: string) => decodeBase64url(account) as Uint8Array;
function must<T extends object>(done: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): T {
  if (!done.ok) {
    throw new Error(done.code);
  }
  return done;
}

type Body = Parameters<SyloCrypto["writeItemBody"]>[0];
function signed(from: string, to: string, said: Body, at = 1_000): string {
  const { body } = must(crypto.writeItemBody(said));
  const item = {
    v: 1,
    type: "peer-item",
    from: bytes(from),
    to: bytes(to),
    id: new Uint8Array(16).fill(4),
    kind: said.kind,
    at,
    exp: at + 604_800_000,
    epoch: 1,
    body,
  };
  return encodeBase64url(must(crypto.encodeCbor({ sig: new Uint8Array(64), body: must(crypto.encodeCbor(item)).bytes })).bytes);
}
const request = (text: string): Body => ({ kind: "request", members: { text } });
const CARD = cardOf(1);
const FIRST = signed(THEM, OWN, request("Can you water the plants?"));
const read = (items: readonly string[], card: RequestCard | undefined = CARD, part: "item" | "answer" = "item") =>
  readReportItems(crypto, items, { card: card ?? CARD, part, own: OWN });

describe("what a report would hold", () => {
  it("is each item as it will go, with whose it is, when and its words", () => {
    const answer = signed(OWN, THEM, { kind: "answer", members: { re: new Uint8Array(16).fill(4), did: "on_it" } }, 900);
    const ask = signed(THEM, OWN, { kind: "ask", members: { text: "Which day?" } }, 800);
    expect(read([FIRST, answer, ask])).toEqual({
      ok: true,
      short: false,
      items: [
        { signed: FIRST, mine: false, at: 1_000, kind: "request", says: { text: "Can you water the plants?" } },
        { signed: answer, mine: true, at: 900, kind: "answer", says: { did: "on_it" } },
        { signed: ask, mine: false, at: 800, kind: "ask", says: { text: "Which day?" } },
      ],
    });
  });

  it("starts with their answer on the person's own card", () => {
    const words = signed(THEM, OWN, { kind: "answer", members: { re: new Uint8Array(16).fill(4), text: "On Friday" } });
    const sent = cardOf(1, { way: "out", state: "answered", answer: { long: true, at: 1_500 } });
    const card = withAnswer(withCard(new Map(), sent), idOf(1), "On Friday").get(idOf(1));
    expect(read([words], card, "answer")).toMatchObject({ ok: true, items: [{ mine: false, says: { text: "On Friday" } }] });
    const other = withAnswer(withCard(new Map(), sent), idOf(1), "On Monday").get(idOf(1));
    expect(read([words], other, "answer")).toEqual({ ok: false });
  });

  it("is nothing where one isn't between the two, or the first isn't what the card shows", () => {
    expect(read([FIRST, signed(OTHER, OWN, request("Hello"))])).toEqual({ ok: false });
    expect(read([FIRST, signed(THEM, OTHER, request("Hello"))])).toEqual({ ok: false });
    expect(read([signed(THEM, OWN, request("Something else"))])).toEqual({ ok: false });
    expect(read([signed(OWN, THEM, request("Can you water the plants?"))])).toEqual({ ok: false });
    expect(read([signed(THEM, OWN, request("Can you water the plants?"), 999)])).toEqual({ ok: false });
    expect(read([encodeBase64url(new Uint8Array(40))])).toEqual({ ok: false });
    expect(read([])).toEqual({ ok: false });
  });

  it("stops where they no longer fit, or at one this version can't read, and says it is short", () => {
    const long = signed(OWN, THEM, request("a".repeat(59_900)), 900);
    const fits = read([FIRST, ...Array.from({ length: 20 }, () => long)]);
    expect(fits).toMatchObject({ ok: true, short: true });
    expect(fits.ok && fits.items.length).toBe(18);
    expect(read([FIRST, encodeBase64url(new Uint8Array(40)), long])).toMatchObject({ ok: true, short: true, items: [{ signed: FIRST }] });
  });
});
