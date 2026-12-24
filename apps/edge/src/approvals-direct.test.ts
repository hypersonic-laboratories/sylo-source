// Which proposals open an approval card and which run at once (commands spec, rule 37), in workerd with the real crypto core: only a payment waits for the person; a send, an event, a delete,
// an app action and a coding session run through the second step an approved action takes, with no card. A payment and `--edit` open one; an action that reaches other people runs, up to 100 a day.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ApprovedAction } from "@sylo/cli/approval";
import type { Proposal } from "@sylo/cli/context";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { frameMinor, type ServerFrame } from "@sylo/protocol/client/frames";
import { chatSource, LEGACY_SOURCE, UNREADABLE_SOURCE, type WorkSource, withRun } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { ApprovalDesk, type DeskHost, STORAGE_START_KEY, type Work } from "./approvals.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
// Made inside the Durable Object that uses it, as a turn's is.
const stopSignal = () => new AbortController().signal;

type Carried = { readonly command: string; readonly action: ApprovedAction; readonly source: WorkSource };
type Rig = {
  readonly desk: ApprovalDesk;
  readonly sent: ServerFrame[];
  /** The `atLeast` each broadcast was given, in step with `sent`. */
  readonly least: (number | undefined)[];
  /** What was sent to one connection alone. */
  readonly to: ServerFrame[];
  /** The minor the connection that answers speaks. */
  readonly speaks: { minor: number };
  readonly carried: Carried[];
  readonly saw: unknown[];
  /** What the desk handed the purchase keeper, and the journal's entries for what went with no card. */
  readonly purchased: Parameters<NonNullable<DeskHost["purchased"]>>[0][];
  readonly told: { readonly id: string; readonly kind: string; readonly outcome: string }[];
  /** The object's keys, which a test can let run out, and a fresh session that brings them back. */
  readonly keys: SyloKeys;
  readonly session: () => Promise<void>;
  /** How many times the turns' inbox was told it holds an outcome, and the alarms asked for. */
  readonly turns: { count: number };
  readonly wakes: number[];
  /** How far the desk's clock is ahead of the keys'. */
  readonly clock: { ahead: number };
};

const EVENT: Proposal = {
  namespace: "calendar",
  action: "add",
  kind: "event",
  members: { title: "Coffee", start: 1_000_000, end: 2_000_000 },
  connection: "conn-cal",
};
const DELETE: Proposal = { namespace: "app", action: "act", kind: "delete", members: { what: "task", items: ["task00000001"] }, connection: "conn-todoist" };
// A cancel of an event with a guest: the delete's object names no one, so the guests the calendar tells come with the proposal.
const CANCEL: Proposal = {
  namespace: "calendar",
  action: "cancel",
  kind: "delete",
  members: { what: "event", items: ["review00002"] },
  connection: "conn-cal",
  toOthers: true,
  reaches: ["eve@example.com"],
};
// The tool as the model reaches it when its definition said nothing of where it reaches.
const UNSAID: Proposal = {
  namespace: "app",
  action: "act",
  kind: "app",
  members: { app: "github", tool: "github.comment", version: "20261023_00", fields: [{ name: "body", label: "Comment", value: "Done." }] },
  connection: "conn-github",
};
const APP: Proposal = { ...UNSAID, onlyYou: true };
const CODE: Proposal = {
  namespace: "remote",
  action: "start",
  kind: "code",
  members: { step: "start", program: "claude-code", folder: "~/Developer/garden", text: "Write hello.txt", mode: "default" },
  connection: "host-1",
};
const SEND: Proposal = {
  namespace: "mail",
  action: "send",
  kind: "send",
  members: { to: ["ana@example.com"], subject: "Friday", text: "Lunch at 1?" },
  connection: "conn-mail",
};
const PURCHASE: Proposal = {
  namespace: "browser",
  action: "pay",
  kind: "purchase",
  members: { merchant: "shop.example", amount: 500, currency: "USD", payment: "vault-card" },
  connection: "checkout-1",
};
const SAVED_CARD_PURCHASE: Proposal = { ...PURCHASE, members: { ...PURCHASE.members, payment: "site-card" } };

const ofPerson = (): Work => ({ source: () => LEGACY_SOURCE, origin: "turn", id: "turn-1", thread: () => undefined, outside: () => false });
const ofOutside = (): Work => ({ source: () => LEGACY_SOURCE, origin: "turn", id: "turn-2", thread: () => undefined, outside: () => true });

