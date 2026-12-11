// A request the sync dropped once, then heard open again, is shown again (client protocol, rule 596): gone hides a card and ends nothing.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

describe("a card the sync dropped", () => {
  it("a card the sync dropped once comes back when the request is heard open again", async () => {
    const clock = { now: Date.UTC(2026, 9, 19, 12) };
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account, {});
    const vault = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => clock.now,
      newId: () => encodeBase64url(new Uint8Array(16).fill(1)),
    });
    const chat = sessionChat(clock, undefined);
    const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now, later: () => () => {} });
    const filler = fakeFiller();
    const frame = {
      type: "signin" as const,
      requestId: "req-1",
      state: "open" as const,
      runId: "run-7",
      fill: encodeBase64url(new Uint8Array(16)),
      key: encodeBase64url(filler.key("run-7")),
      origin: "https://login.example.com",
      top: "https://www.example.com",
      field: "password" as const,
      username: true,
      expires: clock.now + 540_000,
    };
    chat.feed(frame);
    expect(core.card("req-1")?.phase).toBe("open");
    chat.disconnect();
    chat.connect(); // a sync that did not name it
    expect(core.card("req-1")?.phase).toBe("gone");
    chat.feed(frame); // the server still holds it open and says so
    expect(core.card("req-1")?.phase).toBe("open");
  });
});
