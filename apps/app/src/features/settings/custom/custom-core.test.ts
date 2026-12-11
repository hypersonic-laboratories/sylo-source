// The custom core's one boundary on the device: a sign-in page opens only after the check passes for the host the person was shown, and nothing connects before a tap.

import { describe, expect, it, vi } from "vitest";
import type { PermissionsSigned } from "@/core/connect/accounts";
import type { ConsentBrowser } from "@/core/connect/connect-core";
import { addCardProposal, type CustomProposal } from "./custom-connectors";
import { type ConsentCheck, type CustomChat, CustomCore, type CustomEvent } from "./custom-core";

const proposal: CustomProposal = {
  proposalId: "p1",
  title: "Acme",
  endpointHost: "mcp.acme.example.com",
  authHost: "login.acme.example.com",
  runs: "sylo",
  tools: 2,
  toolNames: ["a", "b"],
  by: "person",
  expires: 0,
};

function rig(check: ConsentCheck, consentUrl = "https://login.acme.example.com/authorize?x=1") {
  const listeners = new Set<(e: CustomEvent) => void>();
  const say = (e: CustomEvent) => [...listeners].forEach((l) => l(e));
  const sent: string[] = [];
  const chat: CustomChat = {
    takesCustom: true,
    customProbe: (probeId) => {
      sent.push("probe");
      queueMicrotask(() => say({ kind: "custom_proposed", probeId, proposal }));
    },
    customConnect: (connectId) => {
      sent.push("connect");
      queueMicrotask(() => say({ kind: "custom_consent", connectId, url: consentUrl, expires: Date.now() + 60_000 }));
    },
    disconnectAccount: () => undefined,
    onCustom: (l) => (listeners.add(l), () => listeners.delete(l)),
  };
  const shown: string[] = [];
  const browser: ConsentBrowser = { begin: () => ({ show: (url) => (shown.push(url), new Promise<never>(() => undefined)), close: () => undefined }) };
  let n = 0;
  const core = new CustomCore({
    chat,
    device: { ensureEpoch: async () => true, read: async () => [] },
    browser,
    callback: "https://edge.example.com/cb",
    returnTo: "web",
    newId: () => `id${++n}`,
    check,
    waitMs: 200,
    patienceMs: 200,
  });
  return { core, sent, shown, say };
}

describe("probing", () => {
  it("sends only a probe: nothing connects until connect is called", async () => {
    const r = rig(() => ({ ok: true }));
    const end = await r.core.probe("https://mcp.acme.example.com/mcp", new AbortController().signal);
    expect(end).toMatchObject({ ok: true });
    expect(r.sent).toEqual(["probe"]);
  });
});

describe("the sign-in page", () => {
  it("is checked against the host the person was shown, and opened when it passes", async () => {
    const check = vi.fn<ConsentCheck>(() => ({ ok: true }));
    const r = rig(check);
    await r.core.probe("https://mcp.acme.example.com/mcp", new AbortController().signal);
    void r.core.connect({ proposalId: "p1" }, () => undefined);
    await vi.waitFor(() => expect(r.shown).toHaveLength(1));
    expect(check).toHaveBeenCalledWith("https://login.acme.example.com/authorize?x=1", {
      authOrigin: "https://login.acme.example.com",
      callback: "https://edge.example.com/cb",
    });
  });

  it("is never opened when the check refuses it, and the person is told why", async () => {
    const r = rig(() => ({ ok: false, code: "wrong_redirect" }));
    await r.core.probe("https://mcp.acme.example.com/mcp", new AbortController().signal);
    const end = await r.core.connect({ proposalId: "p1" }, () => undefined);
    expect(end).toEqual({ kind: "failed", code: "wrong_redirect" });
    expect(r.shown).toEqual([]);
  });

  it("is never opened for a proposal that showed no sign-in host, even where the check would pass", async () => {
    const check = vi.fn<ConsentCheck>(() => ({ ok: true }));
    const r = rig(check);
    const end = await r.core.connect({ proposalId: "never-shown" }, () => undefined);
    expect(end).toEqual({ kind: "failed", code: "wrong_endpoint" });
    expect(check).not.toHaveBeenCalled();
    expect(r.shown).toEqual([]);
  });
});

