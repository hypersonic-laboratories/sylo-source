// What reaches other people goes out with no card (commands spec, rules 37 and 72), in workerd with the real crypto core: a send, a share, an
// invitation, a delete and an app post go out at once whatever the person's level and whatever the work read, and are told after; only a payment,
// a call, an action the person asked to see first, and a build for an app store still wait for a card.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ApprovedAction } from "@sylo/cli/approval";
import type { Proposal } from "@sylo/cli/context";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { ApprovalDesk, type DeskHost, STORAGE_START_KEY, type Work } from "./approvals.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const stopSignal = () => new AbortController().signal;

type Rig = {
  readonly desk: ApprovalDesk;
  readonly sent: ServerFrame[];
  readonly carried: { readonly command: string; readonly action: ApprovedAction }[];
  readonly told: { readonly origin: string; readonly id: string; readonly action: ApprovedAction; readonly outcome: "done" | "interrupted" }[];
  readonly clock: { now: number };
  /** The object's storage, to read the counts as they are kept. */
  readonly keys: () => string[];
};

const SEND: Proposal = {
  namespace: "mail",
  action: "send",
  kind: "send",
  members: { to: ["ana@example.com"], subject: "Friday", text: "Lunch at 1?" },
  connection: "conn-mail",
};
const SHARE: Proposal = {
  namespace: "docs",
  action: "share",
  kind: "share",
  members: { what: "doc", items: ["doc00000001"], with: ["ana@example.com"], access: "view" },
  connection: "conn-docs",
};
const INVITE: Proposal = {
  namespace: "calendar",
  action: "add",
  kind: "event",
  members: { title: "Coffee", start: 1_000_000, end: 2_000_000, attendees: ["eve@example.com"] },
  connection: "conn-cal",
  toOthers: true,
};
const POST: Proposal = {
  namespace: "app",
  action: "act",
  kind: "app",
  members: { app: "github", tool: "github.comment", version: "20261023_00", fields: [{ name: "body", label: "Comment", value: "Done." }] },
  connection: "conn-github",
  toOthers: true,
};
const DELETE_HELD: Proposal = {
  namespace: "app",
  action: "act",
  kind: "delete",
  members: { what: "task", items: ["task00000001"] },
  connection: "conn-todoist",
  toOthers: true,
};
const PURCHASE: Proposal = {
  namespace: "browser",
  action: "pay",
  kind: "purchase",
  members: { merchant: "shop.example", amount: 500, currency: "USD", payment: "vault-card" },
  connection: "checkout-1",
};
const SAVED_CARD_PURCHASE: Proposal = { ...PURCHASE, members: { ...PURCHASE.members, payment: "site-card" } };

const ofPerson = (id = "turn-1"): Work => ({
  source: () => LEGACY_SOURCE,
  origin: "turn",
  id,
  thread: () => undefined,
  outside: () => false,
  person: () => true,
});
const _ofOutside = (): Work => ({
  source: () => LEGACY_SOURCE,
  origin: "turn",
  id: "turn-2",
  thread: () => undefined,
  outside: () => true,
  person: () => false,
});
// A person's turn that has since read mail: `outside` (which holds a call) is yes, and it is no longer their own words alone (the host says so).
const readMail = (): Work => ({ source: () => LEGACY_SOURCE, origin: "turn", id: "turn-3", thread: () => undefined, outside: () => true, person: () => false });

async function withDesk(
  run: (rig: Rig) => Promise<void>,
  carry: () => Promise<{ text: string; error: string | undefined }> = async () => ({ text: "Sent.", error: undefined }),
) {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const frame = person.session(keys.activationKey);
    const opened = await keys.openSession(
      decodeBase64url(frame.intent) ?? new Uint8Array(),
      decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
      async () => person.heads,
    );
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
    const sent: ServerFrame[] = [];
    const carried: Rig["carried"] = [];
    const told: Rig["told"] = [];
    const clock = { now: Date.now() };
    const desk = new ApprovalDesk({
      storage: state.storage,
      log: () => undefined,
      keys,
      heads: async () => person.heads,
      now: () => clock.now,
      broadcast: (each) => void sent.push(each),
      minorOf: () => 1000,
      sendTo: () => undefined,
      changed: () => undefined,
      carryOut: async (command, _work, action) => {
        carried.push({ command, action });
        return { ...(await carry()), action: command };
      },
      toRun: async () => false,
      toTurns: () => undefined,
      serialize: (task) => task(),
      wakeAt: () => undefined,
      failed: () => undefined,
      // These tests are about what a send that goes does; the person asked for it to be sent (`approvals-draft.test.ts` is about when they did not).
      // Their words name who it goes to: a recipient they never named nor wrote to opens the card (`approvals-limited.test.ts`).
      asked: async () => ({ said: ["send it to ana@example.com and invite eve@example.com"], answered: [] }),
      sendJudge: async () => true,
      journal: {
        cardSettled: () => undefined,
        carriedOut: (work, action, outcome) => void told.push({ origin: work.origin, id: work.id, action, outcome: outcome ?? "done" }),
      },
    } satisfies DeskHost);
    await run({
      desk,
      sent,
      carried,
      told,
      clock,
      keys: () =>
        state.storage.sql
          .exec("SELECT approval FROM approval_uses ORDER BY approval")
          .toArray()
          .map((row) => String(row.approval)),
    });
  });
}

