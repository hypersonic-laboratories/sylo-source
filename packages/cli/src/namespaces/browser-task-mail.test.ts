// A browser task in lab runs on the conversation's own line, so it finds a link in the person's mail with the mail commands instead of asking them to paste it.
import { describe, expect, test } from "vitest";
import { ManualsRead } from "../run.ts";
import { type FakeAccount, fakeConnectors, fakeContext } from "../testing.ts";
import { executeTool } from "../tool.ts";
import { syloCommandLine } from "./catalog.ts";
import { FakeGmail, type FakeMessage } from "./fake-gmail.ts";

const ME: FakeAccount = { id: "conn-me-00000000000001", label: "me@example.com", level: "act", subject: "sub-me" };
const INVITE: FakeMessage = {
  id: "18c0000000000041",
  threadId: "18c0000000000041",
  from: "Clinic <hello@clinic.example.com>",
  to: "me@example.com",
  subject: "Get ready for your appointment",
  date: Date.UTC(2026, 11, 1, 10, 0),
  text: "Create your account: https://clinic.example.com/create-account?invite=abc",
};

function task(inBrowser: boolean) {
  const gmail = new FakeGmail();
  gmail.add("sub-me", INVITE);
  const line = syloCommandLine({ testActions: false, ...(inBrowser ? { inBrowser } : {}) });
  const ctx = { ...fakeContext().ctx, connectors: fakeConnectors([ME], gmail.answer) };
  const manuals = new ManualsRead();
  const signal = new AbortController().signal;
  return (command: string) => executeTool(line, { command }, { manuals, ctx, signal });
}

describe("a lab browser task's mail", () => {
  test("searches and reads the invite email, so it opens the link itself", async () => {
    const run = task(true);
    const found = await run("sylo mail search --query appointment");
    expect(found.error).toBeUndefined();
    expect(found.text).toContain("Get ready for your appointment");
    const read = await run(`sylo mail read --id ${INVITE.id}`);
    expect(read.error).toBeUndefined();
    expect(read.text).toContain("https://clinic.example.com/create-account?invite=abc");
  });
});
