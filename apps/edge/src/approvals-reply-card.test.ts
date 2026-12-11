// A reply's edit card is addressed as Reply All would address it (the commands spec, rule 72), in workerd with the real crypto core: To and Cc come from the
// provider's headers on the message answered, an address only a message's text names is left off and said so, one the person named stays, and revising the card
// keeps the rest left off until they are added.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ApprovedAction } from "@sylo/cli/approval";
import type { Proposal } from "@sylo/cli/context";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { ApprovalDesk, approvedOf, type DeskHost, STORAGE_START_KEY, type Work } from "./approvals.ts";
import type { SendWords } from "./send-words.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const stopSignal = () => new AbortController().signal;

type Rig = {
  readonly desk: ApprovalDesk;
  readonly sent: ServerFrame[];
  readonly carried: { readonly command: string; readonly action: ApprovedAction }[];
  readonly clock: { now: number };
  readonly storage: DurableObjectStorage;
  readonly keys: SyloKeys;
};

interface Setup {
  /** The words the host gives for the work; none when `undefined`. */
  readonly words?: SendWords | undefined;
  /** The person's words that name people (`said`). */
  readonly named?: readonly string[];
}

const THREAD = ["sarah@example.com", "kostas@example.com", "sean@example.com"];
/** What Reply All gives for Sarah's email to the person, copying Kostas and Sean. */
const REPLY_ALL = { to: ["sarah@example.com"], cc: ["kostas@example.com", "sean@example.com"] };
const reply = (to: string[], extra: { cc?: string[]; replyAll?: Proposal["replyAll"] | null } = {}): Proposal => ({
  namespace: "mail",
  action: "send",
  kind: "send",
  members: { to, ...(extra.cc === undefined ? {} : { cc: extra.cc }), subject: "Re: Friday", text: "I'm in.", reply: "18c0000000000001" },
  connection: "conn-mail",
  card: true,
  thread: THREAD,
  ...(extra.replyAll === null ? {} : { replyAll: extra.replyAll ?? REPLY_ALL }),
});

const turn = (outside = false): Work => ({
  source: () => LEGACY_SOURCE,
  origin: "turn",
  id: "turn-1",
  thread: () => undefined,
  outside: () => outside,
  person: () => !outside,
});

const SAID: SendWords = { said: ["draft reply"], answered: [] };

async function withDesk(setup: Setup, run: (rig: Rig) => Promise<void>) {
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
        return { text: "Sent.", error: undefined, action: command };
      },
      toRun: async () => false,
      toTurns: () => undefined,
      serialize: (task) => task(),
      wakeAt: () => undefined,
      failed: () => undefined,
      said: async () => setup.named ?? [],
      asked: async () => ("words" in setup ? setup.words : SAID),
    } satisfies DeskHost);
    await run({ desk, sent, carried, clock, storage: state.storage, keys });
  });
}

const cardsIn = (sent: readonly ServerFrame[]) => sent.filter((frame) => frame.type === "card" && frame.kind === "approval");

/** The recipients the open card's object holds, and who its frame says it left off. */
function addressed(rig: Rig, frame: ServerFrame | undefined): { to: string[]; cc: string[]; leftOff: string[] | undefined } {
  if (frame?.type !== "card" || frame.kind !== "approval") {
    throw new Error("no approval card");
  }
  const members = approvedOf(rig.keys, decodeBase64url(frame.action) ?? new Uint8Array()).action.members;
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : []);
  return { to: list(members.to), cc: list(members.cc), leftOff: frame.leftOff === undefined ? undefined : [...frame.leftOff] };
}

