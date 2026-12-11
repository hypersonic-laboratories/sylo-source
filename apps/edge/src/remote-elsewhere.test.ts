// A session another program is writing (capability `remote_elsewhere`, device-host change `host-readiness`): the host's line carries `elsewhere` and the program's word, the edge
// passes it into the session's entry, and a connection that does not say the capability is sent the list without it.
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import vectors from "../../../docs/specs/device-host/v1.vectors.json" with { type: "json" };
import { parseSessions } from "./remote.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const sessions = (elsewhere: "" | "terminal" | "claude_app" | "ide" | "rs") => [
  { session: SESSION, folder: FOLDER, first: "Fix", state: "waiting" as const, minutes: 1, elsewhere },
];
type Vector = { operation: string; id: string; inputs: { elsewhere: string; deliver: boolean; readable: boolean }; expected: { reach: string } };
const list = (frame: ServerFrame) => frame as Extract<ServerFrame, { type: "remote_sessions" }>;

describe("a session another program is writing", () => {
  it("passes the program's word into the session's entry", async () => {
    const r = await rig({ sessions: sessions("terminal") });
    const got = list(await r.ask({ type: "remote_list", requestId: "rq-list" }));
    expect(got.sessions).toEqual([expect.objectContaining({ session: SESSION, elsewhere: { program: "terminal" } })]);
  });

  it("says another app when the host cannot name it", async () => {
    const r = await rig({ sessions: sessions("") });
    const got = list(await r.ask({ type: "remote_list", requestId: "rq-list" }));
    expect(got.sessions).toEqual([expect.objectContaining({ session: SESSION, elsewhere: {} })]);
  });

  it("drops elsewhere for a connection that does not say the capability", async () => {
    const r = await rig({ sessions: sessions("ide") });
    const frame = await r.ask({ type: "remote_list", requestId: "rq-list" });
    const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_elsewhere"]) };
    const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
    expect(JSON.parse(encodeServerFrame(frame, Speaks))).toMatchObject({ sessions: [{ elsewhere: { program: "ide" } }] });
    const old = JSON.parse(encodeServerFrame(frame, Not)) as { sessions: Record<string, unknown>[] };
    expect(old.sessions[0]).not.toHaveProperty("elsewhere");
  });
});

describe("a session whose words go through the program that owns it", () => {
  it("lists with deliver, and takes a send that a session elsewhere without it refuses", async () => {
    const r = await rig({
      sessions: [
        { session: SESSION, folder: FOLDER, first: "Fix", state: "ended" as const, minutes: 1, elsewhere: "rs", deliver: true },
        { session: "22222222-2222-4222-8222-222222222222", folder: FOLDER, first: "Other", state: "waiting" as const, minutes: 2, elsewhere: "terminal" },
      ],
    });
    const got = list(await r.ask({ type: "remote_list", requestId: "rq-list" }));
    expect(got.sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ session: SESSION, elsewhere: { program: "rs" }, deliver: true }),
        expect.objectContaining({ session: "22222222-2222-4222-8222-222222222222", elsewhere: { program: "terminal" } }),
      ]),
    );
    expect(got.sessions.find((each) => each.session === "22222222-2222-4222-8222-222222222222")).not.toHaveProperty("deliver");
  });

  it("drops deliver for a connection that does not say the capability", async () => {
    const r = await rig({
      sessions: [{ session: SESSION, folder: FOLDER, first: "Fix", state: "ended" as const, minutes: 1, elsewhere: "rs", deliver: true }],
    });
    const frame = await r.ask({ type: "remote_list", requestId: "rq-list" });
    const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_elsewhere", "remote_deliver"]) };
    const Not = { minor: PROTOCOL_MINOR, caps: new Set(["remote_elsewhere"]) };
    expect(JSON.parse(encodeServerFrame(frame, Speaks))).toMatchObject({ sessions: [{ deliver: true }] });
    expect((JSON.parse(encodeServerFrame(frame, Not)) as { sessions: Record<string, unknown>[] }).sessions[0]).not.toHaveProperty("deliver");
  });
});

