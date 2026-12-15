// The members of an account's next head (./app-device.ts `nextHead`): on an account that lives on a person's server they carry its `!server`, so
// a digest or a statement made over them matches the head the core signs; on any other account they are as they always were.
import { describe, expect, it } from "vitest";
import { nextHead } from "./app-device.ts";

const PLACE = { seq: 2, account: new Uint8Array(32).fill(1), prev: new Uint8Array(32).fill(2), at: 1_700_000_000_000 };
const DEVICE = { id: new Uint8Array(16).fill(3) };
const SERVER = new Uint8Array(32).fill(9);

describe("the next head's members", () => {
  it("are as they always were for an account with no server: the vault's version carried, nothing else of the last head's ext", () => {
    const last = { devices: [DEVICE], scopes: [], ext: { vault: 2, change: new Uint8Array(4) } };
    expect(nextHead(last, PLACE, undefined)).toEqual({ ...PLACE, devices: [DEVICE], scopes: [], ext: { vault: 2 } });
    expect(nextHead({ devices: [DEVICE], scopes: [] }, PLACE, undefined)).toEqual({ ...PLACE, devices: [DEVICE], scopes: [] });
  });

  it("carry the last head's `!server` for an account on a person's server", () => {
    const last = { devices: [DEVICE], scopes: [], ext: { vault: 2, "!server": SERVER } };
    expect(nextHead(last, PLACE, undefined).ext).toEqual({ vault: 2, "!server": SERVER });
    expect(nextHead({ devices: [DEVICE], scopes: [], ext: { "!server": SERVER } }, PLACE, undefined).ext).toEqual({ "!server": SERVER });
  });
});
