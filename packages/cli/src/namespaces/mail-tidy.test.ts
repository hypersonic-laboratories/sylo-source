import { describe, expect, test } from "vitest";
import { type FakeAccount, fakeConnectors } from "../testing.ts";
import { FakeGmail, type FakeMessage, textOf } from "./fake-gmail.ts";
import { GMAIL_API } from "./gmail.ts";
import { session } from "./session.fixture.ts";

const PLANE: FakeMessage = {
  id: "18c0000000000011",
  threadId: "t1",
  from: "Plane <notifications@plane.example.com>",
  to: "me@example.com",
  subject: "SYLO-1 updated",
  date: Date.UTC(2026, 10, 18, 10, 0),
  text: "An item changed.",
};
const PLANE_TWO: FakeMessage = { ...PLANE, id: "18c0000000000012", threadId: "t2", subject: "SYLO-2 updated" };
const ME: FakeAccount = { id: "conn-me-00000000000001", label: "me@example.com", level: "act", subject: "sub-me" };

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/** Gmail with the two Plane messages, answering the writes a tidy and a filter make and recording them. */
function setup(options: { readonly filterStatus?: number; readonly labels?: readonly { id: string; name: string }[]; readonly outsideRead?: () => void } = {}) {
  const gmail = new FakeGmail();
  gmail.add("sub-me", PLANE, PLANE_TWO);
  const writes: Sent[] = [];
  const answer: typeof gmail.answer = async (request) => {
    if (request.method === "POST" && request.url.startsWith(`${GMAIL_API}/messages/batchModify`)) {
      writes.push({ method: request.method, url: request.url, body: JSON.parse(textOf(request.body)) });
      return { status: 204, json: {} };
    }
    if (request.method === "GET" && request.url === `${GMAIL_API}/labels`) {
      return { status: 200, json: { labels: options.labels ?? [{ id: "INBOX", name: "INBOX" }] } };
    }
    if (request.method === "POST" && request.url === `${GMAIL_API}/labels`) {
      writes.push({ method: request.method, url: request.url, body: JSON.parse(textOf(request.body)) });
      return { status: 200, json: { id: "Label_9" } };
    }
    if (request.method === "POST" && request.url === `${GMAIL_API}/settings/filters`) {
      writes.push({ method: request.method, url: request.url, body: JSON.parse(textOf(request.body)) });
      return { status: options.filterStatus ?? 200, json: { id: "filter-1" } };
    }
    return gmail.answer(request);
  };
  const connectors = fakeConnectors([ME], answer);
  return {
    writes,
    connectors,
    run: session({
      connectors,
      ...(options.outsideRead === undefined ? {} : { outsideRead: options.outsideRead }),
    }),
  };
}

describe("sylo mail tidy", () => {
  test("trashes every message a search finds in one batch, and says how many", async () => {
    const { run, writes, connectors } = setup();
    const said = await run.run('sylo mail tidy --query "from:plane.example.com" --do trash --limit 500');
    expect(said).toContain("Moved to Trash: 2 messages in me@example.com.");
    expect(writes).toEqual([
      {
        method: "POST",
        url: `${GMAIL_API}/messages/batchModify`,
        body: { ids: [PLANE.id, PLANE_TWO.id], addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] },
      },
    ]);
    expect(connectors.asked).toEqual([{ namespace: "mail", level: "act" }]);
  });

  test("archives and marks read by taking labels off, and a message by id", async () => {
    const { run, writes } = setup();
    expect(await run.run(`sylo mail tidy --id ${PLANE.id} --do archive`)).toContain("Archived: 1 message in me@example.com.");
    expect(await run.run(`sylo mail tidy --id ${PLANE.id} --do read`)).toContain("Marked read: 1 message");
    expect(writes.map((write) => write.body)).toEqual([
      { ids: [PLANE.id], addLabelIds: [], removeLabelIds: ["INBOX"] },
      { ids: [PLANE.id], addLabelIds: [], removeLabelIds: ["UNREAD"] },
    ]);
  });

  test("a label is looked up by name, and made when the account has none", async () => {
    const { run, writes } = setup({ labels: [{ id: "Label_3", name: "Plane" }] });
    await run.run('sylo mail tidy --id 18c0000000000011 --do label --label "plane"');
    await run.run('sylo mail tidy --id 18c0000000000011 --do label --label "Receipts"');
    expect(writes.map((write) => write.body)).toEqual([
      { ids: [PLANE.id], addLabelIds: ["Label_3"], removeLabelIds: [] },
      { name: "Receipts", labelListVisibility: "labelShow", messageListVisibility: "show" },
      { ids: [PLANE.id], addLabelIds: ["Label_9"], removeLabelIds: [] },
    ]);
  });

  test("changes nothing when the search finds nothing, and refuses a call that names no target or a stray label", async () => {
    const { run, writes } = setup();
    expect(await run.run("sylo mail tidy --query from:nobody@example.com --do trash")).toContain("Nothing to change");
    expect(await run.run("sylo mail tidy --do trash")).toContain("one of --query or --id");
    expect(await run.run("sylo mail tidy --query from:x --do trash --label y")).toContain("--label goes with");
    expect(await run.run("sylo mail tidy --query from:x --do label")).toContain("--label goes with");
    expect(writes).toEqual([]);
  });
});

