// Custom connectors (client protocol rules 1148 to 1155): the four frames, who may send and be sent them, and the session's two calls.
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import type { ServerFrame } from "./frames.ts";
import { ChatSession } from "./session.ts";

const PROPOSAL = "A".repeat(22);
const proposed: ServerFrame = {
  type: "custom_proposed",
  probeId: "p1",
  proposalId: PROPOSAL,
  title: "Example",
  endpointHost: "mcp.example.com",
  authHost: "auth.example.com",
  kind: "remote",
  runs: "sylo",
  tools: 2,
  toolNames: ["a", "b"],
  by: "person",
  expires: 1000,
};
const speech = { minor: CAPS_MINOR, caps: new Set(["custom_connectors"]) };
const wire = (body: object) => JSON.stringify({ v: 1, ...body });
const asClient = (body: object, caps = speech.caps, role: "client" | "companion" = "client") =>
  receiveClientFrame("open", wire(body), { role, minor: CAPS_MINOR, caps });

describe("custom_probe and custom_connect", () => {
  it("are taken from a device that said custom_connectors and refused, as unknown, from one that did not", () => {
    const probe = { type: "custom_probe", probeId: "p1", url: "https://mcp.example.com/mcp" };
    expect(asClient(probe)).toMatchObject({ ok: true });
    expect(asClient(probe, new Set())).toMatchObject({ ok: false, code: "unknown_frame" });
    const connect = { type: "custom_connect", connectId: "c1", return: "web", proposalId: PROPOSAL };
    expect(asClient(connect)).toMatchObject({ ok: true });
    expect(asClient(connect, new Set())).toMatchObject({ ok: false, code: "unknown_frame" });
  });

  it("are refused a browser's companion, which holds no key to sign the sub-intent", () => {
    expect(asClient({ type: "custom_probe", probeId: "p1", url: "https://mcp.example.com/mcp" }, speech.caps, "companion")).toMatchObject({
      ok: false,
      code: "device_required",
    });
  });

  it("name exactly one of a proposal and a server, and cap the address", () => {
    const base = { type: "custom_connect", connectId: "c1", return: "native" };
    expect(asClient({ ...base, server: "x-example" })).toMatchObject({ ok: true });
    expect(asClient(base)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(asClient({ ...base, server: "x-example", proposalId: PROPOSAL })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(asClient({ ...base, server: "example" })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(asClient({ ...base, proposalId: "short" })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(asClient({ type: "custom_probe", probeId: "p1", url: `https://${"a".repeat(2048)}` })).toMatchObject({ ok: false, code: "invalid_frame" });
  });
});

describe("custom_proposed and custom_consent", () => {
  it("round trip for a connection that speaks the capability and are not defined for one that does not", () => {
    expect(decodeServerFrame(encodeServerFrame(proposed, speech))).toEqual({ ok: true, frame: proposed });
    expect(() => encodeServerFrame(proposed, CAPS_MINOR)).toThrow(FrameError);
    const consent: ServerFrame = { type: "custom_consent", connectId: "c1", url: "https://auth.example.com/authorize?state=x", expires: 5 };
    expect(decodeServerFrame(encodeServerFrame(consent, speech))).toEqual({ ok: true, frame: consent });
    expect(() => encodeServerFrame(consent, CAPS_MINOR)).toThrow(FrameError);
  });

  it("is a failure with a probeId and a code and nothing else, or a proposal with every member", () => {
    const failure: ServerFrame = { type: "custom_proposed", probeId: "p1", code: "not_mcp" };
    expect(decodeServerFrame(encodeServerFrame(failure, speech))).toEqual({ ok: true, frame: failure });
    expect(() => encodeServerFrame({ ...proposed, code: "not_mcp" }, speech)).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "custom_proposed", code: "not_mcp" }, speech)).toThrow(FrameError);
    const { title: _title, ...noTitle } = proposed as Extract<ServerFrame, { type: "custom_proposed" }>;
    expect(() => encodeServerFrame(noTitle as ServerFrame, speech)).toThrow(FrameError);
  });

  it("holds a server's text to plain cut lines and a consent page to one https address", () => {
    expect(() => encodeServerFrame({ ...proposed, title: "a\nb" } as ServerFrame, speech)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...proposed, title: "x".repeat(65) } as ServerFrame, speech)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...proposed, toolNames: Array.from({ length: 9 }, () => "t") } as ServerFrame, speech)).toThrow(FrameError);
    for (const url of ["http://auth.example.com/a", "https://auth.example.com/a b", `https://auth.example.com/${"a".repeat(4096)}`]) {
      expect(() => encodeServerFrame({ type: "custom_consent", connectId: "c1", url, expires: 5 }, speech), url).toThrow(FrameError);
    }
  });
});

describe("the session", () => {
  const open = (caps: readonly string[]): ChatSession => {
    const chat = new ChatSession({ afterSeq: 0, newId: () => "id-1", caps: ["custom_connectors"] });
    chat.connected();
    chat.received(encodeServerFrame({ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [...caps] }));
    return chat;
  };

  it("sends a probe only where the capability was settled, and says what came back", () => {
    const yes = open(["custom_connectors"]);
    expect(yes.takesCustomConnectors).toBe(true);
    const sent = yes.customProbe("p1", "https://mcp.example.com/mcp").frames.map((text) => decodeClientFrame(text));
    expect(sent).toEqual([{ ok: true, frame: { type: "custom_probe", probeId: "p1", url: "https://mcp.example.com/mcp" } }]);
    const step = yes.received(encodeServerFrame(proposed, speech));
    expect(step.events).toContainEqual({ kind: "custom_proposed", proposed });
    const no = open([]);
    expect(no.takesCustomConnectors).toBe(false);
    expect(no.customProbe("p1", "https://mcp.example.com/mcp").frames).toEqual([]);
    expect(no.customConnect("c1", { proposalId: PROPOSAL }, "web").events).toContainEqual({ kind: "account_not_sent", connectId: "c1" });
  });

  it("puts the tap's frame after nothing of its own making: encodeClientFrame writes what the codec reads", () => {
    const text = encodeClientFrame({ type: "custom_connect", connectId: "c1", return: "web", server: "x-example" });
    expect(decodeClientFrame(text)).toEqual({ ok: true, frame: { type: "custom_connect", connectId: "c1", return: "web", server: "x-example" } });
  });
});
