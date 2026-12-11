// A saved draft, listed, changed in place and sent as it stands, over Outlook and Gmail; and the manuals that say which command an email goes to.
import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import type { Approvals, Connectors, PlacedAction, Proposal } from "../context.ts";
import { type FakeAccount, fakeConnectors, recordingApprovals } from "../testing.ts";
import { FakeGmail, type FakeMessage } from "./fake-gmail.ts";
import { FakeGraph } from "./fake-graph.ts";
import { OUTLOOK_MAIL } from "./outlook-mail.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";

const OUTLOOK: FakeAccount = { id: "conn-outlook-00000000001", label: "me@example.com", level: "act", subject: "sub-me", provider: "outlook" };
const GMAIL: FakeAccount = { id: "conn-me-00000000000001", label: "me@example.com", level: "act", subject: "sub-me" };
const OWNER = { subject: "sub-me", address: "me@example.com" };
const ANA: FakeMessage = {
  id: "18c0000000000001",
  threadId: "18c0000000000000",
  from: "Ana <ana@example.com>",
  to: "me@example.com",
  subject: "Lunch on Friday",
  date: Date.UTC(2026, 9, 6, 10, 0),
  text: "Are you free on Friday?",
  messageId: "<lunch-1@example.com>",
};
const PENDING =
  "pending approval: Waiting for the person to approve this on their device. Nothing has gone yet: never say it was done or sent until they approve.";
const FIRST = 'sylo mail draft --to me@example.com --subject "Tuesday\'s meeting" --body "I can attend Tuesday and will send the figures on Monday."';
const LATEST = "I can't attend Tuesday, and the figures will be ready on Wednesday.";

/** A desk that carries every send out at once, with no card, as lab does for the person's own ask: the second step runs before the call answers. */
function placing(): Approvals & { readonly proposed: Proposal[]; ctx?: Parameters<typeof COMMAND_LINE.carryOut>[2]["ctx"] } {
  const desk: Approvals & { readonly proposed: Proposal[]; ctx?: Parameters<typeof COMMAND_LINE.carryOut>[2]["ctx"] } = {
    proposed: [],
    propose: async (proposal): Promise<PlacedAction> => {
      desk.proposed.push(proposal);
      const action = { kind: proposal.kind, members: proposal.members, connection: proposal.connection, run: "turn-1" };
      const outcome = await COMMAND_LINE.carryOut("mail send", action, { ctx: desk.ctx as never, signal: new AbortController().signal, idempotencyKey: "key" });
      if (outcome.error !== undefined) {
        throw new Error(outcome.text);
      }
      return { placed: true, under: "transcendence", result: outcome.text };
    },
  };
  return desk;
}

/** The account's connectors, with every connection at `level` failing as a device that did not answer would. */
function failingAt(connectors: Connectors, level: string): Connectors {
  return {
    ...connectors,
    connection: (wanted, signal) =>
      wanted.level === level
        ? Promise.reject(new CommandError({ code: "unavailable", message: "None of the person's devices answered in time." }))
        : connectors.connection(wanted, signal),
  };
}

function outlook(desk: Approvals = recordingApprovals(), wrap: (connectors: Connectors) => Connectors = (connectors) => connectors) {
  const graph = new FakeGraph();
  graph.addMail(OWNER, { ...ANA, id: "msg-ana-1", threadId: "conv-lunch" });
  const run = session({ connectors: wrap(fakeConnectors([OUTLOOK], graph.answer)), approvals: desk });
  // A placing desk carries the send out in this session's own context.
  (desk as { ctx?: unknown }).ctx = run.ctx;
  return { graph, run };
}

function gmail(desk: Approvals = recordingApprovals()) {
  const fake = new FakeGmail();
  fake.add("sub-me", ANA);
  const run = session({ connectors: fakeConnectors([GMAIL], fake.answer), approvals: desk });
  // A placing desk carries the send out in this session's own context.
  (desk as { ctx?: unknown }).ctx = run.ctx;
  return { gmail: fake, run };
}

