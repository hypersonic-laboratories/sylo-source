// The app's device answering approval cards, against the real crypto core: it reads only an action object of its own account, writes the
// card's words from it, and signs an approval with its presence key that your Sylo's check passes (crypto objects spec, rules 77 and 78).

import { checkPermissionsAction } from "@sylo/connectors/permissions";
import { SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { ApprovalSigned } from "../chat/approval.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";

const NOW = Date.UTC(2026, 10, 9, 12, 0, 0);
const DAY = 86_400_000;
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

/** This device, and your Sylo's side in a core instance of its own, holding the account's chain pinned from the device's genesis. */
async function deviceAndSylo() {
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  /** An action object your Sylo would propose, of `account` unless given another. */
  const action = (members: TapeMap = {}): { readonly text: string; readonly bytes: Uint8Array } => {
    const encoded = sylo.encodeObject("action", {
      kind: "send",
      account: device.account(),
      run: "turn-1",
      idem: new Uint8Array(16).fill(3),
      connection: "test",
      to: ["ana@example.com"],
      subject: "Friday",
      text: "Lunch at 1?\nThe usual place.",
      ...members,
    });
    if (!encoded.ok) {
      throw new Error(encoded.code);
    }
    return { text: encodeBase64url(encoded.bytes), bytes: encoded.bytes };
  };
  return { device, sylo, chain: opened.chain, action };
}

describe("the app's device and an approval card", () => {
  it("writes the card's words from the action object: every member, the whole text, and a test said to send nothing", async () => {
    const { device, action } = await deviceAndSylo();
    expect(device.readAction(action().text)).toEqual({
      kind: "send",
      ask: "send a message",
      account: "A test: nothing is sent.",
      rows: [
        { label: "To", value: "ana@example.com" },
        { label: "Subject", value: "Friday" },
      ],
      body: "Lunch at 1?\nThe usual place.",
      email: { to: ["ana@example.com"], cc: [], subject: "Friday", text: "Lunch at 1?\nThe usual place." },
    });
    expect(device.readAction(action({ connection: "AAAAAAAAAAAAAAAAAAAAAA" }).text, () => "ana@example.com")?.account).toBe("ana@example.com");
  });

  it("signs an approval with its presence key that passes your Sylo's check of that object, once", async () => {
    const { device, chain, action } = await deviceAndSylo();
    const { text, bytes } = action();
    const approval = approvalOf(await device.signApproval({ action: text, expires: NOW + 60_000 }));
    const verified = chain.verifyApproval({
      approval: decodeBase64url(approval ?? "") ?? new Uint8Array(),
      action: bytes,
      kind: "send",
      connection: "test",
      run: "turn-1",
      now: NOW + 1000,
      used: 0,
      since: NOW - 10 * 60_000,
    });
    expect(verified).toMatchObject({ ok: true, role: "passcode", count: 1 });
    // Its time ends with the card's, and a card already past its time gets none.
    expect(chain.verifyApproval({ ...checkOf(approval, bytes), now: NOW + 60_000 })).toEqual({ ok: false, code: "expired" });
    expect(await device.signApproval({ action: text, expires: NOW })).toEqual({ ok: false, reason: "not_signed" });
  });

  it("lasts a day at most, however long the card waits", async () => {
    const { device, sylo, action } = await deviceAndSylo();
    const approval = approvalOf(await device.signApproval({ action: action().text, expires: NOW + 3 * DAY }));
    const decoded = sylo.decodeObject("approval", decodeBase64url(approval ?? "") ?? new Uint8Array());
    expect(decoded.ok && decoded.object).toMatchObject({ nbf: NOW, exp: NOW + DAY, count: 1 });
  });

  it("reads and signs nothing for an object of another account, or one that doesn't decode", async () => {
    const { device, action } = await deviceAndSylo();
    const other = action({ account: new Uint8Array(32).fill(5) }).text;
    expect(device.readAction(other)).toBeUndefined();
    expect(await device.signApproval({ action: other, expires: NOW + 60_000 })).toEqual({ ok: false, reason: "not_signed" });
    expect(device.readAction("not an action")).toBeUndefined();
    const garbled = encodeBase64url(new Uint8Array([1, 2, 3]));
    expect(await device.signApproval({ action: garbled, expires: NOW + 60_000 })).toEqual({ ok: false, reason: "not_signed" });
  });

  it("gives the chat its approvals with its sessions", async () => {
    const { device, action } = await deviceAndSylo();
    const signer = device.signer();
    expect(signer.approvals?.read(action().text)?.ask).toBe("send a message");
    expect(approvalOf(await signer.approvals?.sign({ action: action().text, expires: NOW + 60_000 }))).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(signer.approvals?.subscribe).toBeUndefined();
  });

  it("names the account a card acts through by this device's label for it, and passes on word that the labels changed", async () => {
    const { device, action } = await deviceAndSylo();
    const connection = "AAAAAAAAAAAAAAAAAAAAAA";
    const heard: string[] = [];
    const labels = { label: (id: string) => (id === connection ? "me@example.com" : undefined), subscribe: () => () => heard.push("stopped") };
    const signer = device.signer(undefined, labels);
    expect(signer.approvals?.read(action({ connection }).text)?.account).toBe("me@example.com");
    expect(signer.approvals?.read(action({ connection: "BBBBBBBBBBBBBBBBBBBBBB" }).text)?.account).toBe("Your connected account");
    signer.approvals?.subscribe?.(() => undefined)();
    expect(heard).toEqual(["stopped"]);
  });
});

/** The approval a signing gave, or undefined when it gave none. */
function approvalOf(signed: ApprovalSigned | undefined): string | undefined {
  return signed?.ok === true ? signed.approval : undefined;
}

function checkOf(approval: string | undefined, action: Uint8Array) {
  return {
    approval: decodeBase64url(approval ?? "") ?? new Uint8Array(),
    action,
    kind: "send",
    connection: "test",
    run: "turn-1",
    used: 0,
    since: NOW - 10 * 60_000,
  };
}

describe("the app's device and a raise of a connection's permissions", () => {
  it("signs the action object naming the classes wanted and the version replaced, which your Sylo's checks pass", async () => {
    const { device, sylo, chain } = await deviceAndSylo();
    const ask = {
      connector: "gmail",
      connection: "AAAAAAAAAAAAAAAAAAAAAA",
      requestId: "perm-1",
      offered: ["read", "draft", "act"] as const,
      wanted: ["read", "act"] as const,
      from: 2,
      prompt: "Confirm it’s you to let Sylo send email with ana@example.com",
      label: (cls: string) => `Can ${cls}`,
    };
    const signed = await device.signPermissions(ask);
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    const action = decodeBase64url(signed.action) ?? new Uint8Array();
    const decoded = sylo.decodeObject("action", action);
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    const input = { connector: "gmail", connection: ask.connection, request: "perm-1", offered: ask.offered, wanted: ask.wanted, from: 2 };
    expect(checkPermissionsAction(decoded.object, input)).toBe(true);
    expect(checkPermissionsAction(decoded.object, { ...input, from: 1 })).toBe(false);
    const approval = decodeBase64url(signed.approval) ?? new Uint8Array();
    const check = { approval, action, kind: "app", connection: ask.connection, run: "perm-1", used: 0, since: null };
    expect(chain.verifyApproval({ ...check, now: NOW + 1000 })).toMatchObject({ ok: true, role: "passcode" });
    // It names one change, briefly: ten minutes on it no longer checks.
    expect(chain.verifyApproval({ ...check, now: NOW + 10 * 60_000 + 1000 })).toMatchObject({ ok: false });
  });
});

describe("the app's device and a connection's pre-approval", () => {
  it("signs one with its presence key for the days and the cap picked, and renews it silently, never past 30 days", async () => {
    const { device, chain } = await deviceAndSylo();
    const signed = await device.signPreapproval({ connection: "AAAAAAAAAAAAAAAAAAAAAA", perms: 2, perDay: 20, days: 3, prompt: "Confirm it’s you" });
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    const preapproval = decodeBase64url(signed.preapproval) ?? new Uint8Array();
    const verified = chain.verifyPreapproval({ preapproval, now: NOW + 1000 });
    expect(verified).toMatchObject({ ok: true, role: "passcode", connection: "AAAAAAAAAAAAAAAAAAAAAA", perms: 2, perDay: 20, first: NOW, exp: NOW + 3 * DAY });
    if (!verified.ok) {
      throw new Error(verified.code);
    }
    const parent = encodeBase64url(verified.id);
    const renewed = await device.signPreapprovalRenewal({ parent, period: 3 * DAY, ceiling: NOW + 30 * DAY });
    if (!renewed.ok) {
      throw new Error(renewed.reason);
    }
    const renewal = decodeBase64url(renewed.renewal) ?? new Uint8Array();
    expect(chain.verifyPreapproval({ preapproval, renewal, now: NOW + 2 * DAY })).toMatchObject({ ok: true, exp: NOW + 3 * DAY, first: NOW });
    // a renewal asked for past the ceiling is held to it, and one asked for once the ceiling passed isn't signed
    const capped = await device.signPreapprovalRenewal({ parent, period: 3 * DAY, ceiling: NOW + DAY });
    expect(capped.ok && chain.verifyPreapproval({ preapproval, renewal: decodeBase64url(capped.renewal) ?? new Uint8Array(), now: NOW })).toMatchObject({
      ok: true,
      exp: NOW + DAY,
    });
    expect(await device.signPreapprovalRenewal({ parent, period: 3 * DAY, ceiling: NOW })).toEqual({ ok: false, reason: "not_signed" });
  });
});
