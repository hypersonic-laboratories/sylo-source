// The person's device over the tests' music world: it holds the lock's secret, puts files into Locked and takes them out again, as the app does.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { expect } from "vitest";
import { openingStatement, putStatement } from "../files/test-files-world.ts";
import type { MusicWorld } from "./desk-world.ts";

const said = (words: string): string => encodeBase64url(new TextEncoder().encode(words));
function must<T>(result: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): { readonly ok: true } & T {
  if (!result.ok) {
    throw new Error(`core refused: ${result.code}`);
  }
  return result;
}

/** The device made the lock. The statements it signs are the test world's words. */
export class LockingDevice {
  readonly #core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
  readonly #lock = must(this.#core.lockMake());
  #asked = 0;

  #opId(): string {
    this.#asked += 1;
    return `lock${this.#asked}`;
  }

  /** Asks for `songs` to go into Locked together: what the Files desk answered. */
  async ask(world: MusicWorld, songs: readonly string[]) {
    const to = world.world.socket;
    await world.files.lockSetup(to, {
      type: "lock_setup",
      opId: this.#opId(),
      lock: encodeBase64url(this.#lock.lock),
      kid: encodeBase64url(this.#lock.kid),
      lp: encodeBase64url(this.#lock.lp),
    });
    await world.files.itemsMove(to, { type: "items_move", opId: this.#opId(), items: [...songs], locked: true, lockPut: said(putStatement([...songs])) });
    return world.world.sent.at(-1);
  }

  async putIn(world: MusicWorld, ...songs: string[]): Promise<void> {
    expect(await this.ask(world, songs)).toMatchObject({ type: "files_result", outcome: "done" });
  }

  async takeOut(world: MusicWorld, ...songs: string[]): Promise<void> {
    const to = world.world.socket;
    await world.files.lockedList(to, { type: "locked_list", requestId: this.#opId() });
    const page = world.world.sent.at(-1);
    const { ls, lock, kid } = this.#lock;
    const releases = songs.map((song) => {
      const item = page?.type === "locked_page" ? page.items.find((each) => each.id === song) : undefined;
      const wrap = decodeBase64url(item?.wrap ?? "") as Uint8Array;
      const { ik } = must(this.#core.lockItemUnwrap({ ls, account: world.world.person.account, lock, kid, item: song, wrap }));
      return { item: song, sealed: encodeBase64url(ik) };
    });
    const opId = this.#opId();
    await world.files.itemsMove(to, { type: "items_move", opId, items: songs, opens: { statement: said(openingStatement(opId)), releases } });
    expect(world.world.sent.at(-1)).toMatchObject({ type: "files_result", outcome: "done" });
  }
}