describe("an Add card in the chat", () => {
  const made: CustomProposal = { ...proposal, proposalId: "abcdefghijklmnopqrstuv", by: "sylo", forTask: "your docs", expires: Date.now() + 600_000 };

  it("is drawn from a proposal your Sylo told this device of, and that alone connects nothing", async () => {
    const r = rig(() => ({ ok: true }));
    expect(r.core.proposed(made.proposalId)).toBeUndefined();
    r.say({ kind: "custom_proposed", proposal: made });
    expect(r.core.proposed(made.proposalId)).toEqual(made);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.sent).toEqual([]);
    expect(r.shown).toEqual([]);
  });

  it("connects only on the tap, with the sign-in page held to the host the card showed", async () => {
    const check = vi.fn<ConsentCheck>(() => ({ ok: true }));
    const r = rig(check);
    r.say({ kind: "custom_proposed", proposal: made });
    void r.core.connect({ proposalId: made.proposalId }, () => undefined);
    await vi.waitFor(() => expect(r.shown).toHaveLength(1));
    expect(r.sent).toEqual(["connect"]);
    expect(check).toHaveBeenCalledWith(expect.any(String), { authOrigin: "https://login.acme.example.com", callback: "https://edge.example.com/cb" });
  });

  it("does not stand once it lapsed", () => {
    const r = rig(() => ({ ok: true }));
    r.say({ kind: "custom_proposed", proposal: { ...made, expires: Date.now() - 1 } });
    expect(r.core.proposed(made.proposalId)).toBeUndefined();
  });

  it("is told of an id no card can name by anything but its own proposal", () => {
    expect(addCardProposal(`add-${made.proposalId}`)).toBe(made.proposalId);
    expect(addCardProposal("slack")).toBeUndefined();
    expect(addCardProposal("add-ABCDEFGHIJKLMNOPQRSTUV")).toBeUndefined();
    expect(addCardProposal("add-abc")).toBeUndefined();
  });
});

describe("lowering a connection's level", () => {
  function levelRig(outcome: string) {
    const listeners = new Set<(e: CustomEvent) => void>();
    const asked: unknown[][] = [];
    const signed: unknown[] = [];
    const chat: CustomChat = {
      takesCustom: true,
      customProbe: () => undefined,
      customConnect: () => undefined,
      disconnectAccount: () => undefined,
      changePermissions: (requestId, connection, allow, from, approval) => {
        asked.push(approval === undefined ? [connection, [...allow], from] : [connection, [...allow], from, approval]);
        queueMicrotask(() => listeners.forEach((l) => l({ kind: "permissions_result", requestId, outcome })));
      },
      onCustom: (l) => (listeners.add(l), () => listeners.delete(l)),
    };
    const account = (level: "read" | "act") => ({ id: "c1", label: "A", level, lapsed: false, connectedAt: 1, generation: 4 });
    const make = (level: "read" | "act", sign?: PermissionsSigned) =>
      new CustomCore({
        chat,
        device: {
          ensureEpoch: async () => true,
          ...(sign === undefined
            ? {}
            : {
                signPermissions: async (ask: { connector: string; connection: string; wanted: readonly string[]; from: number }) => {
                  signed.push({ connector: ask.connector, connection: ask.connection, wanted: ask.wanted, from: ask.from });
                  return sign;
                },
              }),
          read: async () => [
            { server: "x-a", title: "A", host: "h", runs: "sylo", added: { by: "person", at: 1 }, accounts: [account(level)], tools: [], reachable: true },
          ],
        },
        browser: { begin: () => ({ show: () => new Promise<never>(() => undefined), close: () => undefined }) },
        callback: "https://edge.example.com/cb",
        returnTo: "web",
        newId: () => "r1",
        check: () => ({ ok: true }),
      });
    return { asked, signed, make };
  }

  it("sends allow read from the record's generation, and reads the records again", async () => {
    const r = levelRig("changed");
    const core = r.make("act");
    await core.refresh();
    expect(await core.setLevel("c1", "read")).toBe(true);
    expect(r.asked).toEqual([["c1", ["read"], 4]]);
  });

  it("raises a lowered connection only with the device's signed approval, sent with the change", async () => {
    const r = levelRig("changed");
    const core = r.make("read", { ok: true, action: "ACT", approval: "APP" });
    await core.refresh();
    expect(await core.setLevel("c1", "act")).toBe(true);
    expect(r.asked).toEqual([["c1", ["read", "act"], 4, { action: "ACT", approval: "APP" }]]);
    expect(r.signed).toEqual([{ connector: "x-a", connection: "c1", wanted: ["read", "act"], from: 4 }]);
  });

  it("sends nothing when the person does not pass the check", async () => {
    const r = levelRig("changed");
    const core = r.make("read", { ok: false, reason: "not_signed" });
    await core.refresh();
    expect(await core.setLevel("c1", "act")).toBe(false);
    expect(r.asked).toEqual([]);
  });

  it("says no when the change was refused", async () => {
    const r = levelRig("failed");
    const core = r.make("act");
    await core.refresh();
    expect(await core.setLevel("c1", "read")).toBe(false);
  });
});