describe("a saved draft over Outlook", () => {
  test("is listed by in:drafts, from the Drafts folder, with nothing said to be left out", async () => {
    const { run, graph } = outlook();
    await run.run(FIRST);
    const listed = await run.run("sylo mail search --query in:drafts");
    expect(listed).toContain("Tuesday's meeting");
    expect(listed).toContain("Id draft-1");
    expect(listed).not.toContain("Left out of the search");
    expect(graph.requests).toContain("GET /mailFolders/{id}/messages");
  });

  test("is changed in place by --id: one draft, holding the latest words, and nothing sent", async () => {
    const { run, graph } = outlook();
    await run.run(FIRST);
    expect(await run.run(`sylo mail draft --id draft-1 --to me@example.com --subject "Tuesday's meeting" --body "${LATEST}"`)).toBe(
      "Changed the saved draft draft-1 in me@example.com's drafts to this message, to me@example.com; no other draft was made. Nothing was sent. To show it in the chat, write it whole in a sylo-ui Quote (sylo ui show --component quote), never as messages.",
    );
    expect(graph.drafts.map((draft) => [draft.id, draft.message.text])).toEqual([["draft-1", LATEST]]);
    expect(graph.requests.filter((each) => each === "POST /messages")).toHaveLength(1);
    expect(graph.sent).toEqual([]);
  });

  test("is sent as it stands now by --id, its latest version, and then leaves the drafts", async () => {
    const desk = placing();
    const { run, graph } = outlook(desk);
    await run.run(FIRST);
    await run.run(`sylo mail draft --id draft-1 --to me@example.com --subject "Tuesday's meeting" --body "${LATEST}"`);
    await run.run("sylo help mail send");
    const result = await run.run("sylo mail send --id draft-1");
    expect(desk.proposed[0]?.members).toEqual({ to: ["me@example.com"], subject: "Tuesday's meeting", text: LATEST });
    expect(graph.sent.map((each) => each.message)).toEqual([{ subject: "Tuesday's meeting", text: LATEST, to: ["me@example.com"], cc: [] }]);
    expect(graph.drafts).toEqual([]);
    expect(result).toContain("The saved draft it was sent from is out of their drafts.");
  });

  test("a send that went out never answers with an error, even when the draft can't be reached to take it out", async () => {
    const desk = placing();
    const { run, graph } = outlook(desk, (connectors) => failingAt(connectors, "draft"));
    graph.drafts.push({
      subject: "sub-me",
      id: "draft-9",
      conversationId: "conv-draft-9",
      replyTo: undefined,
      message: { subject: "Tuesday's meeting", text: LATEST, to: ["me@example.com"], cc: [] },
    });
    await run.run("sylo help mail send");
    const result = await run.run("sylo mail send --id draft-9");
    expect(result).not.toContain("error");
    expect(result).toContain("The saved draft it was sent from is still in their drafts: say so, as it went out all the same; never send it again.");
    expect(graph.sent).toHaveLength(1);
    expect(graph.drafts.map((draft) => draft.id)).toEqual(["draft-9"]);
  });

  test("deletes only a draft: a message that is not one is left where it is", async () => {
    const graph = new FakeGraph();
    graph.addMail(OWNER, { ...ANA, id: "msg-ana-1", threadId: "conv-lunch" });
    const connectors = fakeConnectors([OUTLOOK], graph.answer);
    const account = await connectors.connection({ namespace: "mail", level: "draft" }, new AbortController().signal);
    expect(await OUTLOOK_MAIL.discard(account, "msg-ana-1", new AbortController().signal)).toBe(false);
    expect(graph.requests).not.toContain("DELETE /messages/{id}");
  });

  test("with a card, proposes the draft's latest words and says the draft stays until it goes", async () => {
    const approvals = recordingApprovals();
    const { run, graph } = outlook(approvals);
    await run.run(FIRST);
    await run.run(`sylo mail draft --id draft-1 --to me@example.com --subject "Tuesday's meeting" --body "${LATEST}"`);
    await run.run("sylo help mail send");
    expect(await run.run("sylo mail send --id draft-1 --edit")).toBe(`${PENDING}\nThe saved draft stays in their drafts until this goes.`);
    expect(approvals.proposed[0]).toMatchObject({ kind: "send", members: { to: ["me@example.com"], text: LATEST }, card: true });
    expect(graph.drafts).toHaveLength(1);
  });

  test("a saved answer is sent as an answer to the message it is in reply to", async () => {
    const approvals = recordingApprovals();
    const { run } = outlook(approvals);
    await run.run('sylo mail draft --to ana@example.com --subject "Re: Lunch on Friday" --body "1 works." --reply msg-ana-1');
    await run.run("sylo help mail send");
    await run.run("sylo mail send --id draft-1");
    expect(approvals.proposed[0]?.members).toMatchObject({ to: ["ana@example.com"], reply: "msg-ana-1", text: "1 works." });
  });

  test("refuses a message that is no draft, and other message flags beside --id, proposing nothing", async () => {
    const approvals = recordingApprovals();
    const { run } = outlook(approvals);
    await run.run(FIRST);
    await run.run("sylo help mail send");
    expect(await run.run("sylo mail send --id msg-ana-1")).toContain("error not_found: The account has no saved draft with that id.");
    expect(await run.run('sylo mail send --id draft-1 --body "Other words."')).toContain("error invalid_flag_value: --id sends the saved draft as it stands");
    expect(await run.run("sylo mail draft --id msg-ana-1 --to me@example.com --subject Hi --body Hello")).toContain("error not_found");
    expect(approvals.proposed).toEqual([]);
  });
});

