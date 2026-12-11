// The copies of "On its own" logins on the wire (client protocol rules 1091 and 1092, capability `vault_pod`): the two frames a full device sends, the list it is told, what a
// connection that did not say the capability is refused, and what a device does with them. Nothing here carries a password: the seal is opaque bytes.
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import {
  MAX_POD_DOMAINS,
  MAX_POD_LOGINS,
  MAX_POD_SEALED_TEXT,
  type PodLoginsFrame,
  podLoginCopyFrameSchema,
  podLoginDropFrameSchema,
  podLoginGetFrameSchema,
  podLoginPutFrameSchema,
  podLoginsFrameSchema,
} from "./pod-logins.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 11, 12, 0, 0);
const ITEM = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "BBBBBBBBBBBBBBBBBBBBBB";
const put = (change: object = {}) => ({ type: "pod_login_put", item: ITEM, version: 3, epoch: 1, domains: ["example.com"], sealed: "AAAA", ...change });

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(caps: string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
  }
  return chat;
}

describe("pod_login_put", () => {
  it("takes the vault record, its version, the epoch, the sorted domains and the seal", () => {
    expect(podLoginPutFrameSchema.safeParse(put()).success).toBe(true);
    expect(podLoginPutFrameSchema.safeParse(put({ domains: ["example.com", "example.org"] })).success).toBe(true);
  });

  it("refuses a domain list out of order, repeated, empty, too long or not a domain", () => {
    const refused = (domains: string[]) => podLoginPutFrameSchema.safeParse(put({ domains })).success;
    expect(refused(["example.org", "example.com"])).toBe(false);
    expect(refused(["example.com", "example.com"])).toBe(false);
    expect(refused([])).toBe(false);
    expect(refused(Array.from({ length: MAX_POD_DOMAINS + 1 }, (_, n) => `a${String.fromCharCode(97 + (n % 26))}${"b".repeat(n % 3)}.example`))).toBe(false);
    expect(refused(["https://example.com"])).toBe(false);
    expect(refused(["Example.com"])).toBe(false);
    expect(refused(["localhost"])).toBe(false);
  });

  it("refuses an id that is not 22 characters of base64url, a version below 1, a seal that is empty, past its size or not base64url, and a member it does not define", () => {
    const refused = (change: object) => podLoginPutFrameSchema.safeParse(put(change)).success;
    expect(refused({ item: "short" })).toBe(false);
    expect(refused({ item: `${ITEM}=` })).toBe(false);
    expect(refused({ version: 0 })).toBe(false);
    expect(refused({ epoch: -1 })).toBe(false);
    expect(refused({ sealed: "" })).toBe(false);
    expect(refused({ sealed: "A".repeat(MAX_POD_SEALED_TEXT + 1) })).toBe(false);
    expect(refused({ sealed: "A".repeat(MAX_POD_SEALED_TEXT) })).toBe(true);
    expect(refused({ sealed: "not base64url!" })).toBe(false);
    expect(refused({ password: "x" })).toBe(false);
    expect(refused({ username: "x" })).toBe(false);
  });
});

describe("pod_login_drop", () => {
  it("names the item alone", () => {
    expect(podLoginDropFrameSchema.safeParse({ type: "pod_login_drop", item: ITEM }).success).toBe(true);
    expect(podLoginDropFrameSchema.safeParse({ type: "pod_login_drop", item: ITEM, version: 1 }).success).toBe(false);
  });
});

describe("pod_logins", () => {
  const kept = (item: string) => ({ item, version: 2, epoch: 1 });

  it("lists ids and numbers, each item once, at most 256, and none for an account whose mode keeps none", () => {
    expect(podLoginsFrameSchema.safeParse({ type: "pod_logins", on: true, logins: [kept(ITEM), kept(OTHER)] }).success).toBe(true);
    expect(podLoginsFrameSchema.safeParse({ type: "pod_logins", on: true, logins: [kept(ITEM), kept(ITEM)] }).success).toBe(false);
    expect(podLoginsFrameSchema.safeParse({ type: "pod_logins", on: false, logins: [kept(ITEM)] }).success).toBe(false);
    expect(podLoginsFrameSchema.safeParse({ type: "pod_logins", on: false, logins: [] }).success).toBe(true);
    const many = Array.from({ length: MAX_POD_LOGINS + 1 }, (_, n) => kept(`${String(n).padStart(4, "0")}${"A".repeat(18)}`));
    expect(podLoginsFrameSchema.safeParse({ type: "pod_logins", on: true, logins: many }).success).toBe(false);
  });

  it("says why a put was not kept, in a closed set, and carries nothing else of the login", () => {
    const refused = (code: string) => podLoginsFrameSchema.safeParse({ type: "pod_logins", on: true, logins: [], refused: { item: ITEM, code } }).success;
    expect(refused("stale_item")).toBe(true);
    expect(refused("pod_off")).toBe(true);
    expect(refused("wrong_origin")).toBe(false);
    expect(podLoginsFrameSchema.safeParse({ type: "pod_logins", on: true, logins: [{ ...kept(ITEM), domains: ["example.com"] }] }).success).toBe(false);
  });
});