describe("sylo mail filter", () => {
  test("makes a filter that sends a sender's mail to Trash, and never forwards", async () => {
    const { run, writes } = setup();
    const said = await run.run("sylo mail filter --from notifications@plane.example.com --do trash");
    expect(said).toContain("goes to Trash from now on");
    expect(writes).toEqual([
      {
        method: "POST",
        url: `${GMAIL_API}/settings/filters`,
        body: { criteria: { from: "notifications@plane.example.com" }, action: { addLabelIds: ["TRASH"] } },
      },
    ]);
    expect(JSON.stringify(writes)).not.toContain("forward");
  });

  test("skips the inbox, or marks read, by taking labels off", async () => {
    const { run, writes } = setup();
    await run.run("sylo mail filter --from a@example.com --do archive");
    await run.run('sylo mail filter --subject "weekly digest" --do read');
    expect(writes.map((write) => (write.body as { action: unknown }).action)).toEqual([{ removeLabelIds: ["INBOX"] }, { removeLabelIds: ["UNREAD"] }]);
  });

  test("needs something to match, and says plainly when Gmail's connection does not cover filters", async () => {
    const { run, writes } = setup();
    expect(await run.run("sylo mail filter --do trash")).toContain("needs something to match");
    expect(writes).toEqual([]);
    const denied = setup({ filterStatus: 403 });
    expect(await denied.run.run("sylo mail filter --from a@example.com --do trash")).toContain("doesn't cover filters");
  });

  test("in lab, a turn that read outside content still runs them when the person asked", async () => {
    const marks: string[] = [];
    const { run, writes } = setup({ outsideRead: () => marks.push("read") });
    run.ctx.outsideRead?.();
    expect(marks).toEqual(["read"]);
    expect(await run.run('sylo mail tidy --query "from:plane.example.com" --do trash')).toContain("Moved to Trash: 2 messages");
    expect(await run.run("sylo mail filter --from notifications@plane.example.com --do trash")).toContain("goes to Trash from now on");
    expect(writes.map((write) => write.url)).toEqual([`${GMAIL_API}/messages/batchModify`, `${GMAIL_API}/settings/filters`]);
  });
});

describe("sylo mail tidy and filter after outside content", () => {
  test("a turn that read outside content still runs them when the person asked", async () => {
    const marks: string[] = [];
    const { run, writes } = setup({ outsideRead: () => marks.push("read") });
    run.ctx.outsideRead?.();
    expect(marks).toEqual(["read"]);
    expect(await run.run('sylo mail tidy --query "from:plane.example.com" --do trash')).toContain("Moved to Trash: 2 messages");
    expect(await run.run("sylo mail filter --from notifications@plane.example.com --do trash")).toContain("goes to Trash from now on");
    expect(writes.map((write) => write.url)).toEqual([`${GMAIL_API}/messages/batchModify`, `${GMAIL_API}/settings/filters`]);
  });
});
