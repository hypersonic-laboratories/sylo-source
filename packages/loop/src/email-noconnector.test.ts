// A person with no mail connected asks to draft an email (the owner check of #1304): the real catalogue and the real sylo tool, a scripted model, and
// nothing real to send with. The reply holds the draft whole in a Quote and the Connect card, and no browser task starts for it; with a mailbox connected the same ask
// opens the email card, as #1304 defines it.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { Outcome } from "@sylo/cli/command-line";
import { type BackgroundRuns, NO_RUNS } from "@sylo/cli/context";
import { FakeGmail } from "@sylo/cli/fake-gmail";
import { ManualsRead } from "@sylo/cli/run";
import { type FakeAccount, fakeConnectors, fakeContext, recordingApprovals } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { findUiBlocks, normalizeUiText, validateUiBlock } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";

const ME: FakeAccount = { id: "conn-me-00000000000001", label: "me@example.com", level: "act", subject: "sub-me" };
const ASK = 'sylo mail send --to ana@example.com --subject "Thursday" --body "Can we move our meeting to Thursday?" --edit';
const _BROWSER = 'sylo task start --browser --emoji ✉️ --title "Drafting the email" --brief "Put the draft in their webmail."';

/** The email as a model writes it into the Quote's body: a \\n for each line break. */
const EMAIL = "Hi Ana,\\n\\nCan we move our meeting to Thursday?\\n\\nThanks";

/** What a model does with a refusal's hint: the statements it names, written as the block they make, the email in its Quote. */
function blockFrom(hint: string): string {
  const parts = [/root = Stack\(\[q, c\]\)/u, /q = Quote\("email", "<the email>", \[\["To", "<to>"\]\]\)/u, /c = Connect\("email"\)/u].map(
    (statement) => hint.match(statement)?.[0] ?? "",
  );
  const filled = parts.map((part) => part.replace("<the email>", EMAIL).replace("<to>", "ana@example.com"));
  return parts.includes("") ? "" : `\`\`\`sylo-ui\n${filled.join("\n")}\n\`\`\``;
}

function world(accounts: readonly FakeAccount[]) {
  const started: string[] = [];
  const runs: BackgroundRuns = {
    ...NO_RUNS,
    start: async (run) => {
      started.push(run.title);
      return { id: "0b1c2d3e", title: run.title, status: "running", startedAt: 0, steps: 0 };
    },
  };
  const approvals = recordingApprovals();
  const base = fakeContext({ now: Date.UTC(2026, 9, 26, 12, 0), zone: "UTC", runs }).ctx;
  const ctx = { ...base, connectors: fakeConnectors(accounts, new FakeGmail().answer), approvals };
  const line = syloCommandLine({ testActions: false });
  const manuals = new ManualsRead();
  const ran: string[] = [];
  const tool = async (command: string): Promise<Outcome> => {
    ran.push(command);
    return executeTool(line, { command }, { manuals, ctx, signal: AbortSignal.timeout(30_000) });
  };
  return { started, approvals, ran, tool };
}

/** A scripted model: reads the manual, asks for the card, and then does what `then` makes of the refusal; returns what it saw and its last reply. */
async function turn(accounts: readonly FakeAccount[], then: (hint: string, tool: (command: string) => Promise<Outcome>) => Promise<string>) {
  const w = world(accounts);
  await w.tool("sylo help mail send");
  const asked = await w.tool(ASK);
  const hint = asked.text.match(/\nhint: (.*)$/u)?.[1] ?? "";
  const reply = await then(hint, w.tool);
  return { ...w, asked, reply };
}

const DRAFT = "Here's a draft for Ana. It isn't sent: your email isn't connected.";

describe("an email drafted with no mail connected", () => {
  it("is written out in the reply with the Connect card under it, and no browser task starts", async () => {
    const seen = await turn([], async (hint) => `${DRAFT}\n\n${blockFrom(hint)}`);
    expect(seen.asked.error).toBe("not_connected");
    expect(seen.approvals.proposed).toEqual([]);
    expect(seen.started).toEqual([]);
    expect(seen.ran.some((command) => command.startsWith("sylo task start"))).toBe(false);
    // the card is a block the client draws, in the one reading the loop commits and the client reads again
    const [span] = findUiBlocks(normalizeUiText(seen.reply));
    expect(span).toBeDefined();
    const read = validateUiBlock(span?.body ?? "");
    expect(read).toMatchObject({
      kind: "ui",
      root: {
        children: [
          { type: "Quote", kind: "email", fields: [{ label: "To", value: "ana@example.com" }] },
          { type: "Connect", provider: "email" },
        ],
      },
    });
    expect(seen.reply).toContain("Can we move our meeting to Thursday?");
  });

  it("with a mailbox connected opens the email card, with no refusal and no Connect card", async () => {
    const seen = await turn([ME], async () => "");
    expect(seen.asked.error).toBeUndefined();
    expect(seen.approvals.proposed).toHaveLength(1);
    expect(seen.approvals.proposed[0]).toMatchObject({ kind: "send", card: true });
    expect(seen.asked.text).not.toContain("Connect(");
    expect(seen.started).toEqual([]);
  });
});
