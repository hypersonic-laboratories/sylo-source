// requests_are_what_the_key_page_reads: every message the client posts is a request the key page's own reader (apps/keys, merged PR7) takes, not
// `bad_request` and not ignored; a drift in an op, a member or an id's shape between the two sides fails here.
import { describe, expect, it } from "vitest";
import { type FrameMessage, KeyFrameClient } from "./key-frame.ts";

// The key page is another project (apps/keys), so its reader is loaded by path at run time, not named in this project's file list.
type Reader = (
  message: { readonly origin: string; readonly source: unknown; readonly data: unknown },
  expected: { readonly origin: string; readonly source: unknown },
) => unknown;
const READER = new URL("../../../../keys/src/page/protocol.ts", import.meta.url).href;

describe("the client and the key page's reader", () => {
  it("agree on every op, its members and the answer to the page's ask", async () => {
    const { readRequest } = (await import(/* @vite-ignore */ READER)) as { readRequest: Reader };
    const origin = "https://keys.sylo.im";
    const sent: unknown[] = [];
    let deliver: ((message: FrameMessage) => void) | undefined;
    const frame = { postMessage: (message: unknown) => void sent.push(message) };
    const client = new KeyFrameClient({
      origin,
      hub: {
        listen: (handler) => {
          deliver = handler;
          return () => undefined;
        },
      },
      heldRun: () => true,
    });
    client.attach(frame);
    const [lock, kid, ls] = ["AAAAAAAAAAAAAAAAAAAAAA", "AQEBAQEBAQEBAQEBAQEBAQ", "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI"];
    const sign = { lock, kid, items: ["f1"], nbf: 1_800_000_000_000, exp: 1_800_000_060_000 };
    for (const ask of [
      client.status(),
      client.join("Chrome on macOS"),
      client.unlock(),
      client.lock(),
      client.touch(),
      client.retire(),
      client.cancel(),
      client.lockedKeep({ lock, kid, ls }),
      client.lockedOpen(),
      client.lockedForget(),
      client.lockedSign({ kind: "put", ...sign }),
      client.lockedSign({ kind: "open", ...sign, work: "turn-1", activation: "BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ" }),
      // the chat ops (rule 1176), as core/chats/web-chats.ts builds them; core/chats/web-chats.test.ts reads every one the engine makes the same way
      client.chats("talk_numbers", {}),
      client.chats("chats_seal", { slot: "list", plaintext: "e30" }),
      client.chats("chats_open", { slot: "list", envelope: "AAAA" }),
      client.chats("chat_proof", { method: "GET", target: `/chats/${lock}${lock}/list`, body: "" }),
    ]) {
      void ask;
    }
    deliver?.({ origin, source: frame, data: { v: 1, id: "ask-1", ask: "holds_run", run: "run_1-a" } });
    expect(sent.map((message) => Reflect.get(message as object, "op"))).toEqual([
      "status",
      "join",
      "unlock",
      "lock",
      "touch",
      "retire",
      "cancel",
      "locked_keep",
      "locked_open",
      "locked_forget",
      "locked_sign",
      "locked_sign",
      "talk_numbers",
      "chats_seal",
      "chats_open",
      "chat_proof",
      "holds_run",
    ]);
    const app = { name: "the app's window" };
    for (const data of sent) {
      const read = readRequest({ origin: "https://app.sylo.im", source: app, data }, { origin: "https://app.sylo.im", source: app });
      expect(typeof read === "object" && read !== null && !("refused" in read), JSON.stringify(data)).toBe(true);
    }
    client.close();
  });
});
