// The relay's security checks, end to end in workerd through the edge Worker's own route and the person's Durable Object as a relay: what no
// other test of the relay already proves.
//
// - A device's mailbox item, sealed with no secret to `conversation` as the app seals one, is held and handed on byte for byte by a relay that
//   made no activation, and nothing of its words is in the relay's storage or its log lines: the relay holds no key that opens it.
// - Every gateway role has the body limit the home spec's rule 27 gives it, and a request past it is no frame.
// - The wipe after a move's tail moves the storage's start to the wipe, so an approval used before it can't be used again after a restart. It takes
//   every row of the person's Sylo and leaves every table standing, so nothing the object goes on with in memory is without its own.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "../approvals.ts";
import { PEER_TABLES } from "../peer-store.ts";
import peerStore from "../peer-store.ts?raw";
import { makePeerTables } from "../peers.ts";
import peers from "../peers.ts?raw";
import peersCards from "../peers-cards.ts?raw";
import peersOutbox from "../peers-outbox.ts?raw";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend } from "../test-backend.ts";
import { connect } from "../test-device.ts";
import { anyStub, fill, makeEveryTable, packagedTables } from "../test-package.ts";
import { checkRelayFrame, GATEWAY_BODY_LIMITS, HOME_SPEC_MINOR } from "./frames.ts";
import { gatewayRoles } from "./gateway-body.ts";
import { acceptedTunnel, HomePerson, seedRelay } from "./test-home.ts";
import { leavesTail } from "./test-move.ts";
import { BACK_TABLES, RELAY_TABLES, wipeAllButRelay } from "./wipe.ts";

const woken = new Set<string>();

afterEach(async () => {
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

/** A home person whose Sylo is a relay, with the backend that serves their heads. */
async function relayFor(): Promise<HomePerson> {
  const person = new HomePerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  woken.add(person.name);
  await seedRelay(person);
  return person;
}

/** Words made at run time, never a literal, so a match anywhere can only be a copy of what the device sealed. */
function canary(): string {
  return `canary-${encodeBase64url(crypto.getRandomValues(new Uint8Array(18)))}`;
}

/** Everything the relay keeps, as text to search: every row of every table and every KV entry, bytes read as text and as base64url. */
async function relayStorageText(person: HomePerson): Promise<string> {
  return runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
    const asText = (value: unknown): string => {
      if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        return `${new TextDecoder().decode(bytes)} ${encodeBase64url(bytes)}`;
      }
      return JSON.stringify(value, (_key, inner: unknown) => (ArrayBuffer.isView(inner) ? new TextDecoder().decode(inner as Uint8Array) : inner));
    };
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
      .toArray()
      .map((row) => String(row.name))
      .filter((name) => !name.startsWith("_cf_"));
    const rows = tables.flatMap((table) => [...state.storage.sql.exec(`SELECT * FROM "${table}"`).raw()].map((row) => row.map(asText).join("|")));
    const kv = [...state.storage.kv.list()].map(([key, value]) => `${key}=${asText(value)}`);
    return [...rows, ...kv].join("\n");
  });
}

