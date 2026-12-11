// The runtime's channels at a rotation's pin (crypto objects spec, rules 52 and 341; docs/specs/home/v1.md, rule 16): the channels open when
// the head is pinned end a moment later, and one opened in between, by the kept device under the new head, does not.
import type { Result } from "@sylo/crypto";
import { cutBinary, cutFrame, FragmentReader } from "@sylo/protocol/client/home";
import { describe, expect, it } from "vitest";
import { DATA_HEADER_BYTES, type RuntimeChannelEnd } from "../home/frames.ts";
import { HomePerson } from "../home/test-home.ts";
import { type ChannelSides, HomeChannels } from "./channels.ts";

function channels(): { readonly held: HomeChannels; readonly ended: [number, RuntimeChannelEnd][] } {
  const ended: [number, RuntimeChannelEnd][] = [];
  const never = (): never => {
    throw new Error("no channel of this test gets as far");
  };
  const sides: ChannelSides = {
    now: () => 1_800_000_000_000,
    log: () => undefined,
    ticket: () => undefined,
    respond: never,
    proofGrant: () => undefined,
    intentId: () => undefined,
    verify: never,
    release: never,
    link: never,
    accept: never,
    answer: () => false,
    toRelay: () => undefined,
    ended: (channel, reason) => void ended.push([channel, reason]),
  };
  return { held: new HomeChannels(sides), ended };
}

describe("the channels open when a rotation head is pinned", () => {
  it("end once their devices were told, and a channel opened meanwhile stays, under a number of its own or one of theirs", () => {
    const { held, ended } = channels();
    held.open(1, "client");
    held.open(2, "client");
    held.open(3, "client");
    const end = held.openNow();
    // Before they are ended: one device closed its own, the kept device opened a channel, and the relay gave another the number of one from before.
    held.close(3);
    held.open(4, "client");
    held.open(1, "client");
    expect(held.count).toBe(3);
    end();
    expect(ended).toEqual([[2, "ended"]]);
    expect(held.count).toBe(2);
    // Asked again, it ends nothing more: what it took note of is gone.
    end();
    expect(ended).toHaveLength(1);
    expect(held.count).toBe(2);
  });

  it("all end when none was opened since", () => {
    const { held, ended } = channels();
    held.open(7, "client");
    held.open(8, "client");
    held.openNow()();
    expect(ended).toEqual([
      [7, "ended"],
      [8, "ended"],
    ]);
    expect(held.count).toBe(0);
  });
});

function ok<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`refused: ${result.code}`);
  }
  return result;
}

/** The Sylo's own connection to the runtime, as a test's end of a socket pair. */
class InnerSocket extends EventTarget {
  readonly got: (string | ArrayBuffer | ArrayBufferView)[] = [];
  accept(): void {}
  send(data: string | ArrayBuffer | ArrayBufferView): void {
    this.got.push(data);
  }
  close(): void {}
  say(data: string | ArrayBuffer): void {
    this.dispatchEvent(Object.assign(new Event("message"), { data }));
  }
}

describe("a proven channel carries the data plane's binary parts (home spec, rule 17)", () => {
  it("sends the Sylo's own binary message to the device as bytes, and the device's to the Sylo as bytes, never dropped", async () => {
    const person = new HomePerson();
    const ticket = person.ticket();
    const inner = new InnerSocket();
    const toRelay: Uint8Array[] = [];
    const sides: ChannelSides = {
      now: () => Date.now(),
      log: () => undefined,
      ticket: () => person.ticketId(ticket),
      respond: (id, message) => person.runtime.respondChannel({ account: person.account, ticket: id, message }),
      proofGrant: () => undefined,
      intentId: () => undefined,
      verify: async (asked) => person.chain.verifyChannelProof({ proof: asked.proof, hash: asked.hash, now: Date.now(), cancelled: [] }),
      release: () => {
        throw new Error("a full device's channel releases no keys");
      },
      link: () => {
        throw new Error("a full device's channel links no Chrome");
      },
      accept: async () => inner as unknown as WebSocket,
      answer: () => false,
      toRelay: (bytes) => void toRelay.push(bytes),
      ended: () => undefined,
    };
    const held = new HomeChannels(sides);
    held.open(1, "client");
    const members = ok(person.chain.verifyHomeTicket({ ticket, now: Date.now(), last: null }));
    const started = ok(person.crypto.initiateHomeChannel({ account: person.account, ticket: members.id, key: members.key }));
    await held.data(1, started.message);
    const finished = ok(started.initiator.finish((toRelay.shift() ?? new Uint8Array()).subarray(DATA_HEADER_BYTES)));
    const proof = ok(
      person.other.sign("channel-proof", { account: person.account, bundle: person.chain.last().head, hash: finished.hash }, "background"),
    ).signed;
    await held.data(1, ok(finished.channel.seal(proof)).message);
    expect(toRelay).toEqual([]);

    // the Sylo's part, longer than one fragment, reaches the device as the same bytes
    const part = Uint8Array.from({ length: 150_000 }, (_, at) => (at * 13) % 256);
    inner.say(part.buffer.slice(0));
    const reader = new FragmentReader();
    const read = toRelay.map((message) => reader.take(ok(finished.channel.open(message.subarray(DATA_HEADER_BYTES))).plaintext));
    expect(toRelay.length).toBeGreaterThan(2);
    const last = read.at(-1);
    expect(last?.ok && last.frame).toBeUndefined();
    expect(last?.ok && Array.from(last.binary ?? [])).toEqual(Array.from(part));

    // the device's part reaches the Sylo as bytes, and its text as text
    for (const plaintext of [...cutBinary(part), ...cutFrame('{"v":1,"type":"ping"}')]) {
      await held.data(1, ok(finished.channel.seal(plaintext)).message);
    }
    expect(inner.got.length).toBe(2);
    expect(inner.got[0] instanceof Uint8Array && Array.from(inner.got[0])).toEqual(Array.from(part));
    expect(inner.got[1]).toBe('{"v":1,"type":"ping"}');
  });
});
