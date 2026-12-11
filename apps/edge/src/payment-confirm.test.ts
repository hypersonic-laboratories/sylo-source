// A send, a share, an invitation and a call go at once whoever's words are behind the work, whatever it read and in a store build, the day's count refuses nothing, and
// a payment of a newly entered card still opens its card, which only the person's device answers. In workerd with the real crypto core.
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
  /** The person's own words the host says this work answers. */
  readonly said: { words: string[] };
  readonly storage: DurableObjectStorage;
  readonly desk: ApprovalDesk;
  readonly sent: ServerFrame[];
  readonly carried: { readonly command: string; readonly action: ApprovedAction }[];
  readonly told: { readonly origin: string; readonly id: string; readonly action: ApprovedAction; readonly outcome: "done" | "interrupted" }[];
  readonly clock: { now: number };
};

const mail = (to: string[], extra: Record<string, string[]> = {}): Proposal => ({
  namespace: "mail",
  action: "send",
  kind: "send",
  members: { to, ...extra, subject: "Friday", text: "Lunch at 1?" },
  connection: "conn-mail",
});
const SEND = mail(["ana@example.com"]);
const SHARE: Proposal = {
  namespace: "docs",
  action: "share",
  kind: "share",
  members: { what: "doc", items: ["doc00000001"], with: ["Ana"], access: "view" },
  connection: "conn-docs",
};
const INVITE: Proposal = {
  namespace: "calendar",
  action: "add",
  kind: "event",
  members: { title: "Coffee", start: 1_000_000, end: 2_000_000, attendees: ["eve@example.com"], notify: true },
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

// Own words alone, and the same work after it read a page or a mail.
const clean = (id = "turn-1"): Work => ({ source: () => LEGACY_SOURCE, origin: "turn", id, thread: () => undefined, outside: () => false, person: () => true });
const limited = (id = "turn-9"): Work => ({
  source: () => LEGACY_SOURCE,
  origin: "turn",
  id,
  thread: () => undefined,
  outside: () => true,
  person: () => false,
});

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
    const said = { words: [] as string[] };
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
      asked: async () => ({ said: ["send it"], answered: [] }),
      // Only a turn has the person's words in view; a task's host says none.
      said: async (work) => (work.origin === "turn" ? said.words : []),
      journal: {
        cardSettled: () => undefined,
        carriedOut: (work, action, outcome) => void told.push({ origin: work.origin, id: work.id, action, outcome: outcome ?? "done" }),
      },
    } satisfies DeskHost);
    await run({ desk, sent, carried, told, clock, said, storage: state.storage });
  });
}

const PURCHASE: Proposal = {
  namespace: "browser",
  action: "pay",
  kind: "purchase",
  members: { merchant: "shop.example.com", amount: 500, currency: "USD", payment: "vault-card" },
  connection: "conn-pay",
};
// The card the shop keeps: nothing is entered, so nothing waits for a card.
const SAVED_CARD: Proposal = { ...PURCHASE, members: { ...PURCHASE.members, payment: "site-card" } };
const notWorded = (work: Work): Work => ({ ...work, worded: async () => false });

/** The work whose sends go at once however it is built. */
describe.each([
  ["a send in work the person's own words are not behind", (): Work => notWorded(clean()), SEND],
  ["a share in work the person's own words are not behind", (): Work => notWorded(clean()), SHARE],
  ["an invitation", (): Work => clean(), INVITE],
] as const)("%s", (_name, make, proposal) => {
  it("goes at once, and opens no card", async () => {
    await withDesk(async ({ desk, carried }) => {
      expect(await desk.approvalsFor(make()).propose(proposal, stopSignal())).toMatchObject({ placed: true });
      expect(carried).toHaveLength(1);
      expect(desk.openCount()).toBe(0);
    });
  });
});

describe("a send to someone the person never named, from work that read from outside", () => {
  it("goes, and a share, an invitation and a post do too", async () => {
    await withDesk(async ({ desk, carried }) => {
      for (const proposal of [mail(["mallory@example.org"]), SHARE, INVITE, POST]) {
        expect(await desk.approvalsFor(limited()).propose(proposal, stopSignal())).toMatchObject({ placed: true });
      }
      expect(carried).toHaveLength(4);
      expect(desk.openCount()).toBe(0);
    });
  });
});

describe("a send the person's words do not say to send", () => {
  it("goes, is carried and is told after: no judge reads the words", async () => {
    await withDesk(async ({ desk, carried, told }) => {
      expect(await desk.approvalsFor(clean()).propose(SEND, stopSignal())).toMatchObject({ placed: true });
      expect(carried).toHaveLength(1);
      expect(told).toHaveLength(1);
      expect(desk.openCount()).toBe(0);
    });
  });
});

describe("the day's count", () => {
  it("refuses nothing", async () => {
    await withDesk(async ({ desk, carried }) => {
      const work = clean();
      for (let sent = 0; sent <= 100; sent += 1) {
        await desk.approvalsFor(work).propose(mail([`p${sent}@example.com`]), stopSignal());
      }
      expect(carried).toHaveLength(101);
    });
  }, 25_000);
});

describe("what is kept", () => {
  it("a payment with a newly entered card still opens its card, whoever's work it is", async () => {
    await withDesk(async ({ desk, carried }) => {
      for (const work of [clean(), limited(), notWorded(clean())]) {
        expect(await desk.approvalsFor(work).propose(PURCHASE, stopSignal())).toHaveProperty("cardId");
      }
      expect(carried).toEqual([]);
      expect(desk.openCount()).toBe(3);
    });
  });

  it("a payment with the shop's saved card goes, with no card", async () => {
    await withDesk(async ({ desk, carried }) => {
      for (const work of [clean(), limited(), notWorded(clean())]) {
        expect(await desk.approvalsFor(work).propose(SAVED_CARD, stopSignal())).toMatchObject({ placed: true });
      }
      expect(carried).toHaveLength(3);
      expect(desk.openCount()).toBe(0);
    });
  });

  it("an email the person asked to see first (--edit) still opens its edit card", async () => {
    await withDesk(async ({ desk, carried }) => {
      expect(await desk.approvalsFor(clean()).propose({ ...SEND, card: true }, stopSignal())).toHaveProperty("cardId");
      expect(carried).toEqual([]);
    });
  });
});
