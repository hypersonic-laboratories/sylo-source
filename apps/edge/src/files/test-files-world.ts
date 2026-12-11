// The tests' world for the person's Files (`files-desk.test.ts`, `../hub-apps/files.test.ts`): a real sealed store in a real Durable Object's storage, the test backend,
// real keys with a `files` sub-intent, and a `FilesDesk` over them; the broadcasts and logs it made are kept to read.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Files } from "@sylo/cli/context";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { expect } from "vitest";
import { ArtifactDesk } from "../artifacts.ts";
import { BackendClient } from "../backend.ts";
import { type AppSeal, appSealFor } from "../hub-apps/app-seal.ts";
import { Allowance } from "../notes.ts";
import { SealedAppKv } from "../sealed-app-kv.ts";
import { SealedStore } from "../sealed-store.ts";
import { coreSigner } from "../service-key.ts";
import { syloStub } from "../sylo.ts";
import { SyloBackend } from "../sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "../sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "../test-backend.ts";
import type { FileRows } from "./file-rows.ts";
import { type FileBackend, FilesDesk, type FilesDeskHost } from "./files-desk.ts";
import type { LockPorts } from "./locked/lock-desk.ts";
import type { LockPasswordPort } from "./locked/lock-password.ts";

export function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** What a test device's presence-signed statements are in a test: the words the fake chain check expects, so a statement for other items or another work is refused. */
export const putStatement = (items: readonly string[]): string => `put:${[...items].sort().join(",")}`;
/** Locked's ports for a test: the real core for the seals, and statements that are the words above (the chain check is the core's own, tested with its vectors). */
function lockPorts(keys: SyloKeys, account: Uint8Array): LockPorts {
  const same = (statement: Uint8Array, expected: string): boolean => new TextDecoder().decode(statement) === expected;
  // A web passkey's statement is the same words under `web:`, and verifies only for the device its connection proved, as the core does (crypto objects spec, rule 250).
  const web = (statement: Uint8Array, expected: string, proved: Uint8Array | undefined): boolean =>
    proved !== undefined && same(proved, WEB_DEVICE_TEXT) && same(statement, `web:${expected}`);
  return {
    core: keys.lockCore(),
    account,
    verifyPut: ({ statement, items, proved }) => ({ ok: same(statement, putStatement(items)) || web(statement, putStatement(items), proved) }),
    // the core names a work as id text only: anything else is refused as it is there
    openReleases: ({ statement, work, releases, proved }) =>
      /^[A-Za-z0-9_-]{1,64}$/.test(work) && (same(statement, openingStatement(work)) || web(statement, openingStatement(work), proved))
        ? { ok: true, exp: Date.now() + 300_000, keys: releases.map((release) => ({ item: release.item, ik: release.sealed.slice() })) }
        : { ok: false, code: "bad_statement" },
  };
}

function lockHost(
  on: boolean,
  keys: SyloKeys,
  account: Uint8Array,
  sent: ServerFrame[],
  password: LockPasswordPort | undefined,
): Pick<FilesDeskHost, "lock" | "askDevices" | "lockPassword"> {
  return on ? { lock: lockPorts(keys, account), askDevices: (frame) => sent.push(frame), ...(password === undefined ? {} : { lockPassword: password }) } : {};
}

/** The device a key page's connection proves in a test, and the words of a web passkey's statement for what a full device's statement names. */
export const WEB_DEVICE_TEXT = "web-device";
export const webStatement = (words: string): string => `web:${words}`;
export const openingStatement = (work: string): string => `open:${work}`;

export interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly store: SealedStore;
  readonly storage: DurableObjectStorage;
  readonly keys: SyloKeys;
  readonly desk: FilesDesk;
  /** The backend as the object reaches it, for a test of what the object tells it. */
  readonly reach: SyloBackend;
  /** What the desk was built from: a second desk over it stands for the object after it was evicted and woke again. */
  readonly host: FilesDeskHost;
  readonly broadcast: ServerFrame[];
  readonly logged: string[];
  /** Frames sent to the one device socket, in order. */
  readonly sent: ServerFrame[];
  readonly socket: WebSocket;
  /** A key page's connection: proved as the web device `WEB_DEVICE_TEXT`; `socket` stands for the app tab's, which proves nothing a web passkey's statement verifies for. */
  readonly pageSocket: WebSocket;
  readonly rows: FileRows;
  /** The app seal and the saved items over it, where the world was made `appSealed`: the same keys, the same outbox and the same objects' storage as the files. */
  readonly appSeal: AppSeal | undefined;
  readonly appKv: SealedAppKv | undefined;
  /** Every request body the object sent the backend, in order. */
  readonly requests: Uint8Array[];
  /** The documents and pictures the object keeps beside its files, as the desk that writes them reaches them. */
  readonly documents: ArtifactDesk;
  /** How many times the desk asked for an intent, and the most blob reads that were in flight together. */
  readonly counts: { intents: number; reading: number; mostReading: number };
  /** Trash (change `drive_trash`): the clock the desk reads (undefined: the real one), whether the one device socket speaks the capability, what an older connection is sent and the alarms asked for. */
  clock: number | undefined;
  trashPeer: boolean;
  /** Whether the one device socket speaks `doc_trash`: its Trash frames may name documents, and its Trash lists them. */
  docPeer: boolean;
  /** Whether the one device socket speaks `drive_big_files`. */
  bigPeer: boolean;
  readonly older: ServerFrame[];
  readonly woken: number[];
  /** The answers of the next changesets to lose: the backend applies them, and the desk is told it is out of reach. */
  lose: number;
  /** Whether a `files` sub-intent is held; a test opens one with `grant`. */
  granted: boolean;
  listed: boolean;
  grant(): Promise<void>;
  /** The person's own work, and a task that may not read what is sensitive. */
  files(key: string, owners?: boolean, app?: string): Files;
}

export interface WorldOptions {
  readonly granted?: boolean;
  /** The device socket speaks `drive_trash` (a delete of a live item is refused for it); a test may turn it off to be an older connection. */
  readonly trash?: boolean;
  /** The device socket speaks `doc_trash` beside `drive_trash`. */
  readonly docTrash?: boolean;
  readonly folders?: boolean;
  /** The device socket speaks `drive_big_files` (files past 10 MiB, acks, read by piece). */
  readonly big?: boolean;
  /** Serves Locked (change `drive_locked`): the real core for the seals, and statements a test makes with `putStatement` and `openingFor` (the chain check is the core's own, tested there). */
  readonly lock?: boolean;
  /** What the Locked folder's password reaches the key-release Worker through (change `drive_locked`); none, and the capability is not served. */
  readonly lockPassword?: LockPasswordPort;
  /** Makes the app seal, as a staging or local Sylo does, with the folder keys drawn by `random` where one is given. */
  readonly appSealed?: boolean | { readonly random: (bytes: Uint8Array) => void };
}

