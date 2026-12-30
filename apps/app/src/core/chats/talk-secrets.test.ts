// The account's talk secrets as the chats hold them open (./talk-secrets.ts), over a core that opens a record by promise, as a browser's key page does: what it
// opens after the chats let go of them leaves the core's memory at once, and is never held.
import { describe, expect, test } from "vitest";
import type { StoredItem } from "../vault/records.ts";
import { type HeldTalk, TalkSecrets } from "./talk-secrets.ts";

/** A record's secrets as a test holds them: whether they were let go of. */
function talk(): HeldTalk & { dropped: boolean } {
  const held = {
    dropped: false,
    keys: { rotations: 0, n: 1, pk: new Uint8Array(32), spk: new Uint8Array(32), apk: new Uint8Array(32) },
    drop: () => {
      held.dropped = true;
    },
  };
  return held as unknown as HeldTalk & { dropped: boolean };
}

const records: readonly StoredItem[] = [{ id: "talk-0", version: 1, envelope: new Uint8Array() } as StoredItem];

describe("the talk secrets", () => {
  test("let go of while the core opens a record, which answers later, drop what it opened and hold nothing", async () => {
    const opened = talk();
    let give: (() => void) | undefined;
    const secrets = new TalkSecrets({
      records: async () => records,
      openTalk: () =>
        new Promise((resolve) => {
          give = () => resolve(opened);
        }),
    });
    const read = secrets.read();
    for (let turns = 0; turns < 10 && give === undefined; turns += 1) {
      await Promise.resolve();
    }
    secrets.close();
    give?.();
    expect(await read).toBe(false);
    expect([opened.dropped, secrets.open.length]).toEqual([true, 0]);
  });

  test("hold what the core opened while nothing let go of them", async () => {
    const opened = talk();
    const secrets = new TalkSecrets({ records: async () => records, openTalk: async () => opened });
    expect(await secrets.read()).toBe(true);
    expect([opened.dropped, secrets.open.length]).toEqual([false, 1]);
    secrets.close();
    expect(opened.dropped).toBe(true);
  });
});
