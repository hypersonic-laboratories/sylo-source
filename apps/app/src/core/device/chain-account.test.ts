// The account a pinned install finds its Emergency Kit by (./chain-account.ts): the account of a chain the crypto core opened, never a token's.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import type { BackendTarget } from "../recovery/backend.ts";
import { chainAccount } from "./chain-account.ts";

vi.mock("./crypto", () => ({ openCrypto: async () => undefined }));

const TARGET: BackendTarget = { origin: "https://sylo.example.com", backendToken: async () => "token-naming-someone-else", fetch: async () => new Response() };
const ACCOUNT = new Uint8Array(32).fill(7);

/** A stand-in for a crypto instance: it opens the chain or refuses it as the test says, and records that it was let go. */
function core(opens: boolean) {
  const dropped = vi.fn();
  const open = async () =>
    ({
      openChain: () => (opens ? { ok: true, account: ACCOUNT, seq: 1, head: new Uint8Array(32) } : { ok: false, code: "wrong_server" }),
      dropAll: dropped,
    }) as never;
  return { open, dropped };
}

describe("the account a pinned install's Kit is found by", () => {
  it("is the account of the chain the core opened, and the instance is let go", async () => {
    const { open, dropped } = core(true);
    expect(await chainAccount(TARGET, "production", open, async () => [new Uint8Array([1])])).toBe(encodeBase64url(ACCOUNT));
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it("is none when the core refuses the chain, as it refuses one of another server: no Kit is offered", async () => {
    const { open } = core(false);
    expect(await chainAccount(TARGET, "production", open, async () => [new Uint8Array([1])])).toBeUndefined();
  });

  it("is none with no chain, a chain that can't be read, or no core", async () => {
    const { open } = core(true);
    expect(await chainAccount(TARGET, "production", open, async () => [])).toBeUndefined();
    expect(await chainAccount(TARGET, "production", open, () => Promise.reject(new Error("offline")))).toBeUndefined();
    expect(
      await chainAccount(
        TARGET,
        "production",
        () => Promise.reject(new Error("no core")),
        async () => [new Uint8Array([1])],
      ),
    ).toBeUndefined();
  });
});