async function withDesk(
  run: (rig: Rig) => Promise<void>,
  carry: () => Promise<{ text: string; error: string | undefined }> = async () => ({ text: "Added.", error: undefined }),
) {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const session = async (): Promise<void> => {
      const frame = person.session(keys.activationKey);
      const opened = await keys.openSession(
        decodeBase64url(frame.intent) ?? new Uint8Array(),
        decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
        async () => person.heads,
      );
      if (!opened.ok) {
        throw new Error(`the session was refused: ${opened.code}`);
      }
    };
    await session();
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
    const turns = { count: 0 };
    const wakes: number[] = [];
    const clock = { ahead: 0 };
    const sent: ServerFrame[] = [];
    const least: (number | undefined)[] = [];
    const to: ServerFrame[] = [];
    const speaks = { minor: 1000 };
    const carried: Carried[] = [];
    const saw: unknown[] = [];
    const purchased: Rig["purchased"] = [];
    const told: Rig["told"] = [];
    const desk = new ApprovalDesk({
      storage: state.storage,
      log: () => undefined,
      keys,
      heads: async () => person.heads,
      now: () => Date.now() + clock.ahead,
      broadcast: (each, atLeast) => {
        sent.push(each);
        least.push(atLeast);
      },
      minorOf: () => speaks.minor,
      sendTo: (_socket, each) => void to.push(each),
      changed: () => undefined,
      carryOut: async (command, work, action) => {
        carried.push({ command, action, source: work.source });
        return { ...(await carry()), action: command };
      },
      toRun: async () => false,
      toTurns: () => {
        turns.count += 1;
      },
      serialize: (task) => task(),
      wakeAt: (at) => void wakes.push(at),
      failed: () => undefined,
      // These tests are about what a send that goes does; the person asked for it to be sent (`approvals-draft.test.ts` is about when they did not).
      // Their words name who it goes to: a recipient they never named nor wrote to opens the card (`approvals-limited.test.ts`).
      asked: async () => ({ said: ["send it to ana@example.com and invite eve@example.com"], answered: [] }),
      sendJudge: async () => true,
      saw: (seen) => void saw.push(seen),
      purchased: (purchase) => void purchased.push(purchase),
      journal: {
        cardSettled: () => undefined,
        carriedOut: (work, action, outcome) => void told.push({ id: work.id, kind: action.kind, outcome }),
      },
    } satisfies DeskHost);
    await run({ desk, sent, least, to, speaks, carried, saw, purchased, told, keys, session, turns, wakes, clock });
  });
}

const cardsIn = (sent: readonly ServerFrame[]) => sent.filter((frame) => frame.type === "card" && frame.kind === "approval");