describe("the capability", () => {
  it("is sent no pod_logins where the connection did not say vault_pod, and refuses the two frames from it", () => {
    expect(() => encodeServerFrame({ type: "pod_logins", on: false, logins: [] }, CAPS_MINOR)).toThrow();
    for (const frame of [JSON.stringify({ v: 1, ...put() }), JSON.stringify({ v: 1, type: "pod_login_drop", item: ITEM })]) {
      expect(receiveClientFrame("open", frame, { role: "client", minor: CAPS_MINOR })).toMatchObject({ ok: false, code: "unknown_frame" });
      const said = { role: "client", minor: CAPS_MINOR, caps: new Set(["vault_pod"]) } as const;
      expect(receiveClientFrame("open", frame, said)).toMatchObject({ ok: true });
    }
  });

  it("is a full device's alone: a browser's companion is refused device_required", () => {
    const said = { role: "companion", minor: CAPS_MINOR, caps: new Set(["vault_pod"]) } as const;
    for (const frame of [JSON.stringify({ v: 1, ...put() }), JSON.stringify({ v: 1, type: "pod_login_drop", item: ITEM })]) {
      expect(receiveClientFrame("open", frame, said)).toMatchObject({ ok: false, code: "device_required" });
    }
  });

  it("is refused on the web key page's vault connection, which takes the vault frames and the sign-in answer alone", () => {
    const said = { role: "vault", minor: CAPS_MINOR, caps: new Set(["vault_pod"]) } as const;
    for (const frame of [JSON.stringify({ v: 1, ...put() }), JSON.stringify({ v: 1, type: "pod_login_drop", item: ITEM })]) {
      const result = receiveClientFrame("open", frame, said);
      expect(result.ok).toBe(false);
    }
  });
});

describe("a device's connection", () => {
  it("sends the put and the drop only where the welcome named vault_pod, never kept to send later", () => {
    const speaking = opened(["vault_pod"]);
    expect(speaking.takesVaultPod).toBe(true);
    const { type: _, ...body } = put() as ReturnType<typeof put>;
    expect(sent(speaking.podLoginPut(body as Parameters<ChatSession["podLoginPut"]>[0]))).toEqual([put()]);
    expect(sent(speaking.podLoginDrop(ITEM))).toEqual([{ type: "pod_login_drop", item: ITEM }]);
    const silent = opened([]);
    expect(silent.takesVaultPod).toBe(false);
    expect(sent(silent.podLoginDrop(ITEM))).toEqual([]);
    speaking.disconnected();
    expect(sent(speaking.podLoginDrop(ITEM))).toEqual([]);
  });

  it("hears the list as an event, keeps the latest for a listener that starts late, and loses it with the connection", () => {
    const chat = opened(["vault_pod"]);
    const speech = { minor: CAPS_MINOR, caps: new Set(["vault_pod"]) };
    const list: PodLoginsFrame = { type: "pod_logins", on: true, logins: [{ item: ITEM, version: 3, epoch: 1 }], refused: { item: OTHER, code: "stale_item" } };
    expect(chat.received(encodeServerFrame(list, speech)).events).toContainEqual({ kind: "pod_logins", podLogins: list });
    expect(chat.podLoginsHeard).toEqual(list);
    chat.disconnected();
    expect(chat.podLoginsHeard).toBeUndefined();
  });

  it("reads the wire it writes", () => {
    const frame = put() as ClientFrame;
    expect(decodeClientFrame(encodeClientFrame(frame))).toMatchObject({ ok: true, frame: { type: "pod_login_put", item: ITEM, version: 3 } });
    const wire = encodeServerFrame({ type: "pod_logins", on: true, logins: [] }, { minor: CAPS_MINOR, caps: new Set(["vault_pod"]) });
    expect(decodeServerFrame(wire)).toMatchObject({ ok: true, frame: { type: "pod_logins", on: true } });
  });
  it("asks for a session's sub-intent naming logins, and still refuses a scope that is not one", () => {
    const speech = { minor: CAPS_MINOR, caps: new Set(["vault_pod"]) };
    const ask = (scope: string) =>
      decodeServerFrame(encodeServerFrame({ type: "intent_request", requestId: "r-1", state: "open", scope, reason: "use" } as ServerFrame, speech));
    expect(ask("logins")).toMatchObject({ ok: true, frame: { type: "intent_request", scope: "logins" } });
    expect(() => ask("logins:x")).toThrow();
    expect(() => ask("vault")).toThrow();
  });
});