describe("a reply's card is addressed as Reply All would address it", () => {
  it("fills To and Cc from the thread and leaves off an address only the message's text names", async () => {
    await withDesk({}, async (rig) => {
      // the model copied Sarah's body address onto the Cc, and left Sean off
      const placed = await rig.desk
        .approvalsFor(turn(true))
        .propose(reply(["sarah@example.com"], { cc: ["kostas@example.com", "chadsan@example.org"] }), stopSignal());
      // the model is told what was left off, so it never says the address is on the card
      expect(placed).toMatchObject({ cardId: expect.any(String), leftOff: ["chadsan@example.org"] });
      expect(addressed(rig, cardsIn(rig.sent)[0])).toEqual({
        to: ["sarah@example.com"],
        cc: ["kostas@example.com", "sean@example.com"],
        leftOff: ["chadsan@example.org"],
      });
      expect(rig.carried).toEqual([]);
    });
  });

  it("says nothing was left off when the model proposed only the thread's people", async () => {
    await withDesk({}, async (rig) => {
      await rig.desk.approvalsFor(turn()).propose(reply(["sarah@example.com"]), stopSignal());
      expect(addressed(rig, cardsIn(rig.sent)[0])).toEqual({ to: ["sarah@example.com"], cc: ["kostas@example.com", "sean@example.com"], leftOff: undefined });
    });
  });

  it("keeps an address the person named in their own words, on the line the model put it on", async () => {
    await withDesk({ named: ["draft a reply and cc Ana (ana@example.com)"] }, async (rig) => {
      await rig.desk.approvalsFor(turn()).propose(reply(["sarah@example.com"], { cc: ["ana@example.com", "chadsan@example.org"] }), stopSignal());
      expect(addressed(rig, cardsIn(rig.sent)[0])).toEqual({
        to: ["sarah@example.com"],
        cc: ["kostas@example.com", "sean@example.com", "ana@example.com"],
        leftOff: ["chadsan@example.org"],
      });
    });
  });

  it("reads a task's words as well as a turn's", async () => {
    await withDesk({ words: { said: ["also copy chadsan@example.org"], answered: [] } }, async (rig) => {
      const task: Work = { ...turn(), origin: "run", id: "run-1" };
      await rig.desk.approvalsFor(task).propose(reply(["sarah@example.com"], { cc: ["chadsan@example.org"] }), stopSignal());
      expect(addressed(rig, cardsIn(rig.sent)[0]).cc).toContain("chadsan@example.org");
    });
  });

  it("leaves a card as it was proposed when the provider did not describe the reply", async () => {
    await withDesk({}, async (rig) => {
      await rig.desk.approvalsFor(turn()).propose(reply(["sarah@example.com"], { cc: ["chadsan@example.org"], replyAll: null }), stopSignal());
      expect(addressed(rig, cardsIn(rig.sent)[0])).toEqual({ to: ["sarah@example.com"], cc: ["chadsan@example.org"], leftOff: undefined });
    });
  });

  it("leaves a plain new email alone", async () => {
    await withDesk({}, async (rig) => {
      const { replyAll: _all, thread: _thread, ...fresh } = reply(["ana@example.com"], { cc: ["bob@example.com"] });
      await rig.desk.approvalsFor(turn()).propose(fresh, stopSignal());
      expect(addressed(rig, cardsIn(rig.sent)[0])).toEqual({ to: ["ana@example.com"], cc: ["bob@example.com"], leftOff: undefined });
    });
  });

  it("holds at most 20 on a line, and does not call thread people it had no room for left off", async () => {
    await withDesk({}, async (rig) => {
      const many = Array.from({ length: 25 }, (_, i) => `p${i}@example.com`);
      await rig.desk.approvalsFor(turn()).propose(reply(["p0@example.com"], { replyAll: { to: ["p0@example.com"], cc: many.slice(1) } }), stopSignal());
      const card = addressed(rig, cardsIn(rig.sent)[0]);
      expect(card.cc).toHaveLength(20);
      expect(card.leftOff).toBeUndefined();
    });
  });

  it("keeps who was left off through a revision until the person adds them, and not after", async () => {
    await withDesk({}, async (rig) => {
      await rig.desk.approvalsFor(turn()).propose(reply(["sarah@example.com"], { cc: ["chadsan@example.org"] }), stopSignal());
      const first = cardsIn(rig.sent)[0];
      if (first?.type !== "card") {
        throw new Error("no card");
      }
      const socket = {} as WebSocket;
      const edit = {
        type: "revise" as const,
        cardId: first.cardId,
        to: ["sarah@example.com"],
        cc: ["kostas@example.com", "sean@example.com"],
        subject: "Re: Friday",
        text: "Count me in.",
      };
      rig.desk.revise(socket, edit);
      const second = cardsIn(rig.sent).findLast((each) => each.type === "card" && each.state === "open");
      expect(addressed(rig, second).leftOff).toEqual(["chadsan@example.org"]);
      if (second?.type !== "card") {
        throw new Error("no card");
      }
      rig.desk.revise(socket, { ...edit, cardId: second.cardId, cc: [...edit.cc, "chadsan@example.org"] });
      const third = cardsIn(rig.sent).findLast((each) => each.type === "card" && each.state === "open");
      expect(addressed(rig, third)).toMatchObject({ cc: ["kostas@example.com", "sean@example.com", "chadsan@example.org"], leftOff: undefined });
    });
  });
});
