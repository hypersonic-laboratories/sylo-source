// The check at `sylo note add`: one small model call that sees the note and the person's last message; it fails open, and logs no word.
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { ownStateJudge, ownStateWhen } from "./note-own-state.ts";

function judge(answer: (user: string) => Promise<LabelAnswer> | LabelAnswer, model = true) {
  const logs: { event: LogEvent; fields: LogFields }[] = [];
  const asked: { system: string; user: string }[] = [];
  const call: LabelModel = async (request) => {
    asked.push({ system: request.system, user: request.user });
    return answer(request.user);
  };
  return {
    check: ownStateJudge(
      () => (model ? call : undefined),
      (event, fields) => logs.push({ event, fields }),
    ),
    logs,
    asked,
  };
}

const said = (own: boolean): LabelAnswer => ({ text: JSON.stringify({ notes: [{ n: 1, own }] }), costUsd: 0.0001 });

describe("the note-add check", () => {
  it("sends the note and the last message as data, and says yes only for an answer of true", async () => {
    const yes = judge(() => said(true));
    expect(await yes.check("Has a saved login in Chrome", "Sign in with my saved login")).toBe(true);
    expect(yes.asked[0]?.user).toContain("Has a saved login in Chrome");
    expect(yes.asked[0]?.user).toContain("Sign in with my saved login");
    expect(yes.asked[0]?.system).not.toContain("saved login in Chrome");
    expect(yes.logs).toEqual([{ event: "memory.own_state", fields: { outcome: "own", cost_micro_usd: 100 } }]);
    const no = judge(() => said(false));
    expect(await no.check("Never keeps saved logins in his browser", undefined)).toBe(false);
    expect(no.logs[0]?.fields).toMatchObject({ outcome: "life" });
  });

  it("keeps the note when there is no model, the call fails or times out, or the answer is odd", async () => {
    expect(await judge(() => said(true), false).check("x", undefined)).toBe(false);
    const failing = judge(() => Promise.reject(new Error("down")));
    expect(await failing.check("x", undefined)).toBe(false);
    expect(failing.logs[0]?.fields).toEqual({ outcome: "failed" });
    for (const text of [undefined, "no", JSON.stringify({ notes: [{ n: 2, own: true }] }), JSON.stringify({ notes: [{ n: 1, own: "true" }] })]) {
      const odd = judge(() => ({ ...(text === undefined ? {} : { text }), costUsd: 0 }));
      expect(await odd.check("x", undefined)).toBe(false);
      expect(odd.logs[0]?.fields).toMatchObject({ outcome: "unread" });
    }
  });

  it("keeps a note too long for the call to see whole, without asking", async () => {
    const long = judge(() => said(true));
    expect(await long.check("x".repeat(400), undefined)).toBe(false);
    expect(long.asked).toEqual([]);
    expect(long.logs[0]?.fields).toEqual({ outcome: "long" });
  });

  it("never logs a word of the note or the message", async () => {
    const secret = judge(() => said(true));
    await secret.check("Gate code 4521 saved login", "my message");
    expect(JSON.stringify(secret.logs)).not.toContain("4521");
    expect(JSON.stringify(secret.logs)).not.toContain("message");
  });
});

describe("ownStateWhen", () => {
  it("gives no check, so a note is never refused for being about Sylo's own state", async () => {
    const refusing = judge(() => said(true));
    expect(await refusing.check("Gate code 4521", undefined)).toBe(true);
    expect(ownStateWhen(true, refusing.check)).toEqual({});
  });
});