describe("a listed routine whose intent names logins (rule 113)", () => {
  const routine = (change: object = {}) => ({
    routine: "AAAAAAAAAAAAAAAAAAAAAA",
    schedule: { tz: "UTC", at: [60] },
    scopes: [
      { scope: "core", epoch: 1 },
      { scope: "profile", epoch: 1 },
    ],
    root: "r".repeat(43),
    intent: "r".repeat(43),
    exp: AT + 86_400_000,
    state: "active",
    ...change,
  });
  const list = (change: object = {}) => ({ type: "routines", routines: [routine(change)] }) as ServerFrame;
  const listedOf = (frame: ServerFrame, caps: readonly string[]) => {
    const decoded = decodeServerFrame(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
    return decoded.ok && decoded.frame.type === "routines" ? decoded.frame.routines[0] : undefined;
  };
  it("says so to a connection that spoke vault_pod, as `logins: true` apart from its scopes, and not to one that did not", () => {
    expect(listedOf(list({ logins: true }), ["vault_pod"])).toMatchObject({ logins: true, scopes: [{ scope: "core" }, { scope: "profile" }] });
    expect(listedOf(list({ logins: true }), [])).not.toHaveProperty("logins");
    expect(listedOf(list(), ["vault_pod"])).not.toHaveProperty("logins");
  });
  it("lists no scope but the card's five names, and refuses `logins` as a routine's scope or a value other than true", () => {
    expect(() =>
      encodeServerFrame(
        list({
          scopes: [
            { scope: "core", epoch: 1 },
            { scope: "logins", epoch: 1 },
          ],
        }),
        { minor: CAPS_MINOR, caps: new Set(["vault_pod"]) },
      ),
    ).toThrow();
    expect(() => encodeServerFrame(list({ logins: false }), { minor: CAPS_MINOR, caps: new Set(["vault_pod"]) })).toThrow();
  });
});

describe("the sub-intent for logins a device holds while connected (rule 1092)", () => {
  const signer = {
    session: (activationKey: string) => ({ type: "session" as const, intent: activationKey, sealedKeys: "AA" }),
    subIntent: (activationKey: string, scope: string) =>
      scope === "logins" ? { type: "session" as const, intent: `${activationKey}-logins`, sealedKeys: "CC" } : undefined,
  };
  /** Opens a connection and returns the frames each step sent, the first being the welcome's. */
  function open(caps: string[], options: { companion?: true } = {}): { chat: ChatSession; welcomed: ClientFrame[] } {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", ...(options.companion === undefined ? { signer } : { companion: true }) });
    chat.connected();
    const welcomed: ClientFrame[] = [];
    for (const frame of [
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps, activationKey: "key-1" },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      welcomed.push(...sent(chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }))));
    }
    return { chat, welcomed };
  }
  const subs = (frames: readonly ClientFrame[]) => frames.filter((frame) => frame.type === "session" && frame.intent === "key-1-logins");

  it("asks the signer for logins, and sends the sub-intent now when the connection speaks vault_pod", () => {
    const { chat, welcomed } = open(["vault_pod"]);
    expect(subs(welcomed)).toEqual([]);
    expect(subs(sent(chat.holdLoginsLease(true)))).toHaveLength(1);
  });

  it("sends it again with every session the connection signs while the lease is held, and not after it is let go", () => {
    const { chat } = open(["vault_pod"]);
    chat.holdLoginsLease(true);
    chat.disconnected();
    chat.connected();
    const again: ClientFrame[] = [];
    for (const frame of [
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["vault_pod"], activationKey: "key-1" },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      again.push(...sent(chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["vault_pod"]) }))));
    }
    expect(subs(again)).toHaveLength(1);
    expect(subs(sent(chat.holdLoginsLease(false)))).toEqual([]);
  });

  it("sends none on a connection that did not say vault_pod, and none for a companion", () => {
    const silent = open([]);
    expect(subs(sent(silent.chat.holdLoginsLease(true)))).toEqual([]);
    const companion = open(["vault_pod"], { companion: true });
    expect(subs(sent(companion.chat.holdLoginsLease(true)))).toEqual([]);
  });
});

