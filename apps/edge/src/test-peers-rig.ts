// One person's desk (./peers.ts) over a real object's storage and the real crypto core, for the tests of what it sends and what comes to it: the backend and the
// other Sylo's route are answered by hand, the clock is the test's, and `ana` is the person whose Sylo it is.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ItemBody } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { PeerItemRecord, PeersReason, RequestCardFrame, RequestsServerFrame } from "@sylo/protocol/client/requests";
import { expect } from "vitest";
import { PEER_TABLES, type PeerAnswer } from "./peer-store.ts";
import { PeersDesk, type PeersHost, type PeersRelay } from "./peers.ts";
import type { CardLists } from "./peers-cards.ts";
import { peerItemContext } from "./peers-records.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import type { PeerPerson } from "./test-peers.ts";
import type { Placed } from "./todo-list.ts";

export const b64 = encodeBase64url;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const WORDS = "Could you water the plants on Friday";

export interface Call {
  readonly to: string;
  readonly id: string;
  readonly at: number;
  readonly exp: number;
  readonly kid: string;
  readonly size: number;
  readonly envelope: Uint8Array;
}

export interface Rig {
  desk: PeersDesk;
  readonly keys: SyloKeys;
  readonly storage: DurableObjectStorage;
  readonly clock: { now: number };
  readonly self: { restricted: boolean; termsOk: boolean; card: Uint8Array | undefined; down: boolean };
  /** The accounts of the person's own `contact` records, or none where they can't be read. */
  contacts: readonly string[] | undefined;
  /** What counted as sent, in order. */
  readonly sent: { readonly kind: "request" | "ask"; readonly account: string }[];
  readonly records: Map<string, { line: readonly Uint8Array[]; card?: Uint8Array }>;
  readonly calls: Call[];
  /** What the other Sylo answers next; `held` past the last. A function runs while the call is out. */
  readonly answers: (PeerAnswer | (() => Promise<PeerAnswer>))[];
  refuses: boolean;
  readonly logs: unknown[];
  readonly copies: { puts: number; readonly drops: string[] };
  readonly wakes: number[];
  rekeys: number;
  /** Every frame of the cards the devices were told, oldest first. */
  readonly frames: RequestsServerFrame[];
  /** Whether the person's lists are full, and the cards whose to-do or reminder was told of. */
  full: boolean;
  readonly toldMade: string[];
  /** How often the lists were opened: to see what is made from a card, and to let go of a record's id. */
  readonly looks: { linked: number; drop: number };
  /** The main chat's newest message, and whether the records are still to be read back after a loss. */
  seq: number;
  owes: boolean;
  relay?: PeersRelay;
  /** Another desk on the same storage, as after a stop. */
  restart(): void;
}

/** The person's to-dos and reminders as rows of the object's own storage, so that what is undone with a card is seen undone. Nothing is told before `tell`. */
function listsOf(rig: Rig): CardLists {
  const { sql } = rig.storage;
  sql.exec("CREATE TABLE IF NOT EXISTS test_made (request TEXT, kind TEXT, at INTEGER, zone TEXT)");
  const place = (kind: string, request: string, at: number | null = null, zone: string | null = null): Placed => {
    if (rig.full) {
      return { outcome: "full", tell: () => undefined };
    }
    sql.exec("INSERT INTO test_made (request, kind, at, zone) VALUES (?, ?, ?, ?)", request, kind, at, zone);
    return { outcome: "made", tell: () => void rig.toldMade.push(request) };
  };
  return {
    todo: (request) => place("todo", request),
    remind: (request, { at, zone }) => place("reminder", request, at, zone),
    drop: async (gone) => {
      rig.looks.drop += 1;
      for (const { request } of sql.exec("SELECT DISTINCT request FROM test_made WHERE request IS NOT NULL").toArray()) {
        if (gone(String(request))) {
          sql.exec("UPDATE test_made SET request = NULL WHERE request = ?", String(request));
        }
      }
      return true;
    },
    linked: () => {
      rig.looks.linked += 1;
      return new Map(
        sql
          .exec("SELECT request, kind FROM test_made WHERE request IS NOT NULL")
          .toArray()
          .map((row) => [String(row.request), row.kind === "todo" ? "todo" : "reminder"] as const),
      );
    },
  };
}

