import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { appsFrameOf, appsViewOf, type KeptApps } from "./apps-record/record.ts";
import { type ReadGrant, RemoteGrants } from "./remote-grant.ts";

const ACCOUNT = new Uint8Array(32).fill(7);
const OTHER = new Uint8Array(32).fill(8);
const SIGNER = new Uint8Array(32).fill(9);

/** A grant whose first bytes carry what the core would read of it; the test's reader stands in for the core. */
function blob(read: Partial<ReadGrant> & { seq: number }): { text: string; read: ReadGrant } {
  const all: ReadGrant = { account: ACCOUNT, on: true, signer: SIGNER, ...read };
  return { text: encodeBase64url(new Uint8Array([all.seq, all.on ? 1 : 0, all.account[0] ?? 0])), read: all };
}

function rig(keys = true) {
  const kv = new Map<string, unknown>();
  const reads = new Map<string, ReadGrant>();
  let told = 0;
  const grants = new RemoteGrants(
    { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
    () => (keys ? { account: ACCOUNT, read: (bytes) => reads.get(encodeBase64url(bytes)) } : undefined),
    () => {
      told += 1;
    },
  );
  const give = (grant: { text: string; read: ReadGrant }) => {
    reads.set(grant.text, grant.read);
    return grants.set(grant.text);
  };
  return { grants, give, told: () => told, kv };
}

describe("RemoteGrants", () => {
  it("keeps a grant and tells what stands, never the object, and tells everyone once", () => {
    const { grants, give, told } = rig();
    expect(grants.info).toBeUndefined();
    const first = blob({ seq: 1 });
    expect(give(first)).toBe("kept");
    expect(grants.blob).toBe(first.text);
    expect(grants.info).toEqual({ on: true, seq: 1, signer: encodeBase64url(SIGNER) });
    expect(told()).toBe(1);
  });

  it("refuses a seq that is not above the one held, so a replay cannot turn Remote back on", () => {
    const { grants, give, told } = rig();
    const on = blob({ seq: 2 });
    const off = blob({ seq: 3, on: false });
    expect(give(on)).toBe("kept");
    expect(give(off)).toBe("kept");
    expect(give(on)).toBe("refused");
    expect(give(blob({ seq: 3, on: true, signer: OTHER }))).toBe("refused");
    expect(grants.info).toMatchObject({ on: false, seq: 3 });
    expect(told()).toBe(2);
  });

  it("refuses another account's grant and a grant it cannot read, and keeps nothing without keys", () => {
    const { grants, give, told } = rig();
    expect(give(blob({ seq: 1, account: OTHER }))).toBe("refused");
    expect(grants.set("not a grant!")).toBe("refused");
    expect(grants.set("AAAA")).toBe("refused");
    expect(rig(false).give(blob({ seq: 1 }))).toBe("refused");
    expect(grants.blob).toBeUndefined();
    expect(told()).toBe(0);
  });
});

describe("the Remote entry of the apps frame", () => {
  const kept: KeptApps = {
    v: 1,
    apps: [
      { app: "chat", place: "tab" },
      { app: "remote", place: "tab" },
    ],
    saved: [],
    at: 5,
  };
  const grant = { on: false, seq: 4, signer: "dev" };

  it("carries the grant that stands on the Remote entry alone, in the view an older connection reads too", () => {
    for (const frame of [appsFrameOf(kept, undefined, grant), appsViewOf(kept, undefined, grant)]) {
      expect(frame.apps?.map((entry) => ("grant" in entry ? entry.grant : undefined))).toEqual([undefined, grant]);
    }
    expect(JSON.stringify(appsFrameOf(kept))).not.toContain("grant");
  });
});
