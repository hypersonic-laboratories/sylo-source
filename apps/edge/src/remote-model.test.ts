// The model a session last answered with (client protocol rule 844, device-host rule 63, capability `remote_model`): the host's `Model:` row of a session's page,
// passed on in `remote_lines` as `model`, and never of a run's read or as anything but a plain model word.
import { describe, expect, it } from "vitest";
import { parseRead } from "./remote.ts";
import { HOST, rig, SESSION } from "./test-remote.ts";

const FOLDER = "~/Developer/app";

describe("a session page's Model row", () => {
  it("is read as the model, and the rows after it are still the tasks", () => {
    const page = parseRead(`The session ${SESSION} is working\n[1] says: Hi\nNext: after=1\nModel: claude-opus-5-5\nTasks: 0\n`, 0);
    expect(page?.model).toBe("claude-opus-5-5");
    expect(page?.lines).toEqual(["says: Hi"]);
    expect(page?.tasks).toEqual([]);
  });

  it("is none when the host names none, names a word that is not a model, or the read is a run's", () => {
    expect(parseRead(`The session ${SESSION} is working\n[1] a\nNext: after=1\n`, 0)?.model).toBeUndefined();
    expect(parseRead(`The session ${SESSION} is working\n[1] a\nNext: after=1\nModel: two words\n`, 0)?.model).toBeUndefined();
    expect(parseRead(`The session ${SESSION} is working\n[1] a\nNext: after=1\nModel: ${"x".repeat(65)}\n`, 0)?.model).toBeUndefined();
    expect(parseRead("The run r0000000000000001 is running\n[1] a\nNext: after=1\nModel: claude-opus-5-5\n", 0)?.model).toBeUndefined();
  });

  it("is not a line of the page", () => {
    const page = parseRead(`The session ${SESSION} is working\n[1] says: Hi\nModel: claude-opus-5-5\n`, 0, true);
    expect(page?.lines).toEqual(["says: Hi"]);
  });
});

describe("remote_lines of a session read", () => {
  it("says the model the host named, and none when it named none", async () => {
    const r = await rig({
      sessions: [
        { session: SESSION, folder: FOLDER, first: "x", state: "working", minutes: 1, lines: ["a"], model: "claude-sonnet-5-5[1m]" },
        { session: "0a1b2c3d-0000-4000-8000-000000000002", folder: FOLDER, first: "y", state: "working", minutes: 1, lines: ["b"] },
      ],
    });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const said = await r.ask({ type: "remote_read", requestId: "rq-1", hostId: HOST, session: SESSION });
    expect(said).toMatchObject({ type: "remote_lines", lines: ["a"], model: "claude-sonnet-5-5[1m]" });
    const none = await r.ask({ type: "remote_read", requestId: "rq-2", hostId: HOST, session: "0a1b2c3d-0000-4000-8000-000000000002" });
    expect(none).toMatchObject({ type: "remote_lines", lines: ["b"] });
    expect(none).not.toHaveProperty("model");
  });
});
