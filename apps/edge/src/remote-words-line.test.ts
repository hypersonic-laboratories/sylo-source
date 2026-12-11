// The person's words, and the files that go with them, have a line of their own on a computer that runs lines beside each other (device-host rule 3), so a slow
// `code_folders` ahead of them never holds them; an older connection keeps one line.
import { describe, expect, it } from "vitest";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const one = { session: SESSION, folder: FOLDER, first: "Tidy", state: "waiting" as const, minutes: 3 };
const held = (): { readonly hold: (call: { op: string }) => Promise<void> | undefined; release: () => void; readonly stuck: () => number } => {
  let release = (): void => {};
  let stuck = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    hold: (call) => {
      if (call.op !== "code_folders") {
        return undefined;
      }
      stuck++;
      return gate;
    },
    release: () => release(),
    stuck: () => stuck,
  };
};
const words = (r: Awaited<ReturnType<typeof rig>>) =>
  r.ask({ type: "remote_send", requestId: "rq-line-1", hostId: HOST, session: SESSION, text: "Go on." } as never);
const settled = (promise: Promise<unknown>, ms: number): Promise<boolean> =>
  Promise.race([promise.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);

describe("the words' own line", () => {
  it("does not delay a code_session_type behind a code_folders call that hangs", async () => {
    const gate = held();
    const r = await rig({ sessions: [one], lines: true, hold: gate.hold });
    const folders = r.ask({ type: "remote_folders", requestId: "rq-folders-1", hostId: HOST });
    await settled(folders, 20);
    expect(gate.stuck()).toBe(1);
    expect(await settled(words(r), 500)).toBe(true);
    expect(r.fake.calls.some((call) => call.op === "code_session_type")).toBe(true);
    gate.release();
    await folders;
  });

  it("keeps the old single line on a connection that does not run lines: the words wait for the folders ahead of them", async () => {
    const gate = held();
    const r = await rig({ sessions: [one], hold: gate.hold });
    const folders = r.ask({ type: "remote_folders", requestId: "rq-folders-1", hostId: HOST });
    await settled(folders, 20);
    const sending = words(r);
    expect(await settled(sending, 150)).toBe(false);
    gate.release();
    await folders;
    expect(await settled(sending, 500)).toBe(true);
  });

  it("keeps the words in the order they were typed within their line", async () => {
    const r = await rig({ sessions: [one], lines: true });
    const first = r.ask({ type: "remote_send", requestId: "rq-order-1", hostId: HOST, session: SESSION, text: "one" } as never);
    const second = r.ask({ type: "remote_send", requestId: "rq-order-2", hostId: HOST, session: SESSION, text: "two" } as never);
    await Promise.all([first, second]);
    const said = r.fake.calls.filter((call) => call.op === "code_session_type").map((call) => call.args.text);
    expect(said).toEqual(["one", "two"]);
  });
});