/** What the desk is given to keep folders: where a folder frame goes (to everyone, or to one socket) and which device a socket is. */
function folderHooks(on: boolean, broadcast: ServerFrame[], sent: ServerFrame[]) {
  return on
    ? {
        folders: true as const,
        broadcastFolder: (frame: ServerFrame) => broadcast.push(frame),
        sendFolderTo: (_socket: WebSocket, frame: ServerFrame) => sent.push(frame),
        deviceOf: () => "dTestDeviceAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      }
    : {};
}

export async function inWorld(use: (world: World) => Promise<void>, options: WorldOptions = {}): Promise<void> {
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  const backend = new TestBackend(person);
  const requests: Uint8Array[] = [];
  const logged: string[] = [];
  const name = `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`;
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const session = person.session(keys.activationKey);
    const opened = await keys.openSession(bytes(session.intent), bytes(session.sealedKeys), async () => person.heads);
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    const signer = coreSigner(cryptoModule, { environment: "local", name: TEST_SERVICE_KEY_NAME, seed: new Uint8Array(32).fill(7) });
    const client = new BackendClient({
      url: TEST_BACKEND_URL,
      account: encodeBase64url(person.account),
      signer,
      fetch: async (input, init) => {
        const body = init?.body;
        if (typeof body === "string") {
          requests.push(new TextEncoder().encode(body));
        } else if (body instanceof Uint8Array) {
          requests.push(body.slice());
        } else if (body instanceof ArrayBuffer) {
          requests.push(new Uint8Array(body.slice(0)));
        }
        return backend.handle(new Request(input, init));
      },
    });
    const reach = new SyloBackend(client, keys);
    expect(await reach.register(opened.intent)).toMatchObject({ ok: true });
    const store = new SealedStore(state.storage, keys);
    const sealOptions = options.appSealed;
    const appSeal =
      sealOptions === undefined || sealOptions === false
        ? undefined
        : appSealFor(
            { SYLO_ENV: "local" },
            {
              storage: state.storage,
              keys,
              crypto: SyloCrypto.instantiate(cryptoModule, { environment: "local" }),
              copies: store.copies,
              sent: () => undefined,
              log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields)}`),
              ...(sealOptions === true ? {} : { random: sealOptions.random }),
            },
          );
    const appKv =
      appSeal === undefined
        ? undefined
        : new SealedAppKv({
            storage: state.storage,
            keys,
            appSeal,
            copies: store.copies,
            sent: () => undefined,
            log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields)}`),
          });
    let sub: LiveIntent | undefined;
    const broadcast: ServerFrame[] = [];
    const sent: ServerFrame[] = [];
    const socket = {} as WebSocket;
    const pageSocket = {} as WebSocket;
    const counts = { intents: 0, reading: 0, mostReading: 0 };
    const backendOf: FileBackend = {
      putBlob: (intent, id, envelope) => reach.putBlob(intent, id, envelope),
      getBlob: async (intent, id) => {
        counts.reading += 1;
        counts.mostReading = Math.max(counts.mostReading, counts.reading);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return await reach.getBlob(intent, id);
        } finally {
          counts.reading -= 1;
        }
      },
      deleteBlob: (intent, id, idem) => reach.deleteBlob(intent, id, idem),
      changeset: async (intent, body) => {
        const answer = await reach.changeset(intent, body);
        if (world.lose > 0) {
          world.lose -= 1;
          return { ok: false, status: 0, code: "unavailable" };
        }
        return answer;
      },
      usage: (intent) => reach.usage(intent),
    };
    const host: FilesDeskHost = {
      rows: store.files,
      keys,
      ...(appSeal === undefined ? {} : { appSeal }),
      backend: backendOf,
      intent: async () => {
        counts.intents += 1;
        return world.granted ? sub : undefined;
      },
      listed: () => world.listed,
      mayRead: () => true,
      anyIntent: async () => opened.intent,
      localBytes: () => 0,
      now: () => world.clock ?? Date.now(),
      ops: new Allowance(60),
      speaksTrash: () => world.trashPeer,
      speaksDocTrash: () => world.docPeer,
      docs: () => world.documents.docTrash,
      speaksBigFiles: () => world.bigPeer,
      broadcastTrash: (capable, older) => {
        broadcast.push(capable);
        world.older.push(...older);
      },
      wakeAt: (at) => world.woken.push(at),
      broadcast: (frame) => broadcast.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      failed: (error) => {
        throw error;
      },
      log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields)}`),
      ...folderHooks(options.folders === true, broadcast, sent),
      provedOf: (each: WebSocket) => (each === pageSocket ? new TextEncoder().encode(WEB_DEVICE_TEXT) : undefined),
      ...lockHost(options.lock === true, keys, person.account, sent, options.lockPassword),
    };
    const world: World = {
      person,
      backend,
      store,
      storage: state.storage,
      keys,
      broadcast,
      logged,
      sent,
      socket,
      pageSocket,
      rows: store.files,
      documents: new ArtifactDesk({
        store: store.artifacts,
        now: () => world.clock ?? Date.now(),
        keepsTrash: () => true,
        ready: () => true,
        ops: new Allowance(60),
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        failed: (error) => {
          throw error;
        },
        log: () => undefined,
      }),
      counts,
      appSeal,
      appKv,
      requests,
      lose: 0,
      clock: undefined,
      trashPeer: options.trash === true,
      docPeer: options.docTrash === true,
      bigPeer: options.big === true,
      older: [],
      woken: [],
      granted: false,
      listed: true,
      host,
      reach,
      desk: new FilesDesk(host),
      grant: async () => {
        const { id: _, ...frame } = person.session(keys.activationKey, { kind: "sub", scopes: [{ scope: "files", epoch: 1 }] });
        const granted = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
        if (!granted.ok) {
          throw new Error(`the sub-intent was refused: ${granted.code}`);
        }
        expect(await reach.register(granted.intent)).toMatchObject({ ok: true });
        sub = granted.intent;
        world.granted = true;
        world.desk.keysCame();
      },
      files: (key, owners = true, app) => world.desk.filesFor({ key, owners: () => owners, ...(app === undefined ? {} : { app }) }),
    };
    if (options.granted !== false) {
      await world.grant();
    }
    await use(world);
  });
}