describe("the relay and a mailbox item", { timeout: 30_000 }, () => {
  it("holds a device's sealed item and hands it on byte for byte, holding no key: its words are nowhere in its storage or its logs", async () => {
    const person = await relayFor();
    const activations = vi.spyOn(SyloCrypto.prototype, "createActivation");
    const logged = vi.spyOn(console, "log");
    const words = canary();
    // The app's own sealing (apps/app/src/core/device/app-device.ts): the `send` frame's text, to `conversation`'s current epoch, with the
    // mailbox context naming the account and the message (crypto objects spec, rule 276).
    const text = JSON.stringify({ type: "send", clientMessageId: "msg-canary", text: words });
    const sealed = person.chain.sealToCurrent({
      scope: "conversation",
      ctx: { use: "mailbox", account: person.account, id: "msg-canary" },
      plaintext: new TextEncoder().encode(text),
      now: Date.now(),
    });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    const item = encodeBase64url(sealed.envelope);
    const phone = await connect(person.name);
    phone.send({ type: "hello", minor: 111, afterSeq: 0, client: "test/1.0" });
    await phone.take(1);
    phone.send({
      type: "mailbox_put",
      clientMessageId: "msg-canary",
      item,
      intent: encodeBase64url(person.oneTurn()),
      keys: encodeBase64url(new Uint8Array(48).fill(3)),
    });
    expect(await phone.take(1)).toEqual([{ type: "mailbox_held", clientMessageId: "msg-canary" }]);

    const stored = await relayStorageText(person);
    expect(stored).toContain(item.slice(0, 64));
    expect(stored).not.toContain(words);

    const { runtime } = await acceptedTunnel(person);
    const delivered = await runtime.next("mailbox_item");
    expect(delivered).toMatchObject({ clientMessageId: "msg-canary" });
    expect(decodeBase64url(delivered.item)).toEqual(sealed.envelope);
    runtime.send({ type: "mailbox_ack", clientMessageId: "msg-canary" });

    // The relay made no activation, so it never held a secret any envelope or intent keys open with (crypto objects spec, rules 74 and 276).
    expect(activations).not.toHaveBeenCalled();
    expect(logged.mock.calls.map((call) => call.map(String).join(" ")).join("\n")).not.toContain(words);
  });
});

describe("the gateway's body limits", () => {
  it("are rule 27's for every role, and a request whose body runs past its role's is no frame", () => {
    expect([...gatewayRoles].filter((role) => !Object.hasOwn(GATEWAY_BODY_LIMITS, role))).toEqual([]);
    expect(GATEWAY_BODY_LIMITS.composio_proxy).toBe(1_048_576);
    expect(GATEWAY_BODY_LIMITS.composio_link).toBe(8192);
    const request = (role: string, size: number): string =>
      JSON.stringify({
        v: 1,
        type: "gateway_request",
        id: 1,
        role,
        category: "connectors",
        feature: "test",
        authority: { channel: 1 },
        params: {},
        size,
      });
    for (const role of gatewayRoles) {
      const limit = GATEWAY_BODY_LIMITS[role] ?? 0;
      expect(checkRelayFrame("to_relay", HOME_SPEC_MINOR, request(role, limit)).ok, role).toBe(true);
      expect(checkRelayFrame("to_relay", HOME_SPEC_MINOR, request(role, limit + 1)), role).toEqual({ ok: false, code: "invalid_frame" });
    }
  });
});

/** Values the tables' own checks take, by column; any other gets one of its type. */
const CHECKED: Readonly<Record<string, string>> = Object.freeze({ list: "muted", state: "ok", kind: "muted", how: "close", way: "in" });