describe("capability pod_made (rules 1164 to 1167)", () => {
  const speech = (caps: readonly string[]) => ({ minor: CAPS_MINOR, caps: new Set(caps) });
  const list: PodLoginsFrame = {
    type: "pod_logins",
    on: true,
    makes: true,
    logins: [
      { item: ITEM, version: 1, epoch: 1, made: true },
      { item: OTHER, version: 2, epoch: 1 },
    ],
  };
  const heard = (frame: ServerFrame, caps: readonly string[]) => {
    const decoded = decodeServerFrame(encodeServerFrame(frame, speech(caps)));
    return decoded.ok ? decoded.frame : undefined;
  };

  it("says `makes` and marks a made entry only to a connection that spoke pod_made, and lowers both for one that did not", () => {
    expect(heard(list, ["vault_pod", "pod_made"])).toEqual(list);
    const lowered = heard(list, ["vault_pod"]);
    expect(lowered).toEqual({
      type: "pod_logins",
      on: true,
      logins: [
        { item: ITEM, version: 1, epoch: 1 },
        { item: OTHER, version: 2, epoch: 1 },
      ],
    });
    expect(JSON.stringify(lowered)).not.toMatch(/makes|made/u);
  });

  it("takes `makes` and `made` as `true` alone, and `makes` only where the mode keeps copies", () => {
    expect(podLoginsFrameSchema.safeParse({ ...list, makes: false }).success).toBe(false);
    expect(podLoginsFrameSchema.safeParse({ ...list, logins: [{ item: ITEM, version: 1, epoch: 1, made: false }] }).success).toBe(false);
    expect(podLoginsFrameSchema.safeParse({ type: "pod_logins", on: false, makes: true, logins: [] }).success).toBe(false);
  });

  it("answers an ask that finds no made copy with `not_made`, and lowers that for a connection that cannot have asked", () => {
    const refusal: PodLoginsFrame = { type: "pod_logins", on: true, logins: [], refused: { item: ITEM, code: "not_made" } };
    expect(heard(refusal, ["vault_pod", "pod_made"])).toEqual(refusal);
    expect(heard(refusal, ["vault_pod"])).toEqual({ type: "pod_logins", on: true, logins: [] });
  });

  it("sends the copy to a connection that spoke pod_made alone, and the copy is opaque seal bytes and numbers", () => {
    const copy: ServerFrame = { type: "pod_login_copy", item: ITEM, version: 1, sealed: "AAAA" };
    expect(heard(copy, ["vault_pod", "pod_made"])).toEqual(copy);
    expect(() => encodeServerFrame(copy, speech(["vault_pod"]))).toThrow();
    expect(podLoginCopyFrameSchema.safeParse({ ...copy, password: "x" }).success).toBe(false);
    expect(podLoginCopyFrameSchema.safeParse({ ...copy, sealed: "" }).success).toBe(false);
    expect(podLoginCopyFrameSchema.safeParse({ ...copy, sealed: "A".repeat(MAX_POD_SEALED_TEXT + 1) }).success).toBe(false);
    expect(Object.keys(podLoginCopyFrameSchema.shape).sort()).toEqual(["item", "sealed", "type", "version"]);
  });

  it("takes pod_login_get from a full device's connection that spoke pod_made, and refuses it from every other", () => {
    const wire = JSON.stringify({ v: 1, type: "pod_login_get", item: ITEM });
    expect(podLoginGetFrameSchema.safeParse({ type: "pod_login_get", item: ITEM, version: 1 }).success).toBe(false);
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR, caps: new Set(["vault_pod"]) })).toMatchObject({
      ok: false,
      code: "unknown_frame",
    });
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR, caps: new Set(["vault_pod", "pod_made"]) })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", wire, { role: "companion", minor: CAPS_MINOR, caps: new Set(["vault_pod", "pod_made"]) })).toMatchObject({
      ok: false,
      code: "device_required",
    });
    expect(receiveClientFrame("open", wire, { role: "vault", minor: CAPS_MINOR, caps: new Set(["vault_pod", "pod_made"]) }).ok).toBe(false);
  });

  it("a device's connection asks and hears the copy only where the welcome named pod_made", () => {
    const speaking = opened(["vault_pod", "pod_made"]);
    expect(speaking.takesPodMade).toBe(true);
    expect(sent(speaking.podLoginGet(ITEM))).toEqual([{ type: "pod_login_get", item: ITEM }]);
    const copy: ServerFrame = { type: "pod_login_copy", item: ITEM, version: 1, sealed: "AAAA" };
    expect(speaking.received(encodeServerFrame(copy, speech(["vault_pod", "pod_made"]))).events).toContainEqual({ kind: "pod_login_copy", copy });
    const older = opened(["vault_pod"]);
    expect(older.takesPodMade).toBe(false);
    expect(sent(older.podLoginGet(ITEM))).toEqual([]);
  });
});
