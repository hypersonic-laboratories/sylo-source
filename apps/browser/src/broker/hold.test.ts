// The payment hold's token watch (rule 143): the processor's second request is held even when it reaches the hold in the same read as Chrome's
// reply to the first answer's `Fetch.fulfillRequest`, ahead of whatever runs once that reply is handled.
import { recogniserById } from "@sylo/protocol/box/recognisers";
import { describe, expect, it } from "vitest";
import type { CdpClient, CdpEvent } from "./cdp.ts";
import { PaymentHold } from "./hold.ts";

const SESSION = "frame-session";
const shopify = recogniserById("shopify");

function paused(requestId: string): CdpEvent {
  const request = { method: "POST", url: "https://checkout.pci.shopifyinc.com/sessions", headers: { "content-type": "application/json" }, postData: "{}" };
  return { method: "Fetch.requestPaused", params: { requestId, request }, sessionId: SESSION };
}

describe("a token recogniser's hold", () => {
  it("holds the second request that arrives in the same read as the reply to the first answer", async () => {
    expect(shopify).toBeDefined();
    const sent: { method: string; requestId: unknown }[] = [];
    let hold: PaymentHold | undefined;
    const cdp = {
      send: (method: string, params: Record<string, unknown> = {}) => {
        sent.push({ method, requestId: params.requestId });
        if (method === "Fetch.fulfillRequest") {
          // Chrome's reply, and straight behind it, in one read, the page's second request: no microtask runs between the two.
          return new Promise((resolve) => {
            resolve({});
            hold?.paused(paused("t2"));
          });
        }
        return Promise.resolve({});
      },
    } as unknown as CdpClient;
    hold = new PaymentHold(cdp, shopify as NonNullable<typeof shopify>);
    await hold.add(SESSION);
    hold.paused(paused("t1"));
    const first = await hold.arrival(1000, new AbortController().signal);
    expect(first?.kind).toBe("held");

    expect(await hold.fulfil({ status: 200, headers: [], body: new Uint8Array() })).toBe(true);
    const second = await hold.arrivalAgain(1000, new AbortController().signal);

    expect(second?.kind).toBe("held");
    expect(sent.filter((each) => each.method === "Fetch.failRequest")).toEqual([]);
    await hold.end();
  });
});
