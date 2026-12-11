// A hand-over that waits on the Vault asks nothing of a browser's web login (no ask, so no header "Needs you", no badge, no presence); anything that is a
// payment asks at once. The decision is ./cards/browser/vault-step.ts's.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChatRequest } from "@/mock/cards/types";
import { remakeVaultRows } from "./cards/browser/vault-rows";
import { bindVaultSource } from "./cards/browser/vault-step";
import { openAsks, turnNeedsYou } from "./open-asks";
import type { AssistantItem, ChatItem } from "./store";

const AT = Date.UTC(2026, 10, 6, 12, 0, 0);

const paying = new Set<string>();
const bind = (companion = true) =>
  bindVaultSource({
    companion: () => companion,
    payWaiting: (run) => paying.has(run),
    onChange: () => () => {},
  });

const turn = (request: ChatRequest, at = AT): AssistantItem =>
  ({
    kind: "assistant",
    id: "t1",
    browser: { session: { id: "s", site: { domain: "etsy.com" }, title: "t", url: "etsy.com" }, at: AT, log: [], control: null, run: "run-1" },
    requests: [{ request, at }],
  }) as unknown as AssistantItem;
const vault: ChatRequest = { kind: "handoff", id: "handover-run-1-1", reason: "The next step uses your Vault.", site: { domain: "etsy.com" }, vault: true };

beforeEach(() => {
  paying.clear();
});
afterEach(() => {
  bindVaultSource(undefined);
});

describe("the asks a Vault hand-over makes on a browser's web login", () => {
  it("makes none, whatever this browser is and however late: the Needs you count and the header read nothing", () => {
    bind();
    for (const at of [AT, AT - 10_000, AT - 600_000]) {
      expect(openAsks(turn(vault, at))).toEqual([]);
      expect(turnNeedsYou(turn(vault, at))).toBe(false);
    }
  });

  it("makes its ask on a device that holds a key, which answers the request itself or asks as ever", () => {
    bind(false);
    expect(openAsks(turn(vault))).toHaveLength(1);
  });

  it("keeps a hand-over that waits on no Vault asking", () => {
    bind();
    const plain: ChatRequest = { kind: "handoff", id: "handover-run-1-2", reason: "etsy.com wants to check you’re a person.", site: { domain: "etsy.com" } };
    expect(openAsks(turn(plain))).toHaveLength(1);
  });

  it("keeps a payment asking at 0 s: a card and a security code are never quiet", () => {
    bind();
    const card = { kind: "card", id: "c1", purpose: "pay for a ring", cards: [], live: true } as unknown as ChatRequest;
    const cvc = { kind: "cvc", id: "c2", purpose: "finish paying", card: {}, live: true } as unknown as ChatRequest;
    expect(openAsks(turn(card))).toHaveLength(1);
    expect(openAsks(turn(card))[0]?.pose).toBe("money");
    expect(openAsks(turn(cvc))).toHaveLength(1);
  });
});

describe("a payment waiting on the phone", () => {
  it("asks at once, and the same run asks no more after it is gone (a sign-in, quiet)", () => {
    bind();
    paying.add("run-1");
    expect(openAsks(turn(vault))).toHaveLength(1);
    expect(turnNeedsYou(turn(vault))).toBe(true);
    paying.delete("run-1");
    expect(openAsks(turn(vault))).toEqual([]);
  });
});

describe("the store's rows that hold a Vault hand-over", () => {
  it("leaves rows that hold no Vault hand-over as they are", () => {
    const plain = { kind: "assistant", id: "p" } as unknown as ChatItem;
    expect(remakeVaultRows([plain])).toBeUndefined();
    const row = turn(vault);
    const [again, same] = remakeVaultRows([row, plain]) ?? [];
    expect(again).not.toBe(row);
    expect(same).toBe(plain);
  });
});
