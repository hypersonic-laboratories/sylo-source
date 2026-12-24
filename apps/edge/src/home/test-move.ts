// What a move to the person's computer takes, for the tests that play one: the statement the computer's window begins it with, and the tail as the
// runtime pulls it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { expect } from "vitest";
import type { HomePerson, Runtime } from "./test-home.ts";

const MINUTE = 60_000;

/** The move statement the computer's presence key signs for a move to it (crypto objects rule 278). */
export function statementOf(
  person: HomePerson,
  options: { readonly at?: number; readonly to?: Uint8Array } = {},
): { readonly text: string; readonly id: string } {
  const at = options.at ?? Date.now() - 1000;
  const members = {
    account: person.account,
    bundle: person.chain.last().head,
    to: options.to ?? person.homeId,
    nonce: crypto.getRandomValues(new Uint8Array(16)),
    at,
    exp: at + 30 * MINUTE,
  };
  const signed = person.device.sign("home-move", members, "passcode");
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  const decoded = person.crypto.decodeObject("home-move", signed.signed);
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  return { text: encodeBase64url(signed.signed), id: encodeBase64url(decoded.id) };
}

/** Leaves the relay a move's tail as the cloud's object does, one with no parts: answers its package, which the computer's `move_ack` names. */
export function leavesTail(storage: DurableObjectStorage, person: HomePerson): string {
  const made = crypto.getRandomValues(new Uint8Array(16));
  const held = { manifest: encodeBase64url(person.manifest(made, 1, "move")), package: encodeBase64url(made) };
  storage.kv.put("relay.tail", held);
  return held.package;
}

/** One part of the tail, a piece at a time, from `ids`' next request id; none past the last part. */
async function pullPart(runtime: Runtime, part: number, ids: { next: number }): Promise<Uint8Array | undefined> {
  const pieces: Uint8Array[] = [];
  let offset = 0;
  let size = 1;
  while (offset < size) {
    const id = ids.next;
    ids.next += 1;
    runtime.send({ type: "move_get", id, part, offset });
    const answer = await runtime.next("move_part");
    expect(answer.id).toBe(id);
    if (answer.refused !== undefined) {
      expect(answer.refused).toBe("no_part");
      return undefined;
    }
    const piece = await runtime.nextData();
    expect(piece.kind).toBe(3);
    pieces.push(piece.payload);
    offset += piece.payload.length;
    size = answer.size ?? 0;
  }
  const joined = new Uint8Array(offset);
  let at = 0;
  for (const piece of pieces) {
    joined.set(piece, at);
    at += piece.length;
  }
  return joined;
}

/** Every part of the tail, as the runtime asks for them (rule 52). */
export async function pullTail(runtime: Runtime): Promise<Uint8Array[]> {
  const parts: Uint8Array[] = [];
  const ids = { next: 1 };
  for (let part = 0; part < 1024; part += 1) {
    const pulled = await pullPart(runtime, part, ids);
    if (pulled === undefined) {
      return parts;
    }
    parts.push(pulled);
  }
  return parts;
}
