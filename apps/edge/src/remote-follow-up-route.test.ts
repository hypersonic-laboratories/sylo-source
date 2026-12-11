// A follow-up in lab goes to the session its own chat started. Three sessions work in one folder, each held as a lane of a different chat: words that the model aims at another
// chat's session (the newest, or the one a folder name fits) are refused and the refusal points to the chat's own session.

import type { RemoteSessions } from "@sylo/cli/context";
import { describe, expect, it } from "vitest";
import { remoteSessions } from "./remote-commands.ts";
import type { RemoteLanes } from "./remote-lanes.ts";
import { FOLDER, HOST, rig } from "./test-remote.ts";

const ONE = "0a1b2c3d-0000-4000-8000-0000000000a1";
const TWO = "0a1b2c3d-0000-4000-8000-0000000000a2";
const THREE = "0a1b2c3d-0000-4000-8000-0000000000a3";
const sessions = [ONE, TWO, THREE].map((session, at) => ({ session, folder: FOLDER, first: `Task ${at}`, state: "waiting" as const, minutes: 10 - at }));
const MINE: Record<string, string> = { "thread-4": ONE, "thread-5": TWO, "thread-6": THREE };

const signal = (): AbortSignal => new AbortController().signal;

function inChat(r: Awaited<ReturnType<typeof rig>>, chat: string): RemoteSessions {
  const lanes = {
    ownedBy: (_host: string, thread: string | undefined) => (thread === undefined || MINE[thread] === undefined ? [] : [{ session: MINE[thread] }]),
    adopt: async () => undefined,
    gaveWords: () => undefined,
    stopping: () => undefined,
  } as unknown as RemoteLanes;
  return remoteSessions(r.remote, {
    persons: () => true,
    origin: "turn",
    source: () => ({ app: "chat", thread: chat }) as never,
    theirMessages: async () => [{ seq: 1, text: "Tell the session to also add the file count" }],
    askedOfSessions: async () => true,
    sendAsked: async () => true,
    lanes,
  });
}

const give = (at: RemoteSessions, target: string, key: string) =>
  at.send({ hostId: HOST, target, folder: FOLDER, text: "Also add the file count." }, key, signal());

describe("a follow-up reaches the session its own chat started", () => {
  it("refuses another chat's session in the same folder and sends nothing to it", async () => {
    const r = await rig({ sessions });
    const at = inChat(r, "thread-5");
    await at.sessions(undefined, signal());
    const answer = await give(at, THREE, "k-wrong");
    expect(answer).toMatchObject({ outcome: "refused", code: "not_allowed", detail: "session" });
    expect(r.fake.said).toEqual([]);
  });

  it("sends to the chat's own session", async () => {
    const r = await rig({ sessions });
    const at = inChat(r, "thread-5");
    await at.sessions(undefined, signal());
    expect(await give(at, TWO, "k-own")).toMatchObject({ outcome: "done" });
    expect(r.fake.said.map((each) => each.to)).toEqual([TWO]);
  });
});