describe("what the owner did with words sent through it", () => {
  const owned = (deliverAs?: "taken" | "queued" | "held" | "refused") => ({
    sessions: [
      {
        session: SESSION,
        folder: FOLDER,
        first: "Fix",
        state: "waiting" as const,
        minutes: 1,
        elsewhere: "rs" as const,
        deliver: true as const,
        ...(deliverAs ? { deliverAs } : {}),
      },
    ],
  });

  it.each(["taken", "queued", "held"] as const)("answers %s as the delivery of a send", async (as) => {
    const r = await rig(owned(as));
    const answer = await r.ask({ type: "remote_send", requestId: `rq-${as}`, hostId: HOST, session: SESSION, text: "hello" });
    expect(answer).toMatchObject({ type: "remote_result", outcome: "ok", delivery: as });
  });

  it("answers a send the owner refused as a refusal, with no delivery", async () => {
    const r = await rig(owned("refused"));
    const answer = await r.ask({ type: "remote_send", requestId: "rq-refused", hostId: HOST, session: SESSION, text: "hello" });
    expect(answer).toMatchObject({ type: "remote_result", outcome: "failed", code: "not_allowed", detail: "declined" });
    expect(answer).not.toHaveProperty("delivery");
  });

  it("drops delivery for a connection that does not say the capability", async () => {
    const r = await rig(owned("queued"));
    const frame = await r.ask({ type: "remote_send", requestId: "rq-q", hostId: HOST, session: SESSION, text: "hello" });
    const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_deliver"]) };
    const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
    expect(JSON.parse(encodeServerFrame(frame, Speaks))).toMatchObject({ outcome: "ok", delivery: "queued" });
    expect(JSON.parse(encodeServerFrame(frame, Not))).not.toHaveProperty("delivery");
  });

  it("says no delivery for a refusal or a session this computer writes", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: FOLDER, first: "Fix", state: "waiting" as const, minutes: 1 }] });
    const answer = await r.ask({ type: "remote_send", requestId: "rq-own", hostId: HOST, session: SESSION, text: "hello" });
    expect(answer).toMatchObject({ outcome: "ok" });
    expect(answer).not.toHaveProperty("delivery");
  });
});

describe("the words a code_sessions line carries (device-host vectors, sessions_line)", () => {
  it("reads every vector's line as the entry it says", () => {
    const cases = (vectors.cases as readonly Vector[]).filter((each) => each.operation === "sessions_line");
    expect(cases.length).toBeGreaterThan(0);
    for (const each of cases) {
      const [found] = parseSessions(`- ${SESSION} waiting, last active 3 minutes ago${each.expected.reach}, in ~/a: “Fix”`);
      expect(found, each.id).toBeDefined();
      expect(found?.deliver === true, each.id).toBe(each.inputs.deliver);
      expect(found?.elsewhere !== undefined, each.id).toBe(each.inputs.elsewhere !== "no");
      expect(found?.readable, each.id).toBe(each.inputs.readable);
    }
  });
});

describe("a code_sessions line of a session a run of the computer's host writes (device-host change host-list-all)", () => {
  it("is a session, with the run's id, and a line without the word is one with none", () => {
    const [named, bare, plain] = parseSessions(
      [
        `- ${SESSION} working, last active 1 minutes ago, host run r0123abcd, in ~/a: “App Store Submission”`,
        `- ${SESSION} working, last active 1 minutes ago, host run, in ~/a: “Fix”`,
        `- ${SESSION} working, last active 1 minutes ago, in ~/a: “Fix”`,
      ].join("\n"),
    );
    expect(named).toMatchObject({ hostRun: "r0123abcd", title: "App Store Submission" });
    expect(bare).toMatchObject({ hostRun: "" });
    expect(plain).not.toHaveProperty("hostRun");
  });
});
