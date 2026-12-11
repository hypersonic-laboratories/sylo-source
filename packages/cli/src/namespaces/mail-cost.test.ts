// What each Gmail and calendar action costs in requests to the provider. At Composio every request is booked in the person's Sparks and day
// (`apps/edge/src/connectors/composio/client.ts`), so these numbers are the product's price list: a change to one is a change to that file.
import { describe, expect, test } from "vitest";
import { type FakeAccount, fakeConnectors } from "../testing.ts";
import { FakeGmail, type FakeGmailRequest, type FakeMessage } from "./fake-gmail.ts";
import { FakeGoogleCalendar } from "./fake-google-calendar.ts";
import { session } from "./session.fixture.ts";

const ME: FakeAccount = { id: "conn-me-00000000000001", label: "me@example.com", level: "act", subject: "sub-me" };
const CAL: FakeAccount = { id: "conn-gcal-0000000000001", label: "me@example.com", level: "act", subject: "sub-me", provider: "google-calendar" };

function mailbox(count: number) {
  const gmail = new FakeGmail();
  const messages: FakeMessage[] = Array.from({ length: count }, (_, at) => ({
    id: `18c00000000001${at.toString(16).padStart(2, "0")}`,
    threadId: `t${at}`,
    from: "Ana <ana@example.com>",
    to: "me@example.com",
    subject: `Invoice ${at}`,
    date: Date.UTC(2026, 9, 6, 10, 0) - at,
    text: "Your invoice is attached.",
  }));
  gmail.add("sub-me", ...messages);
  return { gmail, run: session({ connectors: fakeConnectors([ME], gmail.answer) }) };
}

describe("what a Gmail action costs, in requests", () => {
  test.for([
    // The list, then the rows of it in one batch request: a longer search costs no more.
    ["sylo mail search --query invoice", 2],
    ["sylo mail search --query invoice --limit 1", 2],
    ["sylo mail search --query invoice --limit 10", 2],
    // Gmail lists ten at most, whatever is asked.
    ["sylo mail search --query invoice --limit 15", 2],
    ["sylo mail count --query in:inbox", 1],
    ["sylo mail count --query is:starred", 1],
    // The conversations' list, then their senders in batches of fifteen: thirty conversations are two batches.
    ["sylo mail count --query invoice --senders", 3],
    ["sylo mail read --id 18c0000000000100", 1],
  ] as const)("%s is %i requests", async ([command, requests]) => {
    const { gmail, run } = mailbox(30);
    await run.run(command);
    expect(gmail.requests).toHaveLength(requests);
  });

  test("a search lists the rows it read and says how to see more", async () => {
    const { gmail, run } = mailbox(30);
    const found = await run.run("sylo mail search --query invoice");
    expect(found.split("\n\n")[0]).toBe("Showing 3 of about 30 that match. Narrow the search, or raise --limit (at most 10).");
    expect(found.match(/^\d\. /gm)).toHaveLength(3);
    // The list, then the three rows in one batch and nothing else, only the three headers a row shows.
    expect(gmail.requests).toEqual(["GET /messages", "POST /batch"]);
  });
});

describe("what a search says when there is more", () => {
  test.for([
    ["", "Showing 3 of about 30 that match. Narrow the search, or raise --limit (at most 10)."],
    [" --limit 7", "Showing 7 of about 30 that match. Narrow the search, or raise --limit (at most 10)."],
    // The longest list, asked for or cut to: it doesn't offer what it can't give, and says how the mail before the oldest row is listed.
    [" --limit 10", "Showing 10 of about 30 that match. Narrow the search: 10 is the most listed. For older mail, search again with before:2026/10/07 added."],
    [" --limit 15", "Showing 10 of about 30 that match. Narrow the search: 10 is the most listed. For older mail, search again with before:2026/10/07 added."],
  ] as const)("search --query invoice%s", async ([flags, head]) => {
    const { run } = mailbox(30);
    expect((await run.run(`sylo mail search --query invoice${flags}`)).split("\n\n")[0]).toBe(head);
  });

  test("a search of one day offers no older mail", async () => {
    const { run } = mailbox(30);
    expect((await run.run("sylo mail search --day 2026-10-06 --limit 10")).split("\n\n")[0]).not.toContain("before:");
  });
});

describe("what a calendar listing costs, in requests", () => {
  test("a day's listing on one Google calendar is two requests: the calendars, then their events", async () => {
    const google = new FakeGoogleCalendar();
    google.add({ subject: "sub-me", address: "me@example.com" });
    const answer = (request: FakeGmailRequest) => google.answer(request);
    const run = session({ connectors: fakeConnectors([CAL], answer), zone: "Europe/Lisbon" });
    await run.run("sylo calendar list --from 2026-10-07");
    expect(google.requests).toHaveLength(2);
  });
});