export const hosts = (rig: Rig, ana: PeerPerson): PeersHost => ({
  storage: rig.storage,
  keys: rig.keys,
  backend: {
    peopleSelf: async () =>
      rig.self.down
        ? { ok: false, status: 503, code: "unavailable" }
        : {
            ok: true,
            body: {
              blocks: [],
              restricted: rig.self.restricted,
              terms_ok: rig.self.termsOk,
              ...(rig.self.card === undefined ? {} : { card: b64(rig.self.card) }),
            },
          },
    person: async (contact, n) => {
      const record = rig.records.get(b64(contact));
      const [first] = record?.line ?? [];
      return record === undefined || first === undefined
        ? { ok: false, status: 404, code: "person_unknown" }
        : {
            ok: true,
            body: {
              account: b64(contact),
              first: b64(first),
              line: record.line.slice(n).map(b64),
              ...(record.card === undefined ? {} : { card: b64(record.card), at: 1 }),
            },
          };
    },
  },
  route:
    rig.relay === undefined
      ? {
          put: async (_from, to, envelope) => {
            const header = rig.keys.envelopeHeader(envelope);
            rig.calls.push({
              to: b64(to),
              id: b64(header?.ctx.id as Uint8Array),
              at: Number(header?.ctx.at),
              exp: Number(header?.ctx.exp),
              kid: b64(header?.kid ?? new Uint8Array()),
              size: envelope.length,
              envelope,
            });
            const next = rig.answers.shift() ?? { answer: "held" };
            return typeof next === "function" ? next() : next;
          },
        }
      : { notHere: "home" },
  ...(rig.relay === undefined ? {} : { relay: rig.relay }),
  heads: () => async (from) => ana.person.heads.slice(from),
  refusesRoute: () => rig.refuses,
  contacts: async () => rig.contacts,
  sent: (item) => void rig.sent.push(item),
  now: () => rig.clock.now,
  log: (event, fields) => void rig.logs.push([event, fields]),
  waiting: () => undefined,
  wake: (at) => void rig.wakes.push(at),
  copies: {
    put: () => {
      rig.copies.puts += 1;
    },
    drop: (ctx) => void rig.copies.drops.push(ctx.id),
  },
  rekey: () => {
    rig.rekeys += 1;
  },
  tellCards: (frames) => void rig.frames.push(...frames),
  lists: listsOf(rig),
  newestSeq: async () => rig.seq,
  owesRecords: () => rig.owes,
  changed: () => undefined,
  came: () => undefined,
  alert: () => undefined,
});

/** Ana's Sylo with its session's keys, her card, and every one of `contacts` pinned. */
export async function rigged(ana: PeerPerson, contacts: readonly PeerPerson[], run: (rig: Rig) => Promise<void>, relay?: PeersRelay): Promise<void> {
  const stub = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const clock = { now: Date.now() };
    const keys = new SyloKeys(cryptoModule, "local", ana.account, state.storage, () => clock.now);
    const rig: Rig = {
      desk: undefined as unknown as PeersDesk,
      keys,
      storage: state.storage,
      clock,
      self: { restricted: false, termsOk: true, card: ana.card(), down: false },
      contacts: contacts.map((contact) => contact.id),
      sent: [],
      records: new Map(),
      calls: [],
      answers: [],
      refuses: false,
      logs: [],
      copies: { puts: 0, drops: [] },
      wakes: [],
      rekeys: 0,
      frames: [],
      full: false,
      toldMade: [],
      looks: { linked: 0, drop: 0 },
      seq: 0,
      owes: false,
      ...(relay === undefined ? {} : { relay }),
      restart: () => {
        rig.desk = new PeersDesk(hosts(rig, ana));
      },
    };
    rig.restart();
    await keys.loadChain(async (from) => ana.person.heads.slice(from));
    await session(rig, ana);
    for (const contact of contacts) {
      await pinned(rig, ana, contact);
    }
    await run(rig);
  });
}

export async function open(rig: Rig, ana: PeerPerson, frame: { readonly intent: string; readonly sealedKeys: string }, reason?: PeersReason): Promise<void> {
  const opened = await rig.keys.openSession(
    decodeBase64url(frame.intent) ?? new Uint8Array(),
    decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
    async () => ana.person.heads,
    [],
    reason,
  );
  expect(opened).toMatchObject({ ok: true });
}