describe("what opens an approval card", () => {
  it.for([
    ["a calendar event", EVENT],
    ["a delete", DELETE],
    ["an app action whose tool says it reaches only the person", APP],
    ["a coding session the person asked for", CODE],
  ] as const)("%s runs at once, through the approved action's second step, with no card", async ([, proposal]) => {
    await withDesk(async ({ desk, sent, carried, saw }) => {
      const result = await desk.approvalsFor(ofPerson()).propose(proposal, stopSignal());
      expect(result).toEqual({ placed: true, under: "direct", result: "Added." });
      expect(cardsIn(sent)).toEqual([]);
      expect(desk.openCount()).toBe(0);
      expect(carried).toHaveLength(1);
      expect(carried[0]).toMatchObject({
        command: `${proposal.namespace} ${proposal.action}`,
        action: { kind: proposal.kind, connection: proposal.connection, run: "turn-1", members: proposal.members },
      });
      expect(saw.length).toBe(proposal.kind === "event" || proposal.kind === "delete" ? 1 : 0);
      // Nothing was approved, so no sighting of an approval (the sticker for a first yes) is told: only what was carried out.
      expect(saw.every((seen) => (seen as { fact: string }).fact === "carried_out")).toBe(true);
    });
  });

  it.for([
    ["a mail send", SEND],
    ["an event with guests, whose invitations are a message to other people", { ...EVENT, toOthers: true }],
    ["a post an app puts where others read it", { ...APP, toOthers: true }],
    ["a cancelled event, whose guests the calendar tells", CANCEL],
    ["an app action whose tool never said where it reaches", UNSAID],
    ["an event that lists guests, though nothing marks it", { ...EVENT, members: { ...EVENT.members, attendees: ["eve@example.com"], notify: true } }],
    ["an event that notifies, though nothing marks it", { ...EVENT, members: { ...EVENT.members, notify: true } }],
  ] as const)("%s runs at once with no card, and spends one of the day's count", async ([, proposal]) => {
    await withDesk(async ({ desk, sent, carried }) => {
      const result = await desk.approvalsFor(ofPerson()).propose(proposal, stopSignal());
      expect(result).toEqual({ placed: true, under: "transcendence", result: "Added." });
      expect(cardsIn(sent)).toEqual([]);
      expect(desk.openCount()).toBe(0);
      expect(carried).toHaveLength(1);
    });
  });

  it.for([
    ["a payment", PURCHASE],
    ["an action the person asked to see first", { ...EVENT, card: true }],
  ] as const)("%s still opens a card and carries nothing out", async ([, proposal]) => {
    await withDesk(async ({ desk, sent, carried }) => {
      const result = await desk.approvalsFor(ofPerson()).propose(proposal, stopSignal());
      expect(result).toEqual({ cardId: expect.any(String) });
      expect(cardsIn(sent)).toHaveLength(1);
      expect(desk.openCount()).toBe(1);
      expect(carried).toEqual([]);
    });
  });

  it("a purchase with the site's own saved card goes with no card, and no card is waiting on the person", async () => {
    await withDesk(async ({ desk, sent, carried }) => {
      expect(await desk.approvalsFor(ofPerson()).propose(SAVED_CARD_PURCHASE, stopSignal())).toMatchObject({ placed: true, under: "direct" });
      expect(cardsIn(sent)).toEqual([]);
      expect(desk.openCount()).toBe(0);
      expect(desk.standingPurchases()).toEqual([]);
      expect(carried).toHaveLength(1);
    });
  });

  it("keeps a purchase with the site's own saved card once it is pressed, with no approval, and tells it in the person's day", async () => {
    await withDesk(
      async ({ desk, purchased, told }) => {
        expect(await desk.approvalsFor(ofPerson()).propose(SAVED_CARD_PURCHASE, stopSignal())).toMatchObject({
          placed: true,
          under: "direct",
          result: "Paid (200).",
        });
        expect(purchased).toEqual([{ action: expect.any(Uint8Array), run: "turn-1", outcome: "done", text: "Paid (200)." }]);
        // nothing a device signed stands behind it, so none is claimed
        expect(purchased[0]).not.toHaveProperty("approval");
        expect(told).toEqual([{ id: "turn-1", kind: "purchase", outcome: "done" }]);
      },
      async () => ({ text: "Paid (200).", error: undefined }),
    );
  });

  it("keeps a saved-card purchase whose press was cut off as one that may have gone through, and tells it so", async () => {
    await withDesk(
      async ({ desk, purchased, told }) => {
        await expect(desk.approvalsFor(ofPerson()).propose(SAVED_CARD_PURCHASE, stopSignal())).rejects.toMatchObject({ error: { code: "interrupted" } });
        expect(purchased).toMatchObject([{ run: "turn-1", outcome: "interrupted" }]);
        expect(told).toEqual([{ id: "turn-1", kind: "purchase", outcome: "interrupted" }]);
      },
      async () => {
        throw new Error("timed out");
      },
    );
  });

  it("keeps nothing and tells nothing of a saved-card purchase whose press was held: nothing was bought", async () => {
    await withDesk(
      async ({ desk, purchased, told }) => {
        await expect(desk.approvalsFor(ofPerson()).propose(SAVED_CARD_PURCHASE, stopSignal())).rejects.toMatchObject({ error: { code: "page_changed" } });
        expect(purchased).toEqual([]);
        expect(told).toEqual([]);
      },
      async () => ({ text: "error page_changed: The checkout changed after they approved it, so nothing was pressed.", error: "page_changed" }),
    );
  });

  it("keeps an approved purchase card's purchase with the device's approval, once, and tells the journal nothing of it as one that went with no card", async () => {
    await withDesk(async ({ desk, sent, carried, purchased, told }) => {
      await desk.approvalsFor(ofPerson()).propose(PURCHASE, stopSignal());
      const card = cardsIn(sent).at(-1) as Extract<ServerFrame, { type: "card"; kind: "approval" }>;
      const approval = person.approval(card.action);
      await desk.answer({} as never, { type: "approve", cardId: card.cardId, approval });
      await expect.poll(() => purchased.length).toBe(1);
      expect(carried).toHaveLength(1);
      expect(purchased[0]).toMatchObject({ run: "turn-1", outcome: "done", text: "Added." });
      expect(purchased[0]?.approval).toEqual(decodeBase64url(approval));
      expect(told).toEqual([]);
    });
  });

  it("keeps nothing for what is not a purchase", async () => {
    await withDesk(async ({ desk, purchased }) => {
      for (const proposal of [EVENT, SEND, DELETE]) {
        await desk.approvalsFor(ofPerson()).propose(proposal, stopSignal());
      }
      expect(purchased).toEqual([]);
    });
  });

  it("tells the payments which card-entry purchases wait on the person, and only those: a send goes with no card and names no shop", async () => {
    await withDesk(async ({ desk }) => {
      expect(desk.standingPurchases()).toEqual([]);
      await desk.approvalsFor(ofPerson()).propose(SEND, stopSignal());
      expect(desk.standingPurchases()).toEqual([]);
      await desk.approvalsFor(ofPerson()).propose(PURCHASE, stopSignal());
      expect(desk.standingPurchases()).toEqual([{ run: "turn-1", merchant: "shop.example", amount: 500, currency: "USD", state: "open" }]);
    });
  });

  // review-1820: a second payment is shown, and approved, only by a build that says it is one (client protocol, rule 1001).
  it("sends a purchase card that repeats an earlier one to builds at 177 or more alone, keeps it from an older build's sync, and refuses its approval from one", async () => {
    await withDesk(async ({ desk, sent, least, to, speaks }) => {
      const repeat = Date.now() - 20 * 60_000;
      await desk.approvalsFor(ofPerson()).propose({ ...PURCHASE, repeat } as Proposal, stopSignal());
      const first = cardsIn(sent).at(-1);
      expect(first).toMatchObject({ kind: "approval", repeat });
      expect(least.at(-1)).toBe(177);
      expect(frameMinor(first as ServerFrame)).toBe(177);
      // an ordinary purchase goes to every connection that reads cards
      await desk.approvalsFor({ ...ofPerson(), id: "turn-2" }).propose(PURCHASE, stopSignal());
      expect(least.at(-1)).toBeUndefined();
      expect(desk.syncFrames(176).map((card) => card.repeat)).toEqual([undefined]);
      expect(desk.syncFrames(177).map((card) => card.repeat)).toEqual([repeat, undefined]);
      speaks.minor = 176;
      await desk.answer({} as never, { type: "approve", cardId: (first as { cardId: string }).cardId, action: "AQ", approval: "AQ" } as never);
      expect(to.at(-1)).toMatchObject({ type: "approval_refused", code: "update_needed" });
      expect(desk.openCount()).toBe(2);
    });
  });

  it.for([
    ["a turn's, though that turn has ended and the person is in another chat now", "turn", chatSource("person", { thread: "side-1", seq: 3 })],
    [
      "a task's, though that task has ended and nothing live says where it came from",
      "run",
      withRun(chatSource("person", { thread: "side-1", seq: 3 }), "run-7"),
    ],
  ] as const)("carries out an approved action under the source %s: the one the card was opened with", async ([, origin, opened]) => {
    await withDesk(async ({ desk, sent, carried }) => {
      // what the work says now, once it has ended: the live lookup the second step used to make
      let now: WorkSource = opened;
      const work: Work = { source: () => now, origin, id: origin === "turn" ? "turn-1" : "run-7", thread: () => "side-1", outside: () => false };
      await desk.approvalsFor(work).propose(PURCHASE, stopSignal());
      const card = cardsIn(sent).at(-1) as Extract<ServerFrame, { type: "card"; kind: "approval" }>;
      expect(card.source).toEqual(opened);
      now = chatSource("sylo", { thread: "side-9" });
      await desk.answer({} as never, { type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
      await expect.poll(() => carried.length).toBe(1);
      expect(carried[0]?.source).toEqual(opened);
    });
  });

  it.for([
    ["says none: a card kept before sources", undefined, LEGACY_SOURCE],
    ["holds a member this version does not know, as a newer version's would", { app: "chat", by: "person", thread: "side-1", future: 1 }, UNREADABLE_SOURCE],
    ["holds something that is not a source", "person", UNREADABLE_SOURCE],
    ["holds a source the schema refuses: an app that is not a hub app's call", { app: "chat", by: "app" }, UNREADABLE_SOURCE],
  ] as const)("carries out an approved action under the source of a card whose sealed source %s", async ([, sealed, expected]) => {
    await withDesk(async ({ desk, sent, carried }) => {
      const work: Work = { source: () => sealed as unknown as WorkSource, origin: "turn", id: "turn-1", thread: () => "side-1", outside: () => false };
      await desk.approvalsFor(work).propose(PURCHASE, stopSignal());
      const card = cardsIn(sent).at(-1) as Extract<ServerFrame, { type: "card"; kind: "approval" }>;
      await desk.answer({} as never, { type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
      await expect.poll(() => carried.length).toBe(1);
      // only a card with no source reads as the person's; one whose source cannot be read is never the person's own work
      expect(carried[0]?.source).toEqual(expected);
      expect(carried[0]?.source.by).toBe(expected === LEGACY_SOURCE ? "person" : "sylo");
    });
  });

  it("carries out what needs no card under the source its work says as it proposes it", async () => {
    await withDesk(async ({ desk, carried }) => {
      const from = chatSource("person", { thread: "side-2", seq: 8 });
      const work: Work = { source: () => from, origin: "turn", id: "turn-1", thread: () => "side-2", outside: () => false };
      await desk.approvalsFor(work).propose(EVENT, stopSignal());
      expect(carried).toHaveLength(1);
      expect(carried[0]?.source).toEqual(from);
    });
  });

  it("runs a coding session at once whatever the work read, and one that says nothing of where it came from", async () => {
    await withDesk(async ({ desk, carried }) => {
      expect(await desk.approvalsFor(ofOutside()).propose(CODE, stopSignal())).toMatchObject({ placed: true, under: "direct" });
      const unsaid: Work = { source: () => LEGACY_SOURCE, origin: "run", id: "run-1", thread: () => undefined };
      expect(await desk.approvalsFor(unsaid).propose(CODE, stopSignal())).toMatchObject({ placed: true, under: "direct" });
      expect(carried).toHaveLength(2);
    });
  });

  it("runs an event from work outside content started: only the kinds that reach other people are held", async () => {
    await withDesk(async ({ desk, carried }) => {
      expect(await desk.approvalsFor(ofOutside()).propose(EVENT, stopSignal())).toMatchObject({ placed: true, under: "direct" });
      expect(carried).toHaveLength(1);
    });
  });

  it("answers a direct action that failed with the command's own error, and one cut off as interrupted, never carrying it out twice", async () => {
    await withDesk(
      async ({ desk, carried }) => {
        await expect(desk.approvalsFor(ofPerson()).propose(EVENT, stopSignal())).rejects.toMatchObject({
          error: { code: "not_connected", message: "That calendar is gone.", hint: "Connect it again." },
        });
        expect(carried).toHaveLength(1);
      },
      async () => ({ text: "error not_connected: That calendar is gone.\nhint: Connect it again.", error: "not_connected" }),
    );
    await withDesk(
      async ({ desk, carried }) => {
        await expect(desk.approvalsFor(ofPerson()).propose(EVENT, stopSignal())).rejects.toMatchObject({ error: { code: "interrupted" } });
        expect(carried).toHaveLength(1);
      },
      async () => {
        throw new Error("timed out");
      },
    );
  });
});

type CardFrame = Extract<ServerFrame, { type: "card"; kind: "approval" }>;

describe("a card while your Sylo still counts as ready after the session's keys ran out", () => {
  it("is settled with what its second step ended with, owed while no key opened it, at the next keys and never as interrupted", async () => {
    const finish = Promise.withResolvers<{ text: string; error: string | undefined }>();
    await withDesk(
      async ({ desk, sent, keys, session, turns }) => {
        await desk.approvalsFor(ofPerson()).propose(PURCHASE, stopSignal());
        const card = cardsIn(sent).at(-1) as CardFrame;
        await desk.answer({} as never, { type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
        // The session runs out while the second step is under way, as work finishing keeps the object ready.
        keys.dropSessions();
        finish.resolve({ text: "Paid.", error: undefined });
        await expect.poll(() => desk.isBusy).toBe(false);
        expect((cardsIn(sent) as CardFrame[]).filter((frame) => frame.outcome !== undefined)).toEqual([]);
        expect(turns.count).toBe(0);
        // A session that comes while the object is ready runs the desk's recover.
        await session();
        await desk.recover();
        expect((cardsIn(sent) as CardFrame[]).filter((frame) => frame.outcome !== undefined)).toEqual([
          expect.objectContaining({ cardId: card.cardId, state: "approved", outcome: "done" }),
        ]);
        expect(turns.count).toBeGreaterThan(0);
        expect(await desk.outcomes.pending()).toEqual([expect.objectContaining({ text: expect.stringContaining("Paid."), wroteBy: "turn-1" })]);
        // Again, as every later session runs it: nothing more.
        await desk.recover();
        expect((cardsIn(sent) as CardFrame[]).filter((frame) => frame.outcome !== undefined)).toHaveLength(1);
      },
      () => finish.promise,
    );
  });

  it("stays owed when settling it fails, so a later recover keeps what the step ended with and never calls it interrupted", async () => {
    const finish = Promise.withResolvers<{ text: string; error: string | undefined }>();
    await withDesk(
      async ({ desk, sent, keys, session }) => {
        await desk.approvalsFor(ofPerson()).propose(PURCHASE, stopSignal());
        const card = cardsIn(sent).at(-1) as CardFrame;
        await desk.answer({} as never, { type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
        keys.dropSessions();
        finish.resolve({ text: "Paid.", error: undefined });
        await expect.poll(() => desk.isBusy).toBe(false);
        // A recover whose settle fails: here, with the keys still gone.
        await desk.recover().catch(() => undefined);
        await session();
        await desk.recover();
        const outcomes = (cardsIn(sent) as CardFrame[]).flatMap((frame) => (frame.outcome === undefined ? [] : [frame.outcome]));
        expect(outcomes).toEqual(["done"]);
      },
      () => finish.promise,
    );
  });

  it("is refused as expired when its time passed while the approval was checked and the keys went meanwhile, and nothing is carried out", async () => {
    await withDesk(async ({ desk, sent, to, keys, carried, clock }) => {
      await desk.approvalsFor(ofPerson()).propose(PURCHASE, stopSignal());
      const card = cardsIn(sent).at(-1) as CardFrame;
      const verify = keys.verifyApproval.bind(keys);
      vi.spyOn(keys, "verifyApproval").mockImplementation(async (...args) => {
        const verified = await verify(...args);
        keys.dropSessions();
        clock.ahead = card.expires + 1 - Date.now();
        return verified;
      });
      await desk.answer({} as never, { type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
      expect(to).toContainEqual({ type: "approval_refused", cardId: card.cardId, code: "expired" });
      expect(carried).toEqual([]);
      expect((cardsIn(sent) as CardFrame[]).some((frame) => frame.state === "approved")).toBe(false);
    });
  });

  it("is left to its second step by a recover while that step is under way: only a restart's cut makes it interrupted", async () => {
    const finish = Promise.withResolvers<{ text: string; error: string | undefined }>();
    await withDesk(
      async ({ desk, sent, carried }) => {
        await desk.approvalsFor(ofPerson()).propose(PURCHASE, stopSignal());
        const card = cardsIn(sent).at(-1) as CardFrame;
        await desk.answer({} as never, { type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
        await expect.poll(() => carried.length).toBe(1);
        await desk.recover();
        finish.resolve({ text: "Paid.", error: undefined });
        await expect.poll(() => (cardsIn(sent).at(-1) as CardFrame).outcome).toBe("done");
        expect((cardsIn(sent) as CardFrame[]).some((frame) => frame.outcome === "interrupted")).toBe(false);
      },
      () => finish.promise,
    );
  });

  it("stays due past its time, with no alarm asked for it, and expires under the next keys", async () => {
    await withDesk(async ({ desk, sent, keys, session, turns, wakes, clock, purchased }) => {
      await desk.approvalsFor(ofPerson()).propose(PURCHASE, stopSignal());
      const card = cardsIn(sent).at(-1) as CardFrame;
      keys.dropSessions();
      wakes.length = 0;
      clock.ahead = card.expires + 1 - Date.now();
      expect(() => desk.expireDue()).not.toThrow();
      expect(wakes).toEqual([]);
      expect(desk.openCount()).toBe(1);
      await session();
      await desk.recover();
      expect(cardsIn(sent).at(-1)).toMatchObject({ cardId: card.cardId, state: "expired" });
      expect(desk.openCount()).toBe(0);
      expect(turns.count).toBeGreaterThan(0);
      expect(purchased).toEqual([]);
    });
  });
});