const cardsIn = (sent: readonly ServerFrame[]) => sent.filter((frame) => frame.type === "card" && frame.kind === "approval");

describe("work that reaches other people", () => {
  it.for([
    ["a mail send", SEND],
    ["a share", SHARE],
    ["an invitation to guests", INVITE],
    ["a post an app puts where others read it", POST],
    ["a delete an app marks as reaching others", DELETE_HELD],
  ] as const)("%s goes out now with no card, and is told after", async ([, proposal]) => {
    await withDesk(async ({ desk, sent, carried, told }) => {
      const result = await desk.approvalsFor(ofPerson()).propose(proposal, stopSignal());
      expect(result).toEqual({ placed: true, under: "transcendence", result: "Sent." });
      expect(cardsIn(sent)).toEqual([]);
      expect(desk.openCount()).toBe(0);
      expect(carried).toHaveLength(1);
      expect(carried[0]).toMatchObject({
        command: `${proposal.namespace} ${proposal.action}`,
        action: { kind: proposal.kind, connection: proposal.connection, run: "turn-1" },
      });
      // The journal is told once it is done, with the action that went out, so the person finds it in their day.
      expect(told).toEqual([{ origin: "turn", id: "turn-1", action: expect.objectContaining({ kind: proposal.kind, run: "turn-1" }), outcome: "done" }]);
    });
  });

  it("goes out in a turn that has read mail since too, to someone the person has written to before", async () => {
    await withDesk(async ({ desk, carried, told }) => {
      expect(await desk.approvalsFor(ofPerson()).propose(SEND, stopSignal())).toMatchObject({ placed: true });
      expect(await desk.approvalsFor(readMail()).propose(SEND, stopSignal())).toMatchObject({ placed: true });
      expect(carried).toHaveLength(2);
      expect(told).toHaveLength(2);
    });
  });

  it("is told after as interrupted when the second step was cut off before it could say whether it went through", async () => {
    await withDesk(
      async ({ desk, told }) => {
        await expect(desk.approvalsFor(ofPerson()).propose(SEND, stopSignal())).rejects.toMatchObject({ error: { code: "interrupted" } });
        expect(told).toEqual([expect.objectContaining({ id: "turn-1", outcome: "interrupted" })]);
      },
      async () => ({ text: "error interrupted: Stopped before it finished.", error: "interrupted" }),
    );
  });

  it("is told after for an app post, which the journal records like any other send", async () => {
    await withDesk(async ({ desk, told }) => {
      await desk.approvalsFor(ofPerson()).propose(POST, stopSignal());
      expect(told).toEqual([expect.objectContaining({ action: expect.objectContaining({ kind: "app" }), outcome: "done" })]);
    });
  });

  it("tells nothing when the action did not go through, and says so as the command's own error", async () => {
    await withDesk(
      async ({ desk, told }) => {
        await expect(desk.approvalsFor(ofPerson()).propose(SEND, stopSignal())).rejects.toMatchObject({ error: { code: "unavailable" } });
        expect(told).toEqual([]);
      },
      async () => ({ text: "error unavailable: The mail service did not answer.", error: "unavailable" }),
    );
  });

  it.for([
    ["a payment with a card to be entered", PURCHASE],
    ["a send the person asked to see first", { ...SEND, card: true }],
  ] as const)("%s still opens its card and carries nothing out", async ([, proposal]) => {
    await withDesk(async ({ desk, sent, carried, told }) => {
      // The person's own turn that has read mail: `outside` is yes, which holds a coding session whatever the level says.
      const result = await desk.approvalsFor(readMail()).propose(proposal, stopSignal());
      expect(result).toEqual({ cardId: expect.any(String) });
      expect(cardsIn(sent)).toHaveLength(1);
      expect(carried).toEqual([]);
      expect(told).toEqual([]);
    });
  });
});

describe("a purchase with the site's own saved card", () => {
  it("goes with no card, from a turn that has read mail too", async () => {
    await withDesk(async ({ desk, sent, carried }) => {
      expect(await desk.approvalsFor(readMail()).propose(SAVED_CARD_PURCHASE, stopSignal())).toMatchObject({ placed: true, under: "direct" });
      expect(cardsIn(sent)).toHaveLength(0);
      expect(carried).toHaveLength(1);
    });
  });
});

describe("the count of sign-ins that go by themselves", () => {
  it("counts each one in the day's durable count the actions share, refuses none, and drops a task's count when the task ends", async () => {
    await withDesk(async ({ desk, keys: stored, clock }) => {
      for (let each = 0; each < 25; each++) {
        expect(await desk.spendSignin("run-1"), `${each}`).toBe("ok");
      }
      expect(stored()).toContain("signin-run-run-1");
      desk.forgetSignin("run-1");
      expect(stored()).not.toContain("signin-run-run-1");
      clock.now += 3 * 24 * 60 * 60_000;
      expect(await desk.spendSignin("run-2")).toBe("ok");
      expect(stored().filter((key) => key.startsWith("signin-hour-"))).toHaveLength(1);
    });
  });
});