/** The keys of a session, `core` among them, for an hour from the rig's clock. */
export const session = (rig: Rig, ana: PeerPerson): Promise<void> =>
  open(rig, ana, ana.person.session(rig.keys.activationKey, { nbf: rig.clock.now - 1000, exp: rig.clock.now + HOUR - 1000 }));

/** A release of the `peers` secret, and everything it did. */
export async function release(rig: Rig, ana: PeerPerson, reason: PeersReason = "send"): Promise<void> {
  await open(rig, ana, ana.peersIntent(rig.keys.activationKey, undefined, rig.clock.now), reason);
  await rig.desk.keysCame(reason);
}

export async function pinned(rig: Rig, ana: PeerPerson, contact: PeerPerson): Promise<void> {
  rig.records.set(contact.id, { line: contact.line, card: contact.card() });
  const pin = b64(ana.pinFor(contact, contact.card()));
  expect(await rig.desk.set({ type: "contacts_set", requestId: "pin", list: "contacts", op: "add", account: contact.id, pin })).toMatchObject({ ok: true });
  await rig.desk.outbox.run();
}

/** Removed or blocked as the app does it: the device deletes its `contact` record too (rule 59). */
export const remove = (rig: Rig, contact: PeerPerson, list: "contacts" | "blocked" = "contacts"): Promise<unknown> => {
  rig.contacts = rig.contacts?.filter((account) => account !== contact.id);
  return rig.desk.set({ type: "contacts_set", requestId: "set", list, op: list === "blocked" ? "add" : "remove", account: contact.id });
};

export async function tell(rig: Rig, to: PeerPerson, text: string = WORDS): Promise<string> {
  const kept = await rig.desk.outbox.keep({ kind: "request", to: to.account, text, after: 7 });
  if (!kept.ok) {
    throw new Error(`not kept: ${kept.code}`);
  }
  await rig.desk.outbox.run();
  return kept.record;
}

/** The state of a card's row, which is kept in the clear and read with no key. */
export const stateOf = (rig: Rig, record: string): string | undefined => {
  const [row] = rig.storage.sql.exec("SELECT state FROM peer_cards WHERE record = ?", record).toArray();
  return row === undefined ? undefined : String(row.state);
};
/** The cards a device is sent after its sync, newest first. */
export const cardsOf = (rig: Rig): RequestCardFrame[] => (rig.desk.cards.page() ?? []).filter((frame) => frame.type === "request_card");
export const pass = async (rig: Rig, ms: number): Promise<void> => {
  rig.clock.now += ms;
  await rig.desk.outbox.run();
};

/** Every cell of this object's own tables, as text. */
export function clear(rig: Rig): string {
  const latin = new TextDecoder("latin1");
  const cells = [...PEER_TABLES].flatMap((table) => rig.storage.sql.exec(`SELECT * FROM ${table}`).toArray());
  const text = cells.flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? latin.decode(value) : String(value))));
  return [...text, ...[...rig.storage.kv.list()].map((entry) => JSON.stringify(entry))].join("\n");
}

/** An item with words from `from`, put to the rig's Sylo as another Sylo puts it, and held there sealed. Gives its id. */
export async function comes(
  rig: Rig,
  ana: PeerPerson,
  from: PeerPerson,
  item: ItemBody,
  over: { readonly id?: Uint8Array; readonly at?: number; readonly exp?: number; readonly body?: Uint8Array } = {},
): Promise<Uint8Array> {
  const written = rig.keys.writePeerBody(item);
  if (!written.ok) {
    throw new Error(written.code);
  }
  const id = over.id ?? crypto.getRandomValues(new Uint8Array(16));
  const at = over.at ?? rig.clock.now;
  const envelope = from.seal({ to: ana.account, card: ana.card(), kind: item.kind, body: over.body ?? written.body, id, at, exp: over.exp ?? at + 7 * DAY });
  expect(await rig.desk.put(from.account, envelope)).toEqual({ answer: "held" });
  return id;
}

/** Every record held, opened, by its id. */
export function recordsOf(rig: Rig): Map<string, PeerItemRecord> {
  const rows = rig.storage.sql.exec("SELECT id, version, sealed FROM people_items").toArray();
  return new Map(
    rows.map((row) => {
      const opened = rig.keys.open(peerItemContext(String(row.id), Number(row.version)), new Uint8Array(row.sealed as ArrayBuffer));
      return [String(row.id), JSON.parse(new TextDecoder().decode(opened)) as PeerItemRecord];
    }),
  );
}
