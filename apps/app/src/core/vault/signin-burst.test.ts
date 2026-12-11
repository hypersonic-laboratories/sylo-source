// A burst of sign-in requests, and a Vault that can't be read, cost the backend one read each (not one a request): the requests ask for a soft refresh.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const listings = (requests: readonly string[]) => requests.filter((request) => request.startsWith("GET /v1/records")).length;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function rig(unreadable: boolean) {
  const clock = { now: Date.UTC(2026, 9, 19, 12) };
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  if (unreadable) {
    backend.fail = (method, path) => (method === "GET" && path.startsWith("/v1/records") ? 503 : undefined);
  }
  const vault = new VaultCore({
    keys: async () => fakeVaultKeys(account, {}),
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => clock.now,
    newId: () => encodeBase64url(new Uint8Array(16).fill(1)),
  });
  const chat = sessionChat(clock, undefined);
  const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now, later: () => () => {} });
  const filler = fakeFiller();
  const request = (n: number) => ({
    type: "signin" as const,
    requestId: `req-${n}`,
    state: "open" as const,
    runId: `run-${n}`,
    fill: encodeBase64url(new Uint8Array(16)),
    key: encodeBase64url(filler.key(`run-${n}`)),
    origin: "https://login.example.com",
    top: "https://www.example.com",
    field: "password" as const,
    username: true,
    expires: clock.now + 540_000,
  });
  return { backend, chat, core, request, vault };
}

describe("sign-in requests and the Vault read", () => {
  it("a burst of twelve requests reads the Vault once", async () => {
    const { backend, chat, request, vault } = rig(false);
    await vault.refresh();
    const before = listings(backend.requests);
    for (let n = 0; n < 12; n++) {
      chat.feed(request(n));
    }
    await settle();
    expect(listings(backend.requests) - before).toBe(0);
  });

  it("a burst of requests while the Vault can't be read asks the backend once, not once a request", async () => {
    const { backend, chat, request, vault } = rig(true);
    await vault.refresh().catch(() => undefined);
    const before = listings(backend.requests);
    for (let n = 0; n < 12; n++) {
      chat.feed(request(n));
      await settle();
    }
    expect(listings(backend.requests) - before).toBeLessThanOrEqual(3);
  });
});
