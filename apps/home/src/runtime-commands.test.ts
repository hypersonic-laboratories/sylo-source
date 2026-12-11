// Every command family on your Sylo at home, in the workerd a home ships, through the phone's chat: each row is what the model reads back. A new family fails
// here until it has a row, and each row states what a home does, so what's missing at home is written down and a fix has to change it.
import { rmSync } from "node:fs";
import { checkGatewayBody } from "@sylo/edge/src/home/gateway-body.ts";
import { pictureBytes } from "@sylo/edge/src/test-image-engine.ts";
import { stillWebp, webpSize } from "@sylo/loop/feed-image-check";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CommandHome, expectEveryFamily, expectRow, NOT_RUN, ROWS, type Row, startCommandHome, textStream, WORKS } from "./test-commands.ts";
import { testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const DECODER = new TextDecoder();
const SKILL_ROW = "skill search --query travel";
/** What a task's model reads in the prompt's first lines. */
const WORKER = "You're doing one job";

// The one loop's guides stand in for the Hub skills a travel search once found, its journal reads the days' chats when the journal has nothing for them, and it keeps a ledger.
const HOME_ROWS: readonly Row[] = [
  ...ROWS.filter((row) => row.command !== SKILL_ROW && !row.command.startsWith("journal day")),
  { family: "skill", command: SKILL_ROW, answers: WORKS, says: /No skill matches those words\. Some there are:\n(?:The Hub holds [^\n]*\n)?[a-z-]+: / },
  { family: "journal", command: "journal day --day 2026-11-03", answers: WORKS, says: /^Nothing in the journal for 2026-11-03; from the chats:/ },
  { family: "ledger", command: 'ledger ask --say "Find a dentist"', answers: WORKS, says: /^Filed a1\./ },
  { family: "ledger", command: "ledger show", answers: WORKS, says: /Find a dentist/ },
];

describe("every command family on your Sylo at home", () => {
  const root = testRoot();
  let at: CommandHome;

  beforeAll(async () => {
    at = await startCommandHome(root, "local");
  }, 120_000);

  afterAll(async () => {
    await at.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("has a row for each family the model is offered at home", async () => {
    expectEveryFamily(await at.run("help"), HOME_ROWS, NOT_RUN);
  }, 30_000);

  it("keeps a picture a person attaches, made again, and gives it back", async () => {
    const { phone } = at;
    const bytes = pictureBytes("rotatedJpeg");
    const opId = "attach-op";
    const attach = "01J00000000000000000000000";
    phone.say({
      type: "attach_put",
      opId,
      attach,
      total: bytes.length,
      part: 1,
      parts: 1,
      name: "photo.jpg",
      mime: "image/jpeg",
      data: encodeBase64url(bytes),
    });
    await until(() => phone.inner.some((frame) => frame.type === "attach_result" && frame.opId === opId), 20_000, "the picture kept");
    const result = phone.inner.find((frame) => frame.type === "attach_result" && frame.opId === opId);
    expect(result).toMatchObject({ outcome: "done", kind: "image", mime: "image/webp", w: 48, h: 64 });
    phone.say({ type: "attach_get", ids: [attach], view: "full" });
    await until(() => phone.inner.some((frame) => frame.type === "attach_body" && frame.id === attach), 20_000, "the picture back");
    const body = phone.inner.find((frame) => frame.type === "attach_body" && frame.id === attach);
    const kept = decodeBase64url(String(body?.data));
    expect(kept && stillWebp(kept)).toBeDefined();
    expect(kept && webpSize(kept)).toEqual({ width: 48, height: 64 });
  }, 30_000);

  it.each(HOME_ROWS)("sylo $command", async (row) => expectRow(await at.run(row.command), row), 30_000);

  // A row names a command that reads (task peek, todo list, remind list) or writes; naming the thing is no ask to write it. Read as one, the reply gate sends the turn back for an
  // item no one asked for, and that extra step carries a quick turn past the give-way bound into a background task, whose model calls then answer for the next row.
  it("sends no row back for a write, and moves no row's turn to a task", () => {
    const logged = at.home.logs();
    expect(logged.filter((line) => String(line.event) === "turn.outcome" && line.sent_back === true)).toEqual([]);
    expect(logged.filter((line) => String(line.event) === "turn.moved_on")).toEqual([]);
  });

  it("starts a worker, which ends and tells the conversation", async () => {
    const chat = at.home.relay.answer;
    at.home.relay.answer = (request, body) =>
      DECODER.decode(body).includes(WORKER) ? { status: 200, body: textStream("It has been checked.") } : chat(request, body);
    const started = await at.run('task start --title "Check a thing" --brief "Check the thing"');
    expect(started).toMatch(/^Started\./);
    await until(() => at.phone.inner.some((frame) => frame.type === "run_end"), 20_000, "the worker's end");
    // The worker's words reach the person in the conversation, and the next turn reads them as sent by a background task.
    await until(
      () => at.phone.inner.some((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "It has been checked."),
      20_000,
      "the worker's report in the conversation",
    );
    await at.run("time now");
    expect(
      at.home.relay.gateway.some(
        ({ request, body }) =>
          request.role === "turn" &&
          DECODER.decode(body).includes("Already sent to them by one of your background tasks") &&
          DECODER.decode(body).includes("It has been checked."),
      ),
    ).toBe(true);
  }, 30_000);

  it("sends the gateway only what its rows take, a turn's thinking and ceiling among them", () => {
    const calls = at.home.relay.gateway;
    for (const { request, body } of calls) {
      expect(checkGatewayBody(String(request.role), request.params ?? {}, DECODER.decode(body)), String(request.role)).toMatchObject({ ok: true });
    }
    // A turn reads the person's words first (intake: no thinking, a small ceiling), and a small after-turn call can land last, so one of the
    // turn calls is the turn's own, whatever the order.
    const turnBodies = calls.filter(({ request }) => request.role === "turn").map(({ body }) => JSON.parse(DECODER.decode(body)));
    expect(turnBodies).toContainEqual(expect.objectContaining({ max_tokens: 65_536, reasoning: expect.objectContaining({ effort: "high" }) }));
  });
});
