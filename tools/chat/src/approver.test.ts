// A dev user's own dev device signing approvals of approval cards, in the crypto core: what it signs is what your Sylo's check takes (crypto
// objects spec, rule 78), it signs nothing for a card it can't read or whose time has passed, and a production verifier takes none of it.
import { SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { actionLines, DevApprover } from "./approver.ts";
import { SigningDevice } from "./device.ts";

const AT = Date.UTC(2026, 9, 27, 12, 0, 0);
const NOW = AT + 60_000;

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** A dev device whose account starts with it, and your Sylo's view of that account's chain, each in a core instance of its own. */
async function deviceAndSylo() {
  const module = await loadModule();
  const crypto = SyloCrypto.instantiate(module, { environment: "local" });
  const device = crypto.createDevDevice();
  const genesis = device.genesis({ at: AT, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: AT })) });
  if (!genesis.ok) {
    throw new Error(genesis.code);
  }
  const opened = crypto.openChain({ heads: [genesis.head], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const signing = new SigningDevice({ crypto, device, chain: opened.chain, now: () => NOW });
  const sylo = SyloCrypto.instantiate(module, { environment: "staging" });
  const syloChain = sylo.openChain({ heads: [genesis.head], pinned: { account: opened.account } });
  if (!syloChain.ok) {
    throw new Error(syloChain.code);
  }
  return { module, crypto, signing, genesis: genesis.head, sylo, chain: syloChain.chain };
}

/** A test send's action object, as `sylo test send` proposes one for the account (crypto objects spec, rules 75 and 76). */
function testSend(crypto: SyloCrypto, account: Uint8Array, extra: TapeMap = {}): { readonly action: string; readonly bytes: Uint8Array } {
  const members: TapeMap = {
    kind: "send",
    account,
    run: "run-1",
    idem: new Uint8Array(16).fill(7),
    connection: "test",
    to: ["ana@example.com"],
    text: "Lunch at 1?",
    ...extra,
  };
  const encoded = crypto.encodeObject("action", members);
  if (!encoded.ok) {
    throw new Error(encoded.code);
  }
  return { action: encodeBase64url(encoded.bytes), bytes: encoded.bytes };
}

describe("the dev device's approvals", () => {
  it("signs only kinds that can't spend, never a purchase, whoever asks: a payment is approved only on the person's own device", async () => {
    const { crypto, signing } = await deviceAndSylo();
    const members: TapeMap = {
      kind: "purchase",
      account: signing.account,
      run: "run-1",
      idem: new Uint8Array(16).fill(7),
      connection: "box",
      merchant: "shop.example.com",
      amount: 2399,
      currency: "USD",
      payment: "site-card",
      items: "AAA batteries x2",
    };
    const encoded = crypto.encodeObject("action", members);
    if (!encoded.ok) {
      throw new Error(encoded.code);
    }
    const action = encodeBase64url(encoded.bytes);
    expect(new DevApprover(signing, () => NOW).sign({ action, expires: NOW + 3_600_000 })).toEqual({ ok: false, reason: "spends" });
  });

  it("signs, with its passcode key, an approval of the card's action object that your Sylo's check takes, for one use", async () => {
    const { crypto, signing, chain } = await deviceAndSylo();
    const { action, bytes: actionBytes } = testSend(crypto, signing.account);
    const signed = new DevApprover(signing, () => NOW).sign({ action, expires: NOW + 3_600_000 });
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    const check = {
      approval: bytes(signed.approval),
      action: actionBytes,
      kind: "send",
      connection: "test",
      run: "run-1",
      now: NOW + 1000,
      since: AT - 3_600_000,
    };
    expect(chain.verifyApproval({ ...check, used: 0 })).toMatchObject({ ok: true, role: "passcode", count: 1 });
    expect(chain.verifyApproval({ ...check, used: 1 })).toEqual({ ok: false, code: "approval_used_up" });
    expect(chain.verifyApproval({ ...check, used: 0, run: "run-2" })).toEqual({ ok: false, code: "wrong_run" });
    expect(chain.verifyApproval({ ...check, used: 0, connection: "other" })).toEqual({ ok: false, code: "wrong_action" });
  });

  it("lasts until the card's expires, or a day, whichever comes first, from its own clock", async () => {
    const { crypto, signing } = await deviceAndSylo();
    const { action } = testSend(crypto, signing.account);
    const exp = (expires: number): unknown => {
      const signed = new DevApprover(signing, () => NOW).sign({ action, expires });
      const decoded = signed.ok ? crypto.decodeObject("approval", bytes(signed.approval)) : undefined;
      return decoded?.ok === true ? [decoded.object.nbf, decoded.object.exp] : undefined;
    };
    expect(exp(NOW + 600_000)).toEqual([NOW, NOW + 600_000]);
    expect(exp(NOW + 3 * 86_400_000)).toEqual([NOW, NOW + 86_400_000]);
  });

  it("signs nothing for a card past its time, another account's action, or what isn't an action", async () => {
    const { crypto, signing } = await deviceAndSylo();
    const approver = new DevApprover(signing, () => NOW);
    const { action } = testSend(crypto, signing.account);
    expect(approver.sign({ action, expires: NOW })).toEqual({ ok: false, reason: "expired" });
    const other = testSend(crypto, new Uint8Array(32).fill(9));
    expect(approver.read(other.action)).toBeUndefined();
    expect(approver.sign({ action: other.action, expires: NOW + 60_000 })).toEqual({ ok: false, reason: "unreadable" });
    expect(approver.sign({ action: "not-an-action", expires: NOW + 60_000 })).toEqual({ ok: false, reason: "unreadable" });
    expect(approver.read(action)).toMatchObject({ kind: "send", to: ["ana@example.com"], text: "Lunch at 1?" });
  });

  it("is refused in production: a production verifier opens no chain that lists a dev device", async () => {
    const { module, signing, genesis } = await deviceAndSylo();
    const production = SyloCrypto.instantiate(module, { environment: "production" });
    expect(production.openChain({ heads: [genesis], pinned: { account: signing.account } })).toEqual({ ok: false, code: "dev_device" });
  });
});

describe("what a card says on the terminal", () => {
  it("is written from the action object: the kind, where it goes through, and every member a person reads, the whole text included", async () => {
    const { crypto, signing } = await deviceAndSylo();
    const { action } = testSend(crypto, signing.account, { subject: "Plans", text: "Lunch at 1?\nThe usual place." });
    const object = new DevApprover(signing, () => NOW).read(action);
    expect(object === undefined ? [] : actionLines("card-1", object)).toEqual([
      "· card card-1 asks to send a message, a test: nothing is sent",
      "    to: ana@example.com",
      "    subject: Plans",
      "    Lunch at 1?",
      "    The usual place.",
    ]);
    expect(actionLines("card-2", { kind: "event", connection: "c-1", title: "Dentist", start: AT, end: AT + 3_600_000 })).toEqual([
      "· card card-2 asks to add or change an event, through c-1",
      "    what: Dentist",
      `    starts: ${new Date(AT).toISOString()}`,
      `    ends: ${new Date(AT + 3_600_000).toISOString()}`,
    ]);
  });
});

describe("the dev device's routine intents", () => {
  const Schedule = { tz: "Europe/Lisbon", at: [540], days: [1, 2, 3, 4, 5] };
  const card = (extra: Record<string, unknown> = {}) =>
    ({ type: "card", cardId: "card-1", kind: "routine", state: "open", schedule: Schedule, scopes: ["core"], expires: NOW + 600_000, ...extra }) as never;

  it("signs the card's routine with its passcode key as a phone does, which your Sylo's check takes, and seals a deposit the key-release Worker opens", async () => {
    const { module, signing, chain, genesis, sylo } = await deviceAndSylo();
    const worker = sylo.createKeyRelease().keyRelease;
    const taken: { path: string; body: Record<string, string> }[] = [];
    const fetchFn = (async (url: URL, init: RequestInit) => {
      taken.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const approver = new DevApprover(signing, () => NOW, {
      api: "https://api.example.com",
      backendToken: async () => "t",
      recipient: worker.recipientPk,
      fetch: fetchFn,
    });
    const signed = await approver.signRoutine(card());
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    expect(signed.deposited).toBe(true);
    const intent = bytes(signed.intent);
    expect(chain.verifyIntent({ intent, now: NOW, as: "background", cancelled: [] })).toMatchObject({
      ok: true,
      kind: "routine",
      role: "passcode",
      routine: signed.routine,
      scopes: [{ scope: "core", epoch: 1 }],
      nbf: NOW,
      exp: NOW + 400 * 86_400_000,
    });
    expect(taken.map((each) => each.path)).toEqual(["/v1/deposits"]);
    const deposit = bytes(taken[0]?.body.deposit ?? "");
    expect(bytes(taken[0]?.body.intent ?? "")).toEqual(intent);
    expect(worker.openDeposit({ chain, intent, cancelled: [], now: NOW, deposit })).toMatchObject({ ok: true, routine: signed.routine });
    // A production verifier takes none of it: the device is a dev device.
    const production = SyloCrypto.instantiate(module, { environment: "production" });
    expect(production.openChain({ heads: [genesis], pinned: null })).toEqual({ ok: false, code: "dev_device" });
  });

  it("keeps the routine's own id when the card names one, and signs with no deposit where the build carries no key set", async () => {
    const { signing } = await deviceAndSylo();
    const approver = new DevApprover(signing, () => NOW);
    const signed = await approver.signRoutine(card({ routine: "AAECAwQFBgcICQoLDA0ODw" }));
    expect(signed).toMatchObject({ ok: true, routine: "AAECAwQFBgcICQoLDA0ODw", deposited: false });
  });

  it("signs nothing for a look card, a card that reaches the person's connected accounts, an epoch it has none of, or allowances it can't read", async () => {
    const { signing } = await deviceAndSylo();
    const approver = new DevApprover(signing, () => NOW);
    expect(await approver.signRoutine(card({ look: true }))).toEqual({ ok: false, reason: "refused" });
    expect(await approver.signRoutine(card({ scopes: ["connectors", "core"] }))).toEqual({ ok: false, reason: "refused" });
    expect(await approver.signRoutine(card({ scopes: ["core", "files"] }))).toMatchObject({ ok: false, reason: "not_signed" });
    expect(await approver.signRoutine(card({ allow: "AAAA" }))).toEqual({ ok: false, reason: "unreadable" });
  });

  it("cancels the routines it signed, and only those, with a statement your Sylo's check takes naming the routine", async () => {
    const { signing, chain } = await deviceAndSylo();
    const sent: { path: string; body: Record<string, string> }[] = [];
    const fetchFn = (async (url: URL, init: RequestInit) => {
      sent.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      return Response.json({ sylo: { cancel: "recorded" }, keyrelease: { cancel: "recorded" } });
    }) as unknown as typeof fetch;
    const approver = new DevApprover(signing, () => NOW, {
      api: "https://api.example.com",
      backendToken: async () => "t",
      recipient: undefined,
      fetch: fetchFn,
    });
    expect(await approver.cancelSigned("https://edge.example.com")).toEqual([]);
    await approver.signRoutine(card({ routine: "AAECAwQFBgcICQoLDA0ODw" }));
    await approver.signRoutine(card({ look: true }));
    const cancelled = await approver.cancelSigned("https://edge.example.com");
    expect(cancelled).toEqual([{ routine: "AAECAwQFBgcICQoLDA0ODw", recorded: true }]);
    expect(sent.map((each) => each.path)).toEqual([`/v1/cancel/${encodeBase64url(signing.account)}`]);
    const statement = bytes(sent[0]?.body.cancel ?? "");
    expect(Object.keys(sent[0]?.body ?? {})).toEqual(["cancel"]);
    // The statement is the vectors' cancel-routine shape: type cancel, naming the routine by its id, the account's and signed by one of its keys.
    expect(signing.crypto.decodeObject("cancel", statement)).toMatchObject({
      ok: true,
      object: { v: 1, type: "cancel", account: signing.account, bundle: chain.last().head, routine: "AAECAwQFBgcICQoLDA0ODw", at: NOW },
    });
    expect(chain.verifyCancel(statement, NOW)).toMatchObject({ ok: true, names: "routine", target: "AAECAwQFBgcICQoLDA0ODw", role: "background" });
  });

  it("says why a cancel was not recorded: the edge's refusal, or no answer", async () => {
    const { signing } = await deviceAndSylo();
    const answers = [Response.json({ sylo: { cancel: "unknown_bundle_head" } }), "down"] as const;
    let at = 0;
    const fetchFn = (async () => {
      const answer = answers[at++];
      if (answer === "down") {
        throw new Error("offline");
      }
      return answer;
    }) as unknown as typeof fetch;
    const approver = new DevApprover(signing, () => NOW, {
      api: "https://api.example.com",
      backendToken: async () => "t",
      recipient: undefined,
      fetch: fetchFn,
    });
    await approver.signRoutine(card({ routine: "AAECAwQFBgcICQoLDA0ODw" }));
    await approver.signRoutine(card({ routine: "AAAAAAAAAAAAAAAAAAAAAA" }));
    expect(await approver.cancelSigned("https://edge.example.com")).toEqual([
      { routine: "AAECAwQFBgcICQoLDA0ODw", recorded: false, detail: "unknown_bundle_head" },
      { routine: "AAAAAAAAAAAAAAAAAAAAAA", recorded: false, detail: "edge not reached" },
    ]);
  });
});
