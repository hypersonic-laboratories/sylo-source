// When each line was said (client protocol, rule 844, capability `remote_line_times`; device-host rule 63, change `host-line-times`): the host's page names the time of
// each line it shows in a `Times:` row, and a read gives them as `times`, one number for each of `lines` and 0 for a line with none. The wire carries them only to a
// connection that says the capability, and a host that writes no row leaves a frame with none.
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { parseRead } from "./remote.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const HOUR = 3_600_000;
const T0 = 1_794_013_200_000;

const session = (times: readonly number[] | undefined, lines = ["you said: first", "says: one", "you said: later", "says: two"]) => ({
  session: SESSION,
  folder: FOLDER,
  first: "x",
  state: "waiting" as const,
  minutes: 1,
  lines,
  ...(times === undefined ? {} : { times }),
});

describe("the host's Times row", () => {
  it("is the time of each numbered line, 0 for one with none, in a read after a cursor", () => {
    const page = parseRead("The session s is waiting\n[1] you said: a\n[2] says: b\n[3] says: c\nTimes: 1=1000 3=3000\nNext: after=3\n", 0);
    expect(page?.lines).toEqual(["you said: a", "says: b", "says: c"]);
    expect(page?.times).toEqual([1000, 0, 3000]);
  });

  it("is read from the end too, for the lines the page keeps, and is not mistaken for a line of the event above it", () => {
    const page = parseRead("The session s is waiting\n[5] says: a\n[6] says: b\nTimes: 5=5000 6=6000\nNext: after=6\nEarlier: before=5\n", 4, true);
    expect(page?.lines).toEqual(["says: a", "says: b"]);
    expect(page?.times).toEqual([5000, 6000]);
  });

  it("gives every line of an event the time of its number", () => {
    const page = parseRead("The session s is waiting\n[1] says: a\nuses Write: x\n[2] says: b\nTimes: 1=1000 2=2000\nNext: after=2\n", 0);
    expect(page?.lines).toHaveLength(3);
    expect(page?.times).toEqual([1000, 1000, 2000]);
  });

  it("is absent when the host wrote no row, and holds only a line number and a time up to the year 2100", () => {
    expect(parseRead("The session s is waiting\n[1] says: a\nNext: after=1\n", 0)?.times).toBeUndefined();
    const page = parseRead("The session s is waiting\n[1] says: a\n[2] says: b\n[3] says: c\nTimes: 1=x 2=4102444800001 3=3000 3=9 junk\nNext: after=3\n", 0);
    expect(page?.times).toEqual([0, 0, 3000]);
  });

  it("cannot be forged by the program's own words: a row of its that says Times is only a line", () => {
    // the host writes the program's line breaks as U+2028, so words that look like a Times row stay inside their one numbered row
    const text = "The session s is waiting\n[1] says: a\u2028Times: 1=1000\n[2] says: Times: 2=2000\nNext: after=2\n";
    expect(parseRead(text, 0)?.times).toBeUndefined();
  });

  it("is not read from a run's events", () => {
    expect(parseRead("The run r is finished\n[1] says: a\nTimes: 1=1000\nNext: after=1\n", 0)?.times).toBeUndefined();
  });
});

describe("a device's read of a session", () => {
  it("carries the times of the lines it shows, from the end and after a cursor alike", async () => {
    const r = await rig({ sessions: [session([T0, T0 + 5_000, T0 + 2 * HOUR, 0])] });
    let asked = 0;
    const read = async (extra: object) =>
      (await r.ask({ type: "remote_read", requestId: `rq-${++asked}`, hostId: HOST, session: SESSION, ...extra } as never)) as unknown as {
        lines: string[];
        times?: number[];
      };
    expect((await read({ last: true })).times).toEqual([T0, T0 + 5_000, T0 + 2 * HOUR, 0]);
    expect((await read({ after: 2 })).times).toEqual([T0 + 2 * HOUR, 0]);
    expect((await read({ before: 3 })).times).toEqual([T0, T0 + 5_000]);
  });

  it("carries none from a host that writes no row, and the frame is the one it was", async () => {
    const r = await rig({ sessions: [session(undefined)] });
    const frame = await r.ask({ type: "remote_read", requestId: "rq-1", hostId: HOST, session: SESSION, last: true } as never);
    expect(frame).toMatchObject({ type: "remote_lines", lines: ["you said: first", "says: one", "you said: later", "says: two"] });
    expect(frame).not.toHaveProperty("times");
  });

  it("is lowered away from a connection that does not say the capability", async () => {
    const r = await rig({ sessions: [session([T0, T0, T0, T0])] });
    const frame = (await r.ask({ type: "remote_read", requestId: "rq-1", hostId: HOST, session: SESSION, last: true } as never)) as unknown as ServerFrame;
    expect(JSON.parse(encodeServerFrame(frame, { minor: PROTOCOL_MINOR, caps: new Set(["remote_line_times"]) }))).toHaveProperty("times");
    expect(JSON.parse(encodeServerFrame(frame, { minor: PROTOCOL_MINOR, caps: new Set() }))).not.toHaveProperty("times");
  });
});
