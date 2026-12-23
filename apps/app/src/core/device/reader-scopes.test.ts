// What a device opens of what the backend serves, against the real crypto core (backend API spec, rules 32, 47 and 75; crypto objects spec, rule
// 41): a record, a blob and an Unlock Log entry open only as what the device asked for, with keys of the scope it expects, whatever the answer or
// the envelope says of itself. A record and a blob must also be sealed by someone who holds the scope's keys; a log entry that isn't is told apart.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { partBlobContext } from "../calls/recording.ts";
import type { DevicesRoutes } from "../devices/backend.ts";
import type { RecordContext } from "../devices/device.ts";
import { readRecords } from "../devices/records.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";

const NOW = Date.UTC(2026, 9, 12, 8, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

async function opened() {
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
  const outsider = await crypto();
  const chain = outsider.openChain({ heads: [device.genesis], pinned: null });
  if (!chain.ok) {
    throw new Error(chain.code);
  }
  const seam = device.devices();
  /** Sealed by a holder of `scope`'s keys, with whatever context it claims. */
  const sealed = (scope: string, ctx: object, plaintext: Uint8Array): Uint8Array => {
    const envelope = seam.sealRecord(scope, ctx as RecordContext, plaintext);
    if (envelope === undefined) {
      throw new Error("not sealed");
    }
    return envelope;
  };
  /** Sealed by anyone who knows the epoch's public key, as the backend does. */
  const planted = (scope: string, ctx: Readonly<Record<string, string | number | Uint8Array>>, plaintext: Uint8Array): Uint8Array => {
    const envelope = chain.chain.sealToCurrent({ scope, ctx, plaintext, now: NOW });
    if (!envelope.ok) {
      throw new Error(envelope.code);
    }
    return envelope.envelope;
  };
  return { device, seam, sealed, planted };
}

describe("what a device opens of what it is served", () => {
  const address = (scope: string, kind: string, id: string, version: number) => ({ use: "record", scope, kind, id, version });

  it("is a record only at the scope, kind, id and version it asked for, sealed with that scope's keys by a holder of them", async () => {
    const { seam, sealed, planted } = await opened();
    const label = (text: string) => seam.encodeValue({ label: text }) ?? new Uint8Array();
    const own = address("core", "device", "a", 2);
    const read = async (envelope: Uint8Array) => {
      const routes = { records: async () => ({ ok: true, value: [{ id: "a", version: 2, envelope }] }) } as unknown as DevicesRoutes;
      const answer = await readRecords(seam, routes, "device");
      return answer.ok ? answer.value.map((record) => record.names.label) : answer.code;
    };
    expect(await read(sealed("core", own, label("Mine")))).toEqual(["Mine"]);
    // Relabelled by the answer: another record's, another kind's, another version's and another scope's.
    expect(await read(sealed("core", address("core", "device", "b", 2), label("Other")))).toEqual([]);
    expect(await read(sealed("core", address("core", "login", "a", 2), label("Login")))).toEqual([]);
    expect(await read(sealed("core", address("core", "device", "a", 1), label("Older")))).toEqual([]);
    expect(await read(sealed("conversation", address("conversation", "device", "a", 2), label("Chat")))).toEqual([]);
    // Naming the very address asked for, but sealed to another scope's epoch, or by someone who holds no key.
    expect(await read(sealed("conversation", own, label("Claims core")))).toEqual([]);
    expect(await read(planted("core", own, label("Planted")))).toEqual([]);
  });

  it("is a blob only as the one the record names, with the record's scope", async () => {
    const { device, sealed, planted } = await opened();
    const { recording } = device.calls(async () => ({ ok: false, code: "unused" }));
    const bytes = new Uint8Array([1, 2, 3]);
    const own = partBlobContext("blob-1");
    expect(recording.openBlob("blob-1", sealed("conversation", own, bytes))).toEqual(bytes);
    expect(recording.openBlob("blob-1", sealed("conversation", partBlobContext("blob-2"), bytes))).toBeUndefined();
    expect(recording.openBlob("blob-1", sealed("core", own, bytes))).toBeUndefined();
    expect(recording.openBlob("blob-1", sealed("core", { ...own, scope: "core" }, bytes))).toBeUndefined();
    expect(recording.openBlob("blob-1", planted("conversation", own, bytes))).toBeUndefined();
  });

  it("is an Unlock Log entry only of this account and sealed to `core`, and one no key holder sealed is said to be so", async () => {
    const { device, seam, sealed, planted } = await opened();
    const reader = device.logReader(undefined);
    const body = seam.encodeValue({
      v: 1,
      type: "unlock-log-entry",
      id: new Uint8Array(16),
      at: NOW,
      event: "read",
      intent: new Uint8Array(32),
      items: [{ scope: "core", blob: "b1" }],
    });
    if (body === undefined) {
      throw new Error("not encoded");
    }
    const own = { use: "unlock-log", account: device.account() };
    expect(reader.open(sealed("core", own, body))).toMatchObject({ ok: true, authenticated: true });
    expect(reader.open(planted("core", own, body))).toMatchObject({ ok: true, authenticated: false });
    expect(reader.open(sealed("conversation", own, body))).toMatchObject({ ok: false, code: "wrong_recipient" });
    expect(reader.open(sealed("core", { ...own, account: new Uint8Array(32) }, body))).toMatchObject({ ok: false, code: "wrong_context" });
    expect(reader.open(sealed("core", address("core", "device", encodeBase64url(new Uint8Array(16)), 1), body))).toMatchObject({ ok: false });
  });
});
