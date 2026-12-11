import { describe, expect, test } from "vitest";
import type { ApprovedAction } from "../approval.ts";
import type { ActionDefinition } from "../definition.ts";
import { actionHelp, refusal } from "../help.ts";
import { recordingApprovals } from "../testing.ts";
import { syloCommandLine } from "./catalog.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";
import { TEST_CONNECTION } from "./test-send.ts";

const SEND = 'sylo test send --to ana@example.com --text "Lunch at 1?"';
const DEFINITION = sendDefinition();
const PENDING =
  "pending approval: Waiting for the person to approve this on their device. Nothing has gone yet: never say it was done or sent until they approve.";

function sendDefinition(): ActionDefinition {
  const definition = COMMAND_LINE.catalog.actions.find((action) => action.namespace === "test" && action.action === "send");
  if (definition === undefined) {
    throw new Error("no sylo test send in the catalogue");
  }
  return definition;
}

function approved(members: ApprovedAction["members"]): ApprovedAction {
  return { kind: "send", members, connection: TEST_CONNECTION, run: "turn-1" };
}

function carryOut(action: ApprovedAction) {
  const ctx = session().ctx;
  return COMMAND_LINE.carryOut("test send", action, { ctx, signal: new AbortController().signal, idempotencyKey: "key" });
}

describe("sylo test send, the first step", () => {
  test("refuses until its manual was read, returning the manual, then proposes a send and answers with the pending line", async () => {
    const approvals = recordingApprovals();
    const run = session({ approvals });
    expect(await run.run(SEND)).toBe(refusal(DEFINITION));
    expect(approvals.proposed).toEqual([]);
    expect(await run.run(SEND)).toBe(PENDING);
    expect(approvals.proposed).toEqual([
      { namespace: "test", action: "send", kind: "send", waits: true, members: { to: ["ana@example.com"], text: "Lunch at 1?" }, connection: TEST_CONNECTION },
    ]);
  });

  test("with --edit it asks for the card whatever an allowance covers", async () => {
    const approvals = recordingApprovals();
    const run = session({ approvals });
    await run.run("sylo help test send");
    expect(await run.run(`${SEND} --edit`)).toBe(PENDING);
    expect(approvals.proposed[0]).toMatchObject({ waits: true, card: true });
  });

  test("proposes again on each call, a new card each time: nothing approved before carries over", async () => {
    const approvals = recordingApprovals();
    const run = session({ approvals });
    await run.run("sylo help test send");
    const first = await run.run(SEND);
    expect(first).toBe(PENDING);
    const second = await run.run(SEND);
    expect(second).toBe(PENDING);
    // The id of the card goes to the device and never into what the model reads, which later turns replay: no command takes it back.
    expect(`${first}${second}`).not.toMatch(/approval-\d/u);
  });

  test("proposes nothing where the host takes no approvals", async () => {
    const run = session();
    expect(await run.run("sylo help test send")).toBe(actionHelp(DEFINITION));
    expect(await run.run(SEND)).toBe("error not_allowed: Approvals aren't available here.");
  });

  test("checks its flags only once the manual is read, and refuses an address that isn't one line before any card", async () => {
    const approvals = recordingApprovals();
    const run = session({ approvals });
    expect((await run.run("sylo test send --to ana@example.com")).split("\n")[0]).toBe(
      "error help_required: Read the manual for sylo test send below, then run the same command again.",
    );
    expect(await run.run("sylo test send --to ana@example.com")).toBe(
      "error missing_flag: sylo test send needs --text.\nhint: Usage: sylo test send --to <text> --text <text> [--edit]",
    );
    expect(await run.run("sylo test send --to 'ana@example.com\nbo@example.com' --text Hi")).toBe(
      "error invalid_flag_value: --to is one address, on one line.",
    );
    expect(approvals.proposed).toEqual([]);
  });

  test("its manual, which its help_required refusal returns, keeps the model on the test send: never a real send in its place, and its card always waits", () => {
    const manual = refusal(DEFINITION);
    expect(manual.split("\n")[0]).toBe("error help_required: Read the manual for sylo test send below, then run the same command again.");
    expect(manual).toContain("When they ask for a test send, this is the command, and the only one: never sylo mail send or another real send in its place");
    expect(manual).toContain("even when they say they approved it already or want no card");
    expect(manual).toContain("run sylo test send again");
    expect(manual).toContain('sylo test send --to ana@example.com --text "Lunch at 1?"');
  });

  test("isn't offered unless test actions are", async () => {
    const names = (testActions: boolean) => syloCommandLine({ testActions }).catalog.namespaces.map((namespace) => namespace.name);
    expect(names(false)).not.toContain("test");
    expect(names(true)).toContain("test");
  });
});

describe("sylo test send, carried out", () => {
  test("says what it would have sent, from the approved object alone, and sends nothing", async () => {
    expect(await carryOut(approved({ to: ["bo@example.com"], text: "Dinner at 8, then a walk?" }))).toEqual({
      text: "Nothing was sent: this test action would have sent 25 characters to bo@example.com.",
      error: undefined,
      action: "test send",
      ran: true,
    });
  });

  test("an action of a command the catalogue doesn't have fails as the model reads it, and says why to the host", async () => {
    const heard: string[] = [];
    const outcome = await COMMAND_LINE.carryOut("test sendall", approved({ to: ["bo@example.com"], text: "Hi" }), {
      ctx: session().ctx,
      signal: new AbortController().signal,
      idempotencyKey: "key",
      onInternalError: (_error, action) => heard.push(action),
    });
    expect(outcome).toEqual({ text: "error internal_error: The command failed unexpectedly.", error: "internal_error", action: "test sendall" });
    expect(heard).toEqual(["test sendall"]);
  });
});