/** Puts one row into `table`, a value in each column that must have one. */
function putRow(sql: SqlStorage, table: string): void {
  const columns = sql
    .exec(`PRAGMA table_info("${table}")`)
    .toArray()
    .filter((column) => column.notnull === 1 || Number(column.pk) > 0);
  const values = columns.map(({ name, type }) => {
    if (type === "BLOB") {
      return new Uint8Array(16).fill(7).buffer;
    }
    return type === "TEXT" ? (CHECKED[String(name)] ?? "x") : 1;
  });
  sql.exec(`INSERT INTO "${table}" (${columns.map(({ name }) => String(name)).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...values);
}

/** Which of `tables` hold a row. */
const holding = (sql: SqlStorage, tables: readonly string[]): string[] =>
  tables.filter((table) => sql.exec(`SELECT 1 FROM "${table}" LIMIT 1`).toArray().length > 0);

describe("the wipe after a move's tail", { timeout: 30_000 }, () => {
  it("takes every row of the person's Sylo and leaves each table and index as it was made, so nothing the object holds in memory is without its own", async () => {
    await runInDurableObject(anyStub(), async (_instance, state) => {
      const { sql } = state.storage;
      const made = (): string[] =>
        sql
          .exec("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name")
          .toArray()
          .map((row) => `${row.name}: ${row.sql}`);
      makeEveryTable(state.storage);
      const before = made();
      const theirs = packagedTables(state.storage).filter((table) => !RELAY_TABLES.includes(table) && !BACK_TABLES.includes(table));
      fill(state.storage);
      expect(holding(sql, theirs)).toEqual(theirs);
      wipeAllButRelay(state.storage);
      expect(holding(sql, theirs)).toEqual([]);
      expect(made()).toEqual(before);
      // A number SQLite counted for one of them starts over, as in a table made anew.
      const counted = sql.exec("SELECT name FROM sqlite_sequence").toArray();
      expect(counted.filter((row) => theirs.includes(String(row.name)))).toEqual([]);
    });
  });

  it("leaves an account that can be deleted at once, before the object starts again", async () => {
    const person = await relayFor();
    const relay = syloStub(env, person.name);
    const { runtime } = await acceptedTunnel(person);
    const taken = await runInDurableObject(relay, (_instance, state) => leavesTail(state.storage, person));
    runtime.send({ type: "move_ack", package: taken });
    await vi.waitFor(() => runInDurableObject(relay, (_instance, state) => expect(state.storage.kv.get("relay.tail")).toBeUndefined()));
    await relay.purgeAccount();
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "account_gone" });
    expect(await runInDurableObject(relay, (_instance, state) => [...state.storage.kv.list()].length)).toBe(0);
  });

  it("moves the storage's start to the wipe, as any loss of the approvals' uses must", async () => {
    const person = await relayFor();
    const before = Date.now();
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put(STORAGE_START_KEY, 0);
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS approval_uses (approval TEXT PRIMARY KEY, used INTEGER NOT NULL)");
      state.storage.sql.exec("INSERT OR REPLACE INTO approval_uses (approval, used) VALUES ('an-approval', 1)");
      wipeAllButRelay(state.storage);
      expect(state.storage.sql.exec("SELECT approval FROM approval_uses").toArray()).toEqual([]);
      expect(state.storage.kv.get<number>(STORAGE_START_KEY)).toBeGreaterThanOrEqual(before);
    });
  });

  it("keeps what the relay answers the route between two people's Sylos by, and lets the Sylo's own part of it go: each table and key decided", async () => {
    // Every table and key of the desk stands on one side or the other: a new one fails here until it is decided (rule 13).
    const kept = ["peer_contacts", "peer_from_cloud", "peer_handed", "peer_items", "peer_lists", "peer_records", "peer_seen", "peer_senders", "peer_staged"];
    const gone = ["peer_cards", "peer_forgotten", "peer_hellos", "peer_opened", "peer_outbox", "peer_told_blocks", "peer_waits", "peer_withdrawn"];
    const keptKeys = ["from_cloud", "not_opened", "reach", "reach_ids", "rotations", "self", "totals"].map((key) => `peers.${key}`);
    const goneKeys = ["peers.outbox_hold", "peers.unlinked"];
    expect([...PEER_TABLES].sort()).toEqual([...kept, ...gone].sort());
    const named = [peers, peersCards, peersOutbox, peerStore].flatMap((source) =>
      [...source.matchAll(/`\$\{PEER_KEY_PREFIX\}(\w+)`/gu)].map(([, key]) => `peers.${key}`),
    );
    expect(named.sort()).toEqual([...keptKeys, ...goneKeys].sort());
    const person = await relayFor();
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      const { sql, kv } = state.storage;
      const tables = (): string[] =>
        sql
          .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'peer_%' OR name = 'people_items') ORDER BY name")
          .toArray()
          .map((row) => String(row.name));
      makePeerTables(sql);
      expect(tables()).toEqual([...kept, ...gone, "people_items"].sort());
      for (const table of tables()) {
        putRow(sql, table);
      }
      for (const key of [...keptKeys, ...goneKeys]) {
        kv.put(key, 1);
      }
      wipeAllButRelay(state.storage);
      expect(holding(sql, tables())).toEqual(kept);
      expect([...kv.list({ prefix: "peers." })].map(([key]) => key)).toEqual(keptKeys);
    });
  });
});