describe("a saved draft over Gmail", () => {
  test("is changed in place by its message's id: the same draft, the latest words", async () => {
    const { run, gmail: fake } = gmail();
    await run.run(FIRST);
    const message = fake.drafts[0]?.id ?? "";
    await run.run(`sylo mail draft --id ${message} --to me@example.com --subject "Tuesday's meeting" --body "${LATEST}"`);
    expect(fake.drafts.map((draft) => [draft.id, draft.text.trim()])).toEqual([[message, LATEST]]);
    expect(fake.requests).toContain("PUT /drafts/r-1");
    expect(fake.sent).toEqual([]);
  });

  test("is sent as it stands now by --id, in the thread it answers, and then leaves the drafts", async () => {
    const desk = placing();
    const { run, gmail: fake } = gmail(desk);
    await run.run(`sylo mail draft --to ana@example.com --subject "Re: Lunch on Friday" --body "1 works." --reply ${ANA.id}`);
    const message = fake.drafts[0]?.id ?? "";
    await run.run(`sylo mail draft --id ${message} --to ana@example.com --subject "Re: Lunch on Friday" --body "2 works better."`);
    await run.run("sylo help mail send");
    await run.run(`sylo mail send --id ${message}`);
    expect(desk.proposed[0]?.members).toMatchObject({ to: ["ana@example.com"], reply: ANA.id, text: "2 works better." });
    expect(fake.sent.map((each) => [each.threadId, each.text.trim(), each.headers["in-reply-to"]])).toEqual([
      [ANA.threadId, "2 works better.", "<lunch-1@example.com>"],
    ]);
    expect(fake.drafts).toEqual([]);
  });
});

describe("a draft the account's grant at Gmail doesn't cover", () => {
  test("says the account was connected with less than it needs, and how the person gives it, never Gmail's words", async () => {
    const fake = new FakeGmail();
    // allowed drafts, but connected through a sign-in that asked Google for reading alone
    const narrow: FakeAccount = { ...GMAIL, level: "draft", granted: "read" };
    const run = session({ connectors: fakeConnectors([narrow], fake.answer) });
    const said = await run.run(FIRST);
    expect(said).toBe(
      [
        "error not_allowed: Gmail says the account's connection doesn't cover this (403).",
        "hint: Tell the person the account was connected with less than this needs: connecting it again in Settings, Connectors, from their phone or computer, with more allowed, gives it.",
      ].join("\n"),
    );
    expect(fake.drafts).toEqual([]);
  });

  test("a 403 whose reason code names no missing scope says only that Gmail refused it, never that the connection lacks a scope", async () => {
    const run = session({
      connectors: fakeConnectors([GMAIL], async () => ({
        status: 403,
        json: {
          error: { code: 403, message: "Request had insufficient authentication scopes.", errors: [{ reason: "forbidden" }], status: "PERMISSION_DENIED" },
        },
      })),
    });
    expect(await run.run(FIRST)).toBe("error not_allowed: Gmail doesn't allow this with the account's access (403).");
  });
});

describe("a saved draft over Gmail past its first page of drafts", () => {
  test("is found on a later page of the drafts listing", async () => {
    const { run, gmail: fake } = gmail();
    for (let at = 0; at < 101; at += 1) {
      await run.run(`sylo mail draft --to me@example.com --subject "Note ${at}" --body "Words ${at}."`);
    }
    const last = fake.drafts[100]?.id ?? "";
    await run.run(`sylo mail draft --id ${last} --to me@example.com --subject "Note 100" --body "${LATEST}"`);
    expect(fake.drafts[100]?.text.trim()).toBe(LATEST);
    expect(fake.requests.filter((each) => each === "GET /drafts")).toHaveLength(2);
  });
});

describe("which command an email goes to", () => {
  test("the send manual keeps --edit for an email they want to see first, and sends one they ask to have sent to themselves", async () => {
    const { run } = outlook();
    const manual = await run.run("sylo help mail send");
    expect(manual).not.toContain("For an email they ask you to draft or write, add --edit");
    expect(manual).toContain("Add --edit only when they ask to see or change it before it goes");
    expect(manual).toContain("themselves included, goes without it");
    expect(manual).toContain("never one you work out: ask them.");
  });

  test("a draft with no recipient or subject says how saved drafts are listed and changed", async () => {
    const { run } = outlook();
    expect(await run.run('sylo mail draft --body "Hello"')).toContain(
      "Saved drafts are listed with sylo mail search --query in:drafts; one is changed with --id and the whole message.",
    );
  });
});
