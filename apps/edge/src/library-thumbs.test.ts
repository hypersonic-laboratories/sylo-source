// The Library's stored thumbnails over real sealing and the test backend (client protocol, rules 1002 to 1009): a thumbnail a device puts is checked,
// sealed beside its item (a file's under `files` at the backend, a document's under `core` in this object's storage), listed by reference and read in
// batches under an allowance of its own; a new picture replaces the old and takes its blob away; it goes with the item; and none of it is in the clear.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { FileSave } from "@sylo/cli/context";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { MAX_PICTURE_ARTIFACT_BYTES } from "@sylo/protocol/client/artifacts";
import { ATTACH_LIMITS, type AttachmentRef } from "@sylo/protocol/client/attachments";
import type { FileRef } from "@sylo/protocol/client/files";
import { MAX_FRAME_BYTES, type ServerFrame } from "@sylo/protocol/client/frames";
import { type LibraryThumbPutFrame, MAX_THUMBS_GET, THUMB_MAX_BYTES, THUMB_PUTS_PER_MINUTE, THUMB_RENDERER_NEWEST } from "@sylo/protocol/client/library-thumbs";
import { describe, expect, it, vi } from "vitest";
import { ArtifactDesk } from "./artifacts.ts";
import { type AttachedHost, attachedItem, fileAttachments } from "./attached-files.ts";
import { AttachmentDesk } from "./attachments.ts";
import { BackendClient } from "./backend.ts";
import { sha256Text } from "./files/file-record.ts";
import { type AttachedFile, FilesDesk, type FilesDeskHost } from "./files/files-desk.ts";
import { drawId } from "./ids.ts";
import { LibraryThumbDesk } from "./library-thumbs.ts";
import { Allowance } from "./notes.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

const CANARY = "zanzibar-thumb-canary";
const encoder = new TextEncoder();
const DAY = Date.UTC(2026, 10, 3, 12);

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** A JPEG as far as its first bytes go, with the canary after them and filler to `size`: the checks read magic bytes and sizes, never pixels. */
function jpeg(size = 900): Uint8Array {
  const out = new Uint8Array(size);
  out.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  out.set(encoder.encode(CANARY), 12);
  for (let at = 12 + CANARY.length; at < size; at++) {
    out[at] = at % 251;
  }
  return out;
}

function webp(size = 700): Uint8Array {
  const out = new Uint8Array(size);
  out.set([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
  out.set(encoder.encode(CANARY), 16);
  return out;
}

function holds(haystack: Uint8Array, needle: Uint8Array): boolean {
  for (let at = 0; at + needle.length <= haystack.length; at++) {
    let same = true;
    for (let i = 0; same && i < needle.length; i++) {
      same = haystack[at + i] === needle[i];
    }
    if (same) {
      return true;
    }
  }
  return false;
}

function pdf(index: number): FileSave {
  return {
    bytes: encoder.encode(`%PDF-1.4 file number ${index}\n${"x".repeat(index)}`),
    name: `file ${index}.pdf`,
    media: "application/pdf",
    source: { kind: "device" },
  };
}

interface World {
  readonly person: TestPerson;
  readonly storage: DurableObjectStorage;
  readonly backend: TestBackend;
  readonly store: SealedStore;
  readonly files: FilesDesk;
  readonly documents: ArtifactDesk;
  readonly thumbs: LibraryThumbDesk;
  /** Frames sent to the asking connection, and those told to every connection, in order. */
  readonly sent: ServerFrame[];
  readonly told: ServerFrame[];
  readonly socket: WebSocket;
  readonly other: WebSocket;
  /** What the connection's grant allows: false stands for a browser whose grant names no `files`. */
  mayUse: boolean;
  /** True while no device has signed an intent naming `files`: the desk has a key but nothing to store under. */
  noIntent: boolean;
  /** What the attachments held by the object are, by id, for the desk to keep them once keys come. */
  attachments: Record<string, AttachedFile>;
  /** How many times the desk read an attachment's bytes, and the messages the object's transcript does not hold. */
  reads: number;
  unstored: Set<string>;
  /** True while the object's attachment store cannot be read (locked): the keyed reads of its real store throw, as without a key. */
  attachmentsLocked: boolean;
  /** True when the desk asks the object's real attachment store (`putReal`, `dropReal`), as the object does, and not `attachments`. */
  real: boolean;
  /** Keeps an attachment in the real store as the message `message`'s. */
  putReal(id: string, text: string, message: string): Promise<void>;
  /** The message went: its attachment goes in the same step (rule 555). */
  dropReal(id: string): Promise<void>;
  /** Makes the real store's record of `id` read as another attachment's, as damage may. */
  swapReal(id: string, other: string): void;
  /** What a restart of the object makes of the desk: a new one over the same rows. */
  restart(): FilesDesk;
  /** Gets the errors the desk reports, instead of throwing them. */
  failures: unknown[] | undefined;
  now: number;
  /** Holds the next call of the backend's `putBlob` or `changeset` until the returned function is called. */
  hold(call: "putBlob" | "changeset"): () => void;
  /** Runs after each blob the backend is asked to give. */
  afterGetBlob?: () => void;
  save(index: number): Promise<{ readonly id: string; readonly sha: string }>;
  write(title: string): Promise<ArtifactRef>;
  put(frame: Partial<LibraryThumbPutFrame> & Pick<LibraryThumbPutFrame, "item" | "of">): Promise<ServerFrame | undefined>;
  fileBlobs(): string[];
}

async function inWorld(use: (world: World) => Promise<void>, options: { readonly blobQuota?: number } = {}): Promise<void> {
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  const backend = new TestBackend(person);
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
      fetch: (input, init) => backend.handle(new Request(input, init)),
    });
    const reach = new SyloBackend(client, keys);
    expect(await reach.register(opened.intent)).toMatchObject({ ok: true });
    const store = new SealedStore(state.storage, keys);
    const { id: _, ...sub } = person.session(keys.activationKey, { kind: "sub", scopes: [{ scope: "files", epoch: 1 }] });
    const granted = await keys.openSession(bytes(sub.intent), bytes(sub.sealedKeys), async () => person.heads);
    if (!granted.ok) {
      throw new Error(`the sub-intent was refused: ${granted.code}`);
    }
    expect(await reach.register(granted.intent)).toMatchObject({ ok: true });
    const intent: LiveIntent = granted.intent;
    const sent: ServerFrame[] = [];
    const told: ServerFrame[] = [];
    const socket = {} as WebSocket;
    const other = {} as WebSocket;
    const world = {
      mayUse: true,
      noIntent: false,
      attachments: {},
      reads: 0,
      unstored: new Set<string>(),
      attachmentsLocked: false,
      real: false,
      failures: undefined,
      now: DAY,
    } as World & {
      mayUse: boolean;
      now: number;
    };
    // The object's own attachment desk over its real sealed store, which answers a keyed read with `SealedStoreLocked` while there is no key and answers `held` always.
    const keyed = new Proxy(store.attachments, {
      get: (target, prop) => {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== "function" || prop === "held") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (...args: unknown[]) => (world.attachmentsLocked ? Promise.reject(new SealedStoreLocked()) : value.apply(target, args));
      },
    });
    const attachmentDesk = new AttachmentDesk({
      store: keyed,
      now: () => world.now,
      ready: () => true,
      images: undefined,
      room: ATTACH_LIMITS.perPersonBytes,
      spend: { allows: () => true, record: () => undefined },
      sendTo: () => undefined,
      rekey: () => undefined,
      failed: () => undefined,
      later: () => undefined,
      log: () => undefined,
    });
    const gates: { putBlob?: Promise<void> | undefined; changeset?: Promise<void> | undefined } = {};
    const gate = async (call: "putBlob" | "changeset"): Promise<void> => {
      const gated = gates[call];
      if (gated !== undefined) {
        gates[call] = undefined;
        await gated;
      }
    };
    world.hold = (call) => {
      let release: () => void = () => undefined;
      gates[call] = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    };
    const fileHost: FilesDeskHost = {
      rows: store.files,
      keys,
      backend: {
        putBlob: async (live, id, envelope) => {
          await gate("putBlob");
          return reach.putBlob(live, id, envelope);
        },
        getBlob: async (live, id) => {
          const answer = await reach.getBlob(live, id);
          world.afterGetBlob?.();
          return answer;
        },
        deleteBlob: (live, id, idem) => reach.deleteBlob(live, id, idem),
        changeset: async (live, body) => {
          await gate("changeset");
          return reach.changeset(live, body);
        },
        usage: (live) => reach.usage(live),
      },
      intent: async () => (world.noIntent ? undefined : intent),
      attached: async (att) => {
        world.reads += 1;
        if (world.real) {
          const parts = await attachmentDesk.parts(att);
          return parts === undefined ? undefined : attachedItem(parts.ref, parts);
        }
        if (world.attachmentsLocked) {
          throw new Error("locked");
        }
        return world.attachments[att];
      },
      present: async (att) => (world.real ? attachmentDesk.present(att) : att in world.attachments),
      heldIds: async () => (world.real ? attachmentDesk.heldIds() : Object.keys(world.attachments)),
      shapeOf: async (att) => {
        if (world.real) {
          return attachmentDesk.shapeOf(att);
        }
        if (world.attachmentsLocked) {
          throw new Error("locked");
        }
        const item = world.attachments[att];
        return item === undefined ? undefined : { kind: item.media === "image/webp" ? "image" : "file", size: item.bytes.length };
      },
      messageStored: async (message) => !world.unstored.has(message),
      listed: () => true,
      mayRead: () => world.mayUse,
      anyIntent: async () => opened.intent,
      localBytes: () => store.files.localBytes(),
      now: () => world.now,
      ops: new Allowance(100),
      broadcast: (frame) => told.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      failed: (error) => {
        if (world.failures === undefined) {
          throw error;
        }
        world.failures.push(error);
      },
      log: () => undefined,
    };
    const files = new FilesDesk(fileHost);
    // As the object does: the documents, pictures and their thumbnails ask the Drive's one room question.
    store.bindDriveRoom((total, counted) => files.growthRoom(total, counted));
    const documents = new ArtifactDesk({
      store: store.artifacts,
      thumbs: store.artifactThumbs,
      now: () => world.now,
      ready: () => true,
      ops: new Allowance(100),
      broadcast: (frame) => told.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    });
    const logged: string[] = [];
    const thumbs = new LibraryThumbDesk({
      files,
      documents,
      mayUse: () => world.mayUse,
      now: () => world.now,
      sendTo: (_socket, frame) => sent.push(frame),
      failed: (error) => {
        throw error;
      },
      log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields)}`),
    });
    Object.assign(world, {
      putReal: async (id: string, text: string, message: string) => {
        const main = encoder.encode(text);
        await store.attachments.put({ ref: { id, kind: "file", name: `${id}.svg`, mime: "text/plain", size: main.length }, main, text, at: DAY });
        await store.attachments.claim([id], message);
      },
      dropReal: async (id: string) => {
        await store.attachments.remove([id]);
      },
      swapReal: (id: string, second: string) => {
        const { sql } = state.storage;
        const one = sql.exec("SELECT record, sealed FROM attachments WHERE id = ?", id).one();
        const two = sql.exec("SELECT record, sealed FROM attachments WHERE id = ?", second).one();
        sql.exec("UPDATE attachments SET record = 'swap-free' WHERE id = ?", id);
        sql.exec("UPDATE attachments SET record = ?, sealed = ? WHERE id = ?", one.record, one.sealed, second);
        sql.exec("UPDATE attachments SET record = ?, sealed = ? WHERE id = ?", two.record, two.sealed, id);
      },
      restart: () => new FilesDesk(fileHost),
      person,
      storage: state.storage,
      backend,
      store,
      files,
      documents,
      thumbs,
      sent,
      told,
      socket,
      other,
      save: async (index: number) => {
        const saved = await files.filesFor({ key: `turn:${index}`, owners: () => true }).save(pdf(index));
        if (!saved.ok) {
          throw new Error(`not saved: ${saved.why}`);
        }
        return { id: saved.entry.id, sha: sha256Text(saved.entry.sha256) };
      },
      write: (title: string) => store.artifacts.create({ id: drawId(), title, text: `# ${title}\nA line of words.`, state: "ready", now: DAY, outside: false }),
      put: async (frame: Partial<LibraryThumbPutFrame> & Pick<LibraryThumbPutFrame, "item" | "of">) => {
        sent.length = 0;
        await thumbs.put(socket, {
          type: "library_thumb_put",
          opId: "op-1",
          r: 1,
          w: 256,
          h: 192,
          mime: "image/jpeg",
          data: encodeBase64url(jpeg()),
          ...frame,
        });
        return sent.at(-1);
      },
      fileBlobs: () => [...backend.blobs].filter(([, blob]) => blob.scope === "files").map(([key]) => key),
    });
    if (options.blobQuota !== undefined) {
      backend.blobQuota = options.blobQuota;
    }
    await use(world);
  });
}

/** Lets everything that is ready to run, run: what a held call waits behind has then been reached. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

const done = { type: "library_thumb_result", opId: "op-1", outcome: "done" } as const;
const refused = (code: string) => ({ type: "library_thumb_result", opId: "op-1", outcome: "refused", code });

/** The `file` frames told to every connection, last first. */
function filesTold(world: World): Extract<ServerFrame, { type: "file" }>[] {
  return world.told.flatMap((frame) => (frame.type === "file" ? [frame] : [])).reverse();
}

describe("a file's thumbnail", { timeout: 60_000 }, () => {
  it("is put, listed by reference and told to every connection, and read back whole", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(1);
      const before = world.fileBlobs().length;
      const data = jpeg(1200);
      expect(await world.put({ item: { kind: "file", id }, of: sha, r: 3, data: encodeBase64url(data) })).toEqual(done);
      expect(world.fileBlobs()).toHaveLength(before + 1);
      expect(filesTold(world)[0]?.file).toMatchObject({ id, thumb: { of: sha, r: 3, kind: "image", size: 1200 } });
      await world.files.list(world.socket, { type: "files_list", requestId: "l-1" });
      const page = world.sent.at(-1);
      expect(page?.type === "files_page" ? page.files[0]?.thumb : page).toEqual({ of: sha, r: 3, kind: "image", size: 1200 });
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items: [{ kind: "file", id }] });
      expect(world.sent).toEqual([
        { type: "library_thumb", requestId: "q-1", item: { kind: "file", id }, of: sha, r: 3, mime: "image/jpeg", data: encodeBase64url(data) },
      ]);
    });
  });

  it("keeps a video's length with the thumbnail and tells it in the reference", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(1);
      expect(await world.put({ item: { kind: "file", id }, of: sha, r: 3, data: encodeBase64url(jpeg(900)), ms: 83_000 })).toEqual(done);
      expect(filesTold(world)[0]?.file.thumb).toEqual({ of: sha, r: 3, kind: "image", size: 900, ms: 83_000 });
      await world.files.list(world.socket, { type: "files_list", requestId: "l-2" });
      const page = world.sent.at(-1);
      expect(page?.type === "files_page" ? page.files[0]?.thumb?.ms : page).toBe(83_000);
    });
  });

  it("refuses a thumbnail made of other contents as stale, and one for no such file as not_found, and keeps nothing", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(2);
      const blobs = world.fileBlobs().length;
      expect(await world.put({ item: { kind: "file", id }, of: "B".repeat(43) })).toEqual(refused("stale"));
      expect(await world.put({ item: { kind: "file", id: `f${"Z".repeat(21)}` }, of: sha })).toEqual(refused("not_found"));
      expect(world.fileBlobs()).toHaveLength(blobs);
      expect(filesTold(world).every((frame) => frame.file.thumb === undefined)).toBe(true);
    });
  });

  it("refuses a PNG, a page, an SVG, a JPEG under a PNG's name, a WebP under a JPEG's and one byte over 49152 as invalid", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(3);
      const held = world.fileBlobs().length;
      const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
      const big = jpeg(THUMB_MAX_BYTES + 1);
      const cases: [string, Partial<LibraryThumbPutFrame>][] = [
        ["png", { mime: "image/jpeg", data: encodeBase64url(png) }],
        ["png as webp", { mime: "image/webp", data: encodeBase64url(png) }],
        ["html", { mime: "image/jpeg", data: encodeBase64url(encoder.encode("<html><p>hello</p></html>")) }],
        ["svg", { mime: "image/webp", data: encodeBase64url(encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')) }],
        ["a jpeg named webp", { mime: "image/webp", data: encodeBase64url(jpeg()) }],
        ["a webp named jpeg", { mime: "image/jpeg", data: encodeBase64url(webp()) }],
        ["49153 bytes", { mime: "image/jpeg", data: encodeBase64url(big) }],
        ["a side of 513", { w: 513 }],
        ["a side of 0", { h: 0 }],
        ["text named jpeg", { mime: "text/plain", data: encodeBase64url(jpeg()) }],
      ];
      for (const [label, over] of cases) {
        expect(await world.put({ item: { kind: "file", id }, of: sha, ...over }), label).toEqual(refused("invalid"));
      }
      expect(world.fileBlobs().length).toBe(held);
      expect(filesTold(world).every((frame) => frame.file.thumb === undefined)).toBe(true);
      // 49152 bytes exactly is taken.
      expect(await world.put({ item: { kind: "file", id }, of: sha, data: encodeBase64url(jpeg(THUMB_MAX_BYTES)) })).toEqual(done);
    });
  });

  it("takes a WebP, and a text of well-formed UTF-8 up to 700 code points, and refuses text over it or with a NUL", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(4);
      expect(await world.put({ item: { kind: "file", id }, of: sha, r: 1, mime: "image/webp", data: encodeBase64url(webp()) })).toEqual(done);
      const text = (value: string | Uint8Array, r: number) => ({
        item: { kind: "file", id } as const,
        of: sha,
        r,
        w: 1,
        h: 1,
        mime: "text/plain" as const,
        data: encodeBase64url(typeof value === "string" ? encoder.encode(value) : value),
      });
      expect(await world.put(text("\u{1F994}".repeat(701), 2))).toEqual(refused("invalid"));
      expect(await world.put(text("a\0b", 2))).toEqual(refused("invalid"));
      expect(await world.put(text(Uint8Array.of(0x61, 0xff), 2))).toEqual(refused("invalid"));
      expect(await world.put(text("A heading\nand a\tline", 2))).toEqual(done);
      expect(filesTold(world)[0]?.file.thumb).toEqual({ of: sha, r: 2, kind: "text", size: encoder.encode("A heading\nand a\tline").length });
      expect(await world.put(text("\u{1F994}".repeat(700), 3))).toEqual(done);
    });
  });

  it("changes nothing for a thumbnail no newer than the one held, and replaces it, taking the old blob away, for a higher renderer", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(5);
      const item = { kind: "file", id } as const;
      expect(await world.put({ item, of: sha, r: 2, data: encodeBase64url(jpeg(800)) })).toEqual(done);
      const held = world.fileBlobs();
      const tellings = world.told.length;
      const version = world.backend.recordsOf(world.person).find((record) => record.id === id)?.version;
      // The same renderer again, and an older one: done, and nothing is written, kept or told.
      expect(await world.put({ item, of: sha, r: 2, data: encodeBase64url(jpeg(1500)) })).toEqual(done);
      expect(await world.put({ item, of: sha, r: 1, data: encodeBase64url(jpeg(1600)) })).toEqual(done);
      expect(world.fileBlobs()).toEqual(held);
      expect(world.told).toHaveLength(tellings);
      expect(world.backend.recordsOf(world.person).find((record) => record.id === id)?.version).toBe(version);
      // A higher one replaces it: one blob in, one blob out.
      expect(await world.put({ item, of: sha, r: 3, data: encodeBase64url(jpeg(1700)) })).toEqual(done);
      const now = world.fileBlobs();
      expect(now).toHaveLength(held.length);
      expect(now.filter((key) => !held.includes(key))).toHaveLength(1);
      expect(filesTold(world)[0]?.file.thumb).toEqual({ of: sha, r: 3, kind: "image", size: 1700 });
      expect(world.backend.recordsOf(world.person).find((record) => record.id === id)?.version).toBe((version ?? 0) + 1);
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items: [{ kind: "file", id }] });
      expect(world.sent[0]).toMatchObject({ type: "library_thumb", of: sha, r: 3 });
    });
  });

  it("leaves a thumbnail made of old contents held, answers it with its own of, and lets a thumbnail of the new contents replace it", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(6);
      const item = { kind: "file", id } as const;
      expect(await world.put({ item, of: sha, r: 9 })).toEqual(done);
      // A rename writes a new version of the record: the thumbnail stays on it, and still names what it was made of.
      await world.files.filesFor({ key: "turn:1", owners: () => true }).move(id, { name: "renamed.pdf" });
      expect(filesTold(world)[0]?.file).toMatchObject({ name: "renamed.pdf", thumb: { of: sha, r: 9 } });
    });
  });

  it("leaves no blob and no file frame when the file is deleted while its thumbnail uploads", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(20);
      const release = world.hold("putBlob");
      const putting = world.put({ item: { kind: "file", id }, of: sha });
      await settle();
      await world.files.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      release();
      expect(await putting).toEqual(refused("not_found"));
      expect(world.fileBlobs()).toEqual([]);
      expect(world.told.slice(world.told.findIndex((frame) => frame.type === "file_gone")).some((frame) => frame.type === "file")).toBe(false);
    });
  });

  it("deletes the thumbnail a put names while the file's delete is under way", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(21);
      const release = world.hold("changeset");
      const deleting = world.files.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      await settle();
      expect(await world.put({ item: { kind: "file", id }, of: sha })).toEqual(done);
      release();
      await deleting;
      expect(world.fileBlobs()).toEqual([]);
      expect(world.told.at(-1)).toMatchObject({ type: "file_gone", id });
    });
  });

  it("answers not_found, deleting its blob and telling nobody, when the file went while the record was sent", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(22);
      const release = world.hold("changeset");
      const putting = world.put({ item: { kind: "file", id }, of: sha });
      await settle();
      await world.files.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      release();
      expect(await putting).toEqual(refused("not_found"));
      expect(world.fileBlobs()).toEqual([]);
      expect(world.told.slice(world.told.findIndex((frame) => frame.type === "file_gone")).some((frame) => frame.type === "file")).toBe(false);
    });
  });

  it("refuses a renderer above the newest as invalid, so no device can pin one no other can replace", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(23);
      const item = { kind: "file", id } as const;
      expect(await world.put({ item, of: sha, r: THUMB_RENDERER_NEWEST + 1 })).toEqual(refused("invalid"));
      expect(await world.put({ item, of: sha, r: 255 })).toEqual(refused("invalid"));
      expect(await world.put({ item, of: sha, r: THUMB_RENDERER_NEWEST })).toEqual(done);
    });
  });

  it("counts a put against the minute before it reads the picture: refused ones spend it too", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(24);
      const item = { kind: "file", id } as const;
      const png = encodeBase64url(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));
      for (let at = 0; at < THUMB_PUTS_PER_MINUTE; at++) {
        expect(await world.put({ item, of: sha, data: png })).toEqual(refused("invalid"));
      }
      expect(await world.put({ item, of: sha })).toEqual(refused("busy"));
    });
  });

  it("answers none for a thumbnail whose blob the backend no longer holds", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(25);
      const before = world.fileBlobs();
      expect(await world.put({ item: { kind: "file", id }, of: sha })).toEqual(done);
      for (const key of world.fileBlobs().filter((blob) => !before.includes(blob))) {
        world.backend.blobs.delete(key);
      }
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items: [{ kind: "file", id }] });
      expect(world.sent).toEqual([{ type: "library_thumb", requestId: "q-1", item: { kind: "file", id }, code: "none" }]);
    });
  });

  it("stops reading when the grant ends partway through a batch: the rest are no_keys and the backend is asked no more", async () => {
    await inWorld(async (world) => {
      const items: { kind: "file"; id: string }[] = [];
      for (let at = 0; at < 12; at++) {
        const { id, sha } = await world.save(30 + at);
        expect(await world.put({ item: { kind: "file", id }, of: sha })).toEqual(done);
        items.push({ kind: "file", id });
      }
      let asked = 0;
      world.afterGetBlob = () => {
        asked += 1;
        world.mayUse = false;
      };
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items });
      expect(world.sent).toHaveLength(12);
      expect(world.sent.slice(6).every((frame) => frame.type === "library_thumb" && frame.code === "no_keys")).toBe(true);
      expect(asked).toBeLessThanOrEqual(6);
    });
  });

  it("deletes the thumbnail with the file", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(7);
      expect(await world.put({ item: { kind: "file", id }, of: sha })).toEqual(done);
      expect(world.fileBlobs().length).toBe(2);
      await world.files.remove(world.socket, { type: "file_delete", opId: "d-1", id });
      expect(world.fileBlobs()).toEqual([]);
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items: [{ kind: "file", id }] });
      expect(world.sent).toEqual([{ type: "library_thumb", requestId: "q-1", item: { kind: "file", id }, code: "none" }]);
    });
  });

  it("is sealed: the blob at the backend and the object's storage hold neither the picture's bytes nor what is inside them", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(8);
      const data = jpeg(2000);
      expect(await world.put({ item: { kind: "file", id }, of: sha, data: encodeBase64url(data) })).toEqual(done);
      const marker = data.slice(0, 12 + CANARY.length);
      for (const blob of world.backend.blobs.values()) {
        expect(holds(blob.envelope, marker)).toBe(false);
        expect(holds(blob.envelope, encoder.encode(CANARY))).toBe(false);
      }
      for (const row of world.store.files.all()) {
        expect(holds(row.sealed, encoder.encode(CANARY))).toBe(false);
        expect(holds(row.sealed, encoder.encode("image/jpeg"))).toBe(false);
      }
      for (const record of world.backend.recordsOf(world.person)) {
        expect(holds(record.envelope, encoder.encode(sha))).toBe(false);
      }
      expect(world.backend.blobs.size).toBeGreaterThan(1);
    });
  });

  it("is refused to a connection whose grant names no files, for a put and a read, and nothing is stored", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(9);
      world.mayUse = false;
      const blobs = world.fileBlobs();
      expect(await world.put({ item: { kind: "file", id }, of: sha })).toEqual(refused("no_keys"));
      expect(world.fileBlobs()).toEqual(blobs);
      world.sent.length = 0;
      await world.thumbs.get(world.socket, {
        type: "library_thumbs_get",
        requestId: "q-1",
        items: [
          { kind: "file", id },
          { kind: "document", id: drawId() },
        ],
      });
      expect(world.sent).toEqual([
        { type: "library_thumb", requestId: "q-1", item: { kind: "file", id }, code: "no_keys" },
        expect.objectContaining({ type: "library_thumb", code: "no_keys" }),
      ]);
    });
  });

  it("answers busy, storing nothing, when the person's storage is full", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(10);
      const used = [...world.backend.blobs.values()].reduce((sum, blob) => sum + blob.envelope.length, 0);
      world.backend.blobQuota = used + 100;
      expect(await world.put({ item: { kind: "file", id }, of: sha })).toEqual(refused("busy"));
      expect(world.fileBlobs().length).toBe(1);
      expect(filesTold(world).every((frame) => frame.file.thumb === undefined)).toBe(true);
    });
  });

  it("limits a connection's puts to a minute's few, and the next minute takes more", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(11);
      const item = { kind: "file", id } as const;
      let busy = 0;
      for (let at = 0; at < 80; at++) {
        const answer = await world.put({ item, of: sha, r: 1 });
        busy += answer?.type === "library_thumb_result" && answer.code === "busy" ? 1 : 0;
      }
      expect(busy).toBeGreaterThan(0);
      world.now += 61_000;
      expect(await world.put({ item, of: sha, r: 2 })).toEqual(done);
    });
  });
});

describe("a document's thumbnail", { timeout: 60_000 }, () => {
  it("is put against the document's version, listed by reference in the ref, and read back", async () => {
    await inWorld(async (world) => {
      const doc = await world.write("Weekly report");
      const item = { kind: "document", id: doc.id } as const;
      expect(doc.thumb).toBeUndefined();
      const data = jpeg(1000);
      expect(await world.put({ item, of: "1", r: 2, data: encodeBase64url(data) })).toEqual(done);
      expect(world.told.at(-1)).toMatchObject({ type: "artifact", artifact: { id: doc.id, thumb: { of: "1", r: 2, kind: "image", size: 1000 } } });
      await world.documents.list(world.socket, { type: "artifacts_list", requestId: "l-1" });
      const page = world.sent.at(-1);
      expect(page?.type === "artifacts_page" ? page.artifacts[0]?.thumb : page).toEqual({ of: "1", r: 2, kind: "image", size: 1000 });
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items: [item] });
      expect(world.sent).toEqual([{ type: "library_thumb", requestId: "q-1", item, of: "1", r: 2, mime: "image/jpeg", data: encodeBase64url(data) }]);
    });
  });

  it("refuses another version as stale, an unknown document as not_found, a bad picture as invalid", async () => {
    await inWorld(async (world) => {
      const doc = await world.write("Weekly report");
      const item = { kind: "document", id: doc.id } as const;
      expect(await world.put({ item, of: "2" })).toEqual(refused("stale"));
      expect(await world.put({ item: { kind: "document", id: drawId() }, of: "1" })).toEqual(refused("not_found"));
      expect(await world.put({ item, of: "1", mime: "image/webp" })).toEqual(refused("invalid"));
      expect((await world.store.artifacts.refs([doc.id]))[0]?.thumb).toBeUndefined();
    });
  });

  it("changes nothing for a thumbnail no newer, and replaces the one held for a higher renderer", async () => {
    await inWorld(async (world) => {
      const doc = await world.write("Weekly report");
      const item = { kind: "document", id: doc.id } as const;
      expect(await world.put({ item, of: "1", r: 2, data: encodeBase64url(jpeg(800)) })).toEqual(done);
      const tellings = world.told.length;
      expect(await world.put({ item, of: "1", r: 2, data: encodeBase64url(jpeg(900)) })).toEqual(done);
      expect(await world.put({ item, of: "1", r: 1, data: encodeBase64url(jpeg(950)) })).toEqual(done);
      expect(world.told).toHaveLength(tellings);
      expect((await world.store.artifacts.refs([doc.id]))[0]?.thumb).toEqual({ of: "1", r: 2, kind: "image", size: 800 });
      expect(await world.put({ item, of: "1", r: 3, data: encodeBase64url(jpeg(1100)) })).toEqual(done);
      expect((await world.store.artifacts.refs([doc.id]))[0]?.thumb).toEqual({ of: "1", r: 3, kind: "image", size: 1100 });
      expect(world.store.files.localBytes()).toBeGreaterThanOrEqual(1100);
    });
  });

  it("is kept when the document gets a new version, with an `of` that no longer matches, until a thumbnail of the new version replaces it", async () => {
    await inWorld(async (world) => {
      const doc = await world.write("Weekly report");
      const item = { kind: "document", id: doc.id } as const;
      expect(await world.put({ item, of: "1", r: 1 })).toEqual(done);
      const revised = await world.store.artifacts.revise(doc.id, { text: "# Weekly report\nChanged." }, 1, DAY + 1);
      expect(revised).toMatchObject({ version: 2, thumb: { of: "1", r: 1 } });
      expect(await world.put({ item, of: "1", r: 2 })).toEqual(refused("stale"));
      expect(await world.put({ item, of: "2", r: 1 })).toEqual(done);
      expect((await world.store.artifacts.refs([doc.id]))[0]?.thumb).toMatchObject({ of: "2", r: 1 });
    });
  });

  it("goes with the document when it is deleted", async () => {
    await inWorld(async (world) => {
      const doc = await world.write("Weekly report");
      const item = { kind: "document", id: doc.id } as const;
      expect(await world.put({ item, of: "1" })).toEqual(done);
      expect(world.store.files.localBytes()).toBeGreaterThan(0);
      const before = world.store.files.localBytes();
      await world.documents.op(world.socket, { type: "artifact_delete", opId: "d-1", id: doc.id });
      expect(world.store.files.localBytes()).toBeLessThan(before);
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items: [item] });
      expect(world.sent).toEqual([{ type: "library_thumb", requestId: "q-1", item, code: "none" }]);
    });
  });

  it("is sealed under core in this object's storage: no picture byte and no canary in any table", async () => {
    await inWorld(async (world) => {
      const doc = await world.write("Weekly report");
      const data = jpeg(1500);
      expect(await world.put({ item: { kind: "document", id: doc.id }, of: "1", data: encodeBase64url(data) })).toEqual(done);
      const seen = world.storage.sql
        .exec("SELECT sealed FROM artifact_thumbs")
        .toArray()
        .map((row) => new Uint8Array(row.sealed as ArrayBuffer));
      expect(seen.length).toBe(1);
      for (const sealed of seen) {
        expect(holds(sealed, encoder.encode(CANARY))).toBe(false);
        expect(holds(sealed, data.slice(0, 12 + CANARY.length))).toBe(false);
      }
    });
  });

  it("takes a text thumbnail and answers it as text", async () => {
    await inWorld(async (world) => {
      const doc = await world.write("Notes");
      const item = { kind: "document", id: doc.id } as const;
      expect(await world.put({ item, of: "1", w: 1, h: 1, mime: "text/plain", data: encodeBase64url(encoder.encode("Notes\nA line.")) })).toEqual(done);
      expect((await world.store.artifacts.refs([doc.id]))[0]?.thumb).toEqual({ of: "1", r: 1, kind: "text", size: 13 });
    });
  });
});

describe("the Drive's one room question", { timeout: 60_000 }, () => {
  // `room.one-question`: a document, a picture's room, a document's thumbnail and a file's thumbnail all ask `FilesDesk.growthRoom`, the question the Drive's bar is read from.
  // A test limit a little over what the Drive holds leaves a few hundred bytes of room; a larger limit stands for an account whose balance pays past the plan.
  it("room.one-question: a full Drive refuses a document, a picture's room and both thumbnails, and the same asks succeed where the told room is larger", async () => {
    await inWorld(async (world) => {
      const small = await world.write("Small");
      const { id, sha } = await world.save(20);
      const account = encodeBase64url(world.person.account);
      const setLimit = async (size: number): Promise<void> => {
        world.backend.rooms.set(account, { extra: 0, testLimit: size, docs: false });
        world.now += 11_000;
      };
      const held = (await world.files.driveUsage()).used;
      await setLimit(held + 300);
      // A document that does not fit is refused as full, one that does is kept.
      await expect(
        world.store.artifacts.create({ id: drawId(), title: "Big", text: "a".repeat(2000), state: "ready", now: DAY, outside: false }),
      ).rejects.toMatchObject({
        code: "full",
      });
      await expect(
        world.store.artifacts.create({ id: drawId(), title: "Fits", text: "small", state: "ready", now: DAY, outside: false }),
      ).resolves.toMatchObject({ version: 1 });
      // A revision asks for what it adds only.
      await expect(world.store.artifacts.revise(small.id, { text: "b".repeat(2000) }, 1, DAY + 1)).rejects.toMatchObject({ code: "full" });
      // A picture is asked at its largest before it is made and paid.
      expect(await world.store.artifacts.room(MAX_PICTURE_ARTIFACT_BYTES, 1)).toBe(false);
      // Both thumbnails are put back as `busy`, storing nothing.
      expect(await world.put({ item: { kind: "document", id: small.id }, of: "1", data: encodeBase64url(jpeg(2000)) })).toEqual(refused("busy"));
      expect((await world.store.artifacts.refs([small.id]))[0]?.thumb).toBeUndefined();
      expect(await world.put({ item: { kind: "file", id }, of: sha, data: encodeBase64url(jpeg(2000)) })).toEqual(refused("busy"));
      expect(world.fileBlobs().length).toBe(1);
      // The same asks where the balance carries the room.
      await setLimit(held + 10_000_000);
      await expect(
        world.store.artifacts.create({ id: drawId(), title: "Big", text: "a".repeat(2000), state: "ready", now: DAY, outside: false }),
      ).resolves.toMatchObject({ version: 1 });
      await expect(world.store.artifacts.revise(small.id, { text: "b".repeat(2000) }, 1, DAY + 1)).resolves.toMatchObject({ version: 2 });
      expect(await world.store.artifacts.room(MAX_PICTURE_ARTIFACT_BYTES, 1)).toBe(true);
      expect(await world.put({ item: { kind: "document", id: small.id }, of: "2", data: encodeBase64url(jpeg(2000)) })).toEqual(done);
      expect(await world.put({ item: { kind: "file", id }, of: sha, data: encodeBase64url(jpeg(2000)) })).toEqual(done);
    });
  });
});

describe("reading thumbnails in batches", { timeout: 120_000 }, () => {
  it("answers 24 items in the order asked, one frame each, with a missing one as none; and 30 file_get still pass in the same minute", async () => {
    await inWorld(async (world) => {
      const items: { kind: "file" | "document"; id: string }[] = [];
      const sizes: number[] = [];
      for (let at = 0; at < 20; at++) {
        const { id, sha } = await world.save(at + 1);
        sizes.push(300 + at);
        expect(await world.put({ item: { kind: "file", id }, of: sha, data: encodeBase64url(jpeg(300 + at)) })).toEqual(done);
        items.push({ kind: "file", id });
      }
      const doc = await world.write("Weekly report");
      expect(await world.put({ item: { kind: "document", id: doc.id }, of: "1", data: encodeBase64url(jpeg(777)) })).toEqual(done);
      items.splice(3, 0, { kind: "document", id: doc.id });
      sizes.splice(3, 0, 777);
      items.push({ kind: "file", id: `f${"Y".repeat(21)}` }, { kind: "document", id: drawId() }, { kind: "file", id: items[0]?.id ?? "" });
      expect(items.length).toBe(MAX_THUMBS_GET);
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-24", items: items.slice(0, MAX_THUMBS_GET) });
      const answers = world.sent.flatMap((frame) => (frame.type === "library_thumb" ? [frame] : []));
      expect(answers.map((answer) => answer.item)).toEqual(items.slice(0, MAX_THUMBS_GET));
      expect(answers.map((answer) => (answer.data === undefined ? answer.code : bytes(answer.data).length))).toEqual([...sizes, "none", "none", sizes[0]]);
      for (const answer of answers) {
        expect(new TextEncoder().encode(JSON.stringify(answer)).length).toBeLessThan(MAX_FRAME_BYTES);
      }
      // The reads of the same minute: a hundred file_get all pass, as if no thumbnail had been read.
      const { id } = await world.save(99);
      world.sent.length = 0;
      for (let at = 0; at < 100; at++) {
        await world.files.get(world.socket, { type: "file_get", requestId: `g-${at}`, id });
      }
      const bodies = world.sent.flatMap((frame) => (frame.type === "file_body" ? [frame] : []));
      expect(bodies).toHaveLength(100);
      expect(bodies.every((body) => body.code === undefined)).toBe(true);
    });
  });

  it("does not count thumbnails: far past the old 120 a minute, every item is read and none answered busy", async () => {
    await inWorld(async (world) => {
      const { id, sha } = await world.save(1);
      expect(await world.put({ item: { kind: "file", id }, of: sha })).toEqual(done);
      const twenty = (requestId: string) => ({
        type: "library_thumbs_get" as const,
        requestId,
        items: Array.from({ length: 20 }, (_, at) => ({ kind: "file" as const, id: `f${String(at).padStart(21, "A")}` })),
      });
      for (let at = 0; at < 30; at++) {
        world.sent.length = 0;
        await world.thumbs.get(world.socket, twenty(`t-${at}`));
        expect(world.sent.every((frame) => frame.type === "library_thumb" && frame.code === "none")).toBe(true);
      }
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q", items: [{ kind: "file", id }] });
      expect(world.sent[0]).toMatchObject({ type: "library_thumb", of: sha });
    });
  });
});

// A message's attachments kept in the Library (client protocol, rule 1010).

/** A still WebP that says it is `w` by `h`: a VP8X header and a short image chunk, enough for the checks, which read the first bytes and the canvas. */
function stillPicture(w: number, h: number, fill = 0): Uint8Array {
  const out = new Uint8Array(12 + 18 + 12);
  out.set([0x52, 0x49, 0x46, 0x46, out.length - 8, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  out.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0, (w - 1) & 0xff, ((w - 1) >> 8) & 0xff, 0, (h - 1) & 0xff, ((h - 1) >> 8) & 0xff, 0], 12);
  out.set([0x56, 0x50, 0x38, 0x4c, 4, 0, 0, 0, 0x2f, fill, fill, fill], 30);
  return out;
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/><!-- ${CANARY} --></svg>`;
const CSV = `name,amount\n${CANARY},12\nrent,900\n`;

function attached(over: Partial<AttachedFile> = {}): AttachedFile {
  return { bytes: encoder.encode(SVG), name: "logo.svg", media: "text/plain", words: SVG, ...over };
}

/** The person's files as a device lists them, newest first. */
async function listing(world: World): Promise<FileRef[]> {
  world.sent.length = 0;
  await world.files.list(world.socket, { type: "files_list", requestId: "l-1" });
  const page = world.sent.at(-1);
  if (page?.type !== "files_page") {
    throw new Error("no page");
  }
  return page.files;
}

/** Every blob of the backend and every cell of the sealed tables of the object, as text. */
function storedTexts(world: {
  backend: { blobs: Map<string, { envelope: Uint8Array }> };
  storage: { sql: { exec(query: string): Iterable<Record<string, unknown>> } };
}): string[] {
  const decoder = new TextDecoder();
  const texts: string[] = [];
  for (const blob of world.backend.blobs.values()) {
    texts.push(decoder.decode(blob.envelope));
  }
  for (const table of SEALED_TABLES) {
    for (const row of world.storage.sql.exec(`SELECT * FROM ${table}`)) {
      for (const value of Object.values(row)) {
        texts.push(value instanceof ArrayBuffer ? decoder.decode(value) : String(value));
      }
    }
  }
  return texts;
}

describe("an attachment kept in the Library", { timeout: 60_000 }, () => {
  it("is a Files record with source attachment: an SVG, a CSV and a picture are three, the picture drawn from its own preview", async () => {
    await inWorld(async (world) => {
      const svg = await world.files.keepAttached(attached());
      const csv = await world.files.keepAttached({ bytes: encoder.encode(CSV), name: "budget.csv", media: "text/plain", words: CSV });
      const png = await world.files.keepAttached({
        bytes: stillPicture(1568, 1176),
        name: "beach.webp",
        media: "image/webp",
        preview: { bytes: stillPicture(256, 192, 1), w: 256, h: 192 },
      });
      expect([svg?.kept, csv?.kept, png?.kept]).toEqual([true, true, true]);
      expect(new Set([svg?.id, csv?.id, png?.id]).size).toBe(3);
      // every file is kept at the same instant here, so the list's order is the ids': read them by name
      const files = (await listing(world)).sort((a, b) => a.name.localeCompare(b.name));
      expect(files.map((file) => [file.name, file.media, file.source, file.words])).toEqual([
        ["beach.webp", "image/webp", { kind: "attachment" }, false],
        ["budget.csv", "text/plain", { kind: "attachment" }, true],
        ["logo.svg", "text/plain", { kind: "attachment" }, true],
      ]);
      // the picture's own preview is its thumbnail, at the oldest renderer, for a device that has the renderer to replace; the other two have none yet
      expect(files.map((file) => file.thumb)).toEqual([
        { of: files[0]?.sha256, r: 1, kind: "image", size: stillPicture(256, 192, 1).length },
        undefined,
        undefined,
      ]);
      world.sent.length = 0;
      await world.thumbs.get(world.socket, { type: "library_thumbs_get", requestId: "q-1", items: [{ kind: "file", id: png?.id ?? "" }] });
      expect(world.sent).toEqual([
        {
          type: "library_thumb",
          requestId: "q-1",
          item: { kind: "file", id: png?.id },
          of: files[0]?.sha256,
          r: 1,
          mime: "image/webp",
          data: encodeBase64url(stillPicture(256, 192, 1)),
        },
      ]);
    });
  });

  it("is kept once whatever the number of times the same bytes are sent, and the second answer names the first file", async () => {
    await inWorld(async (world) => {
      const first = await world.files.keepAttached(attached());
      const again = await world.files.keepAttached(attached({ name: "logo copy.svg" }));
      expect(again).toEqual({ id: first?.id, kept: false });
      // sent at the same moment, they find each other's file: one is kept
      const [a, b] = await Promise.all([
        world.files.keepAttached(attached({ bytes: encoder.encode(CSV), name: "a.csv" })),
        world.files.keepAttached(attached({ bytes: encoder.encode(CSV), name: "b.csv" })),
      ]);
      expect(a?.id).toBe(b?.id);
      expect([a?.kept, b?.kept].sort()).toEqual([false, true]);
      expect(await listing(world)).toHaveLength(2);
    });
  });

  it("is the same file a task kept, if the bytes are the same", async () => {
    await inWorld(async (world) => {
      const task = await world.files.filesFor({ key: "run:1", owners: () => true }).save({
        bytes: encoder.encode(SVG),
        name: "from-task.svg",
        media: "image/svg+xml",
        source: { kind: "output" },
      });
      const kept = await world.files.keepAttached(attached());
      expect(kept).toEqual({ id: task.ok ? task.entry.id : "", kept: false });
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("outlives the work that kept it: it belongs to no turn or task, a task that reads only its own cannot see it, and it counts toward none of their caps", async () => {
    await inWorld(async (world) => {
      const kept = await world.files.keepAttached(attached());
      const row = world.store.files.get(kept?.id ?? "");
      expect(row?.work).toBeUndefined();
      expect(await world.files.filesFor({ key: "run:9", owners: () => false }).list({ limit: 10 })).toEqual([]);
      expect(await world.files.filesFor({ key: "turn:1", owners: () => true, attached: () => true }).list({ limit: 10 })).toHaveLength(1);
      // twenty-one attachments in a row: the cap of a turn or a task is not theirs
      for (let at = 0; at < 21; at++) {
        expect(await world.files.keepAttached(attached({ bytes: encoder.encode(`${CSV}${at}`), name: `n${at}.csv` }))).toMatchObject({ kept: true });
      }
      expect(await listing(world)).toHaveLength(22);
    });
  });

  it("keeps the file without a thumbnail when the preview is not a picture the Library can draw", async () => {
    await inWorld(async (world) => {
      const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
      const kept = await world.files.keepAttached({ bytes: stillPicture(40, 40), name: "a.webp", media: "image/webp", preview: { bytes: png, w: 40, h: 40 } });
      expect(kept?.kept).toBe(true);
      expect((await listing(world))[0]?.thumb).toBeUndefined();
      const big = await world.files.keepAttached({
        bytes: stillPicture(41, 41),
        name: "b.webp",
        media: "image/webp",
        preview: { bytes: stillPicture(600, 600), w: 600, h: 600 },
      });
      expect(big?.kept).toBe(true);
      expect((await listing(world)).find((file) => file.id === big?.id)?.thumb).toBeUndefined();
    });
  });

  it("is none, and throws nothing, when the storage is full, so a message goes on", async () => {
    await inWorld(
      async (world) => {
        expect(await world.files.keepAttached(attached())).toBeUndefined();
        expect(await listing(world)).toEqual([]);
      },
      { blobQuota: 0 },
    );
  });

  it("is sealed like any file: the canary is in no table of the object and in no blob of the backend", async () => {
    await inWorld(async (world) => {
      await world.files.keepAttached(attached());
      await world.files.keepAttached({ bytes: encoder.encode(CSV), name: "budget.csv", media: "text/plain", words: CSV });
      for (const text of storedTexts(world)) {
        expect(text).not.toContain(CANARY);
      }
    });
  });
});

describe("the references a send names", () => {
  const ref = (over: Partial<AttachmentRef> & Pick<AttachmentRef, "id">): AttachmentRef => ({
    kind: "file",
    name: "logo.svg",
    mime: "text/plain",
    size: SVG.length,
    ...over,
  });

  function host(world: World, parts: Record<string, { main: Uint8Array; preview?: Uint8Array; words?: string }>, over: Partial<AttachedHost> = {}) {
    const later: Promise<unknown>[] = [];
    const logged: string[] = [];
    return {
      later,
      logged,
      host: {
        files: world.files,
        parts: async (id: string) => parts[id],
        stored: async () => true,
        later: (work: Promise<unknown>) => void later.push(work),
        log: (event: string, fields: object) => void logged.push(`${event} ${JSON.stringify(fields)}`),
        ...over,
      } satisfies AttachedHost,
    };
  }

  it("each name the Library file it was kept as, and a picture is kept as the WebP it is, named so", async () => {
    await inWorld(async (world) => {
      const made = host(world, {
        a1: { main: encoder.encode(SVG), words: SVG },
        a2: { main: stillPicture(1568, 1176), preview: stillPicture(256, 192, 1) },
        a3: { main: encoder.encode(CSV), words: CSV },
      });
      const refs = [
        ref({ id: "a1" }),
        ref({ id: "a2", kind: "image", name: "IMG 0042.PNG", mime: "image/webp", w: 1568, h: 1176 }),
        ref({ id: "a3", name: "budget.csv" }),
      ];
      const { refs: filed } = await fileAttachments(made.host, refs, "", "m-1");
      const files = await listing(world);
      expect(files.map((file) => file.name).sort()).toEqual(["IMG 0042.webp", "budget.csv", "logo.svg"]);
      expect(filed.map((each) => each.file)).toEqual(
        refs.map((each) => files.find((file) => file.name === (each.kind === "image" ? "IMG 0042.webp" : each.name))?.id),
      );
      expect(filed.map(({ file: _, ...rest }) => rest)).toEqual(refs);
      expect(made.logged.join("\n")).not.toContain("logo");
      expect(made.logged.at(-1)).toBe('attach.filed {"count":3,"filed":3,"late":0}');
    });
  });

  it("send the same bytes twice as one file, and leave a reference as it is when it could not be kept", async () => {
    await inWorld(async (world) => {
      const made = host(world, { a1: { main: encoder.encode(SVG), words: SVG }, a2: { main: encoder.encode(SVG), words: SVG } });
      const [one] = (await fileAttachments(made.host, [ref({ id: "a1" })], "", "m-1")).refs;
      const [two, gone] = (await fileAttachments(made.host, [ref({ id: "a2" }), ref({ id: "nothing", name: "gone.txt" })], "", "m-2")).refs;
      expect(two?.file).toBe(one?.file);
      expect(gone).toEqual(ref({ id: "nothing", name: "gone.txt" }));
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("go on as they are with no files desk", async () => {
    await inWorld(async (world) => {
      const made = host(world, {}, { files: undefined });
      expect((await fileAttachments(made.host, [ref({ id: "a1" })], "", "m-1")).refs).toEqual([ref({ id: "a1" })]);
    });
  });

  it("do not hold the send up: the ones not kept in time go on in the background and the references go as they are", async () => {
    await inWorld(async (world) => {
      const release = world.hold("putBlob");
      const made = host(world, { a1: { main: encoder.encode(SVG), words: SVG } }, { waitMs: 20 });
      const { refs: filed } = await fileAttachments(made.host, [ref({ id: "a1" })], "", "m-1");
      expect(filed).toEqual([ref({ id: "a1" })]);
      expect(made.logged.at(-1)).toBe('attach.filed {"count":1,"filed":0,"late":1}');
      release();
      await Promise.all(made.later);
      expect(await listing(world)).toHaveLength(1);
    });
  });
});

describe("the Library file of an attachment whose message goes", { timeout: 60_000 }, () => {
  /** An attachment sent in `thread` and kept as the desk keeps it. */
  async function keep(world: World, att: string, thread: string, over: Partial<AttachedFile> = {}) {
    // the object holds the attachment until its message goes (`dropped`)
    world.attachments[att] = attached(over);
    world.files.noteAttached([att], thread);
    return world.files.keepAttached(world.attachments[att] as AttachedFile, att);
  }

  it("is deleted with the side thread it was sent in: the record, its blobs at the backend and every device's list", async () => {
    await inWorld(async (world) => {
      const kept = await keep(world, "a1", "t1");
      expect(kept?.kept).toBe(true);
      expect(world.fileBlobs().length).toBeGreaterThan(0);
      world.told.length = 0;
      dropped(world, "a1");
      await world.files.releaseAttached({ thread: "t1" });
      expect(await listing(world)).toEqual([]);
      expect(world.fileBlobs()).toEqual([]);
      expect(world.told).toContainEqual({ type: "file_gone", id: kept?.id });
    });
  });

  it("stays while a message in another thread holds the same content, and goes with the last of them", async () => {
    await inWorld(async (world) => {
      const first = await keep(world, "a1", "t1");
      const again = await keep(world, "a2", "t2", { name: "same.svg" });
      expect(again).toEqual({ id: first?.id, kept: false });
      dropped(world, "a1");
      await world.files.releaseAttached({ thread: "t1" });
      expect(await listing(world)).toHaveLength(1);
      dropped(world, "a2");
      await world.files.releaseAttached({ thread: "t2" });
      expect(await listing(world)).toEqual([]);
      expect(world.fileBlobs()).toEqual([]);
    });
  });

  it("stays when the content is also the main chat's, and a first message gone leaves the second's file", async () => {
    await inWorld(async (world) => {
      await keep(world, "a1", "");
      await keep(world, "a2", "t1");
      dropped(world, "a2");
      await world.files.releaseAttached({ thread: "t1" });
      expect(await listing(world)).toHaveLength(1);
      dropped(world, "a1");
      await world.files.releaseAttached({ atts: ["a1"] });
      expect(await listing(world)).toEqual([]);
    });
  });

  it("leaves a file a task kept: the same bytes matched to it are not the message's to end", async () => {
    await inWorld(async (world) => {
      const task = await world.files.filesFor({ key: "run:1", owners: () => true }).save({
        bytes: encoder.encode(SVG),
        name: "from-task.svg",
        media: "image/svg+xml",
        source: { kind: "output" },
      });
      const kept = await keep(world, "a1", "t1");
      expect(kept).toEqual({ id: task.ok ? task.entry.id : "", kept: false });
      dropped(world, "a1");
      await world.files.releaseAttached({ thread: "t1" });
      expect(await listing(world)).toHaveLength(1);
      // and it is no longer noted: a later release has nothing to settle
      expect(world.store.files.attachedReleasedFiles()).toEqual([]);
    });
  });

  it("leaves a file made before messages were noted, that a new attachment matched: its older messages are not seen", async () => {
    await inWorld(async (world) => {
      // kept as #1775 kept them: no note names it
      const older = await world.files.keepAttached(attached());
      await keep(world, "a1", "t1");
      expect(world.store.files.attachedOf("a1")?.file).toBe(older?.id);
      dropped(world, "a1");
      await world.files.releaseAttached({ thread: "t1" });
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("leaves a file the person named or filed themselves", async () => {
    await inWorld(async (world) => {
      const kept = await keep(world, "a1", "t1");
      const turn = world.files.filesFor({ key: "turn:5", owners: () => true, attached: () => true });
      await turn.move(kept?.id ?? "", { name: "Lease.svg", path: "Home" });
      dropped(world, "a1");
      await world.files.releaseAttached({ thread: "t1" });
      expect((await listing(world)).map((file) => file.name)).toEqual(["Lease.svg"]);
    });
  });

  it("is deleted with the one message deleted, and not with the other attachments of the thread", async () => {
    await inWorld(async (world) => {
      const one = await keep(world, "a1", "t1");
      const two = await keep(world, "a2", "t1", { bytes: encoder.encode(CSV), name: "budget.csv", words: CSV });
      dropped(world, "a1");
      await world.files.releaseAttached({ atts: ["a1"] });
      expect((await listing(world)).map((file) => file.id)).toEqual([two?.id]);
      expect(one?.id).not.toBe(two?.id);
    });
  });

  it("is deleted when the message went while the file was being kept", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "t1");
      const release = world.hold("putBlob");
      const keeping = world.files.keepAttached(attached(), "a1");
      await settle();
      dropped(world, "a1");
      const letGo = world.files.releaseAttached({ thread: "t1" });
      release();
      await keeping;
      await letGo;
      expect(await listing(world)).toEqual([]);
      expect(world.fileBlobs()).toEqual([]);
    });
  });

  it("is kept for deletion when no device can be asked now, and deleted at the next keys; nothing is lost", async () => {
    await inWorld(async (world) => {
      await keep(world, "a1", "t1");
      dropped(world, "a1");
      world.noIntent = true;
      await world.files.releaseAttached({ thread: "t1" });
      expect(await listing(world)).toHaveLength(1);
      world.noIntent = false;
      world.files.keysCame();
      await vi.waitFor(async () => expect(await listing(world)).toEqual([]), { timeout: 5000, interval: 250 });
      expect(world.fileBlobs()).toEqual([]);
    });
  });

  it("is none for a message that is not stored: the send's end takes the files back, kept in time or late", async () => {
    await inWorld(async (world) => {
      const later: Promise<unknown>[] = [];
      const host: AttachedHost = {
        files: world.files,
        parts: async (id) => ({ main: encoder.encode(id === "a1" ? SVG : CSV), words: id === "a1" ? SVG : CSV }),
        stored: async () => false,
        later: (work) => void later.push(work),
        log: () => undefined,
      };
      const ref = (id: string): AttachmentRef => ({ id, kind: "file", name: `${id}.txt`, mime: "text/plain", size: 10 });
      const filed = await fileAttachments(host, [ref("a1"), ref("a2")], "t1", "m-1");
      expect(await listing(world)).toHaveLength(2);
      filed.settle();
      await Promise.all(later);
      expect(await listing(world)).toEqual([]);
      expect(world.fileBlobs()).toEqual([]);
    });
  });
});

/** The object no longer holds the attachment: it went with its message. */
function dropped(world: World, att: string): void {
  world.attachments = Object.fromEntries(Object.entries(world.attachments).filter(([id]) => id !== att));
}

describe("the Library files of a message's attachments, over sends, repeats, undo, erasure, deletion, renaming and filing", { timeout: 60_000 }, () => {
  const ref = (id: string): AttachmentRef => ({ id, kind: "file", name: `${id}.svg`, mime: "text/plain", size: SVG.length });
  const named = (files: readonly FileRef[]) => files.map((file) => file.name);

  /**
   * The object around a world: `world.attachments` are the attachments it holds (they go with their message), `stored` the messages its transcript holds,
   * and the sends a test makes of them are interleaved by hand, so each order is the same every run.
   */
  function around(world: World, waitMs = 5_000) {
    const stored = new Set<string>();
    const later: Promise<unknown>[] = [];
    const host: AttachedHost = {
      files: world.files,
      parts: async (id) => {
        const held = world.attachments[id];
        return held === undefined ? undefined : { main: held.bytes, ...(held.words === undefined ? {} : { words: held.words }) };
      },
      stored: async (message) => stored.has(message),
      later: (work) => void later.push(work),
      log: () => undefined,
      waitMs,
    };
    return {
      stored,
      host,
      /** Everything the object was left to finish. */
      finished: () => Promise.all(later),
      /** The message is erased or deleted: its attachments and it go in one step (rule 555). */
      gone: (message: string, atts: readonly string[]) => {
        stored.delete(message);
        for (const att of atts) {
          dropped(world, att);
        }
      },
    };
  }

  it("keeps the file of a message a repeat stored when the first try's end comes after it", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      const object = around(world);
      const first = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      // the first try is refused, and while its end waits, the client sends again and the object stores that
      const again = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      object.stored.add("m-1");
      first.settle();
      await object.finished();
      expect(await listing(world)).toHaveLength(1);
      again.settle();
      await object.finished();
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("keeps the file of a message a repeat stored when the repeat has ended already", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      const object = around(world);
      const first = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      const again = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      object.stored.add("m-1");
      again.settle();
      await object.finished();
      first.settle();
      await object.finished();
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("takes the file back when the repeat is not stored either", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      const object = around(world);
      const first = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      const again = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      first.settle();
      await object.finished();
      expect(await listing(world)).toHaveLength(1);
      again.settle();
      await object.finished();
      expect(await listing(world)).toEqual([]);
      expect(world.fileBlobs()).toEqual([]);
    });
  });

  it("gives a repeated send its Library copy even when the first try's end came while it was still being kept", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      const object = around(world, 20);
      const release = world.hold("putBlob");
      const first = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      first.settle();
      const again = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      release();
      await object.finished();
      object.stored.add("m-1");
      again.settle();
      await object.finished();
      expect(named(await listing(world))).toEqual(["a1.svg"]);
      expect(world.store.files.attachedPending()).toEqual([]);
      expect(world.store.files.attachedOf("a1")).toMatchObject({ released: false });
    });
  });

  it("keeps the file of a send in flight when its thread is erased, and the file of a message sent into the thread after the erasure", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached(), a2: attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV }) };
      const object = around(world);
      // m-0 was stored and settled before; the erasure takes it and the thread; m-1 is sent into the thread meanwhile
      world.attachments.a0 = attached({ bytes: encoder.encode("old words"), name: "old.txt", words: "old words" });
      const old = await fileAttachments(object.host, [ref("a0")], "t1", "m-0");
      object.stored.add("m-0");
      old.settle();
      await object.finished();
      const inFlight = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      object.gone("m-0", ["a0"]);
      // the erasure has ended its transaction; its release comes last
      await world.files.releaseAttached({ thread: "t1" });
      expect(named(await listing(world))).toEqual(["a1.svg"]);
      // m-1 is stored, then m-2 is sent and stored, all before the release of an erasure that took a long time to get to it
      object.stored.add("m-1");
      inFlight.settle();
      const later = await fileAttachments(object.host, [ref("a2")], "t1", "m-2");
      object.stored.add("m-2");
      later.settle();
      await object.finished();
      await world.files.releaseAttached({ thread: "t1" });
      expect(named(await listing(world)).sort()).toEqual(["a1.svg", "a2.svg"]);
    });
  });

  it("still takes the file of a message that was erased while its send was in flight", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      const object = around(world);
      const inFlight = await fileAttachments(object.host, [ref("a1")], "t1", "m-1");
      object.stored.add("m-1");
      // stored, then erased with its thread, before the send ends
      object.gone("m-1", ["a1"]);
      await world.files.releaseAttached({ thread: "t1" });
      expect(await listing(world)).toHaveLength(1);
      inFlight.settle();
      await object.finished();
      expect(await listing(world)).toEqual([]);
      expect(world.fileBlobs()).toEqual([]);
    });
  });

  it("does not delete a file of a message that is still there, whatever event said it went", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "t1");
      const kept = await world.files.keepAttached(attached(), "a1");
      await world.files.releaseAttached({ atts: ["a1"] });
      expect((await listing(world)).map((file) => file.id)).toEqual([kept?.id]);
      dropped(world, "a1");
      await world.files.releaseAttached({ atts: ["a1"] });
      expect(await listing(world)).toEqual([]);
    });
  });

  it("does not lose a rename to a deletion under way: the person is told the file is gone, or it is there under the new name", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "t1");
      const kept = await world.files.keepAttached(attached(), "a1");
      const turn = world.files.filesFor({ key: "turn:5", owners: () => true, attached: () => true });
      dropped(world, "a1");
      const release = world.hold("changeset");
      const letGo = world.files.releaseAttached({ thread: "t1" });
      await settle();
      const moving = turn.move(kept?.id ?? "", { name: "Lease.svg" });
      await settle();
      release();
      await letGo;
      const moved = await moving;
      expect(named(await listing(world))).toEqual(moved === undefined ? [] : ["Lease.svg"]);
    });
  });

  describe("a refusal that may not come again", () => {
    it("is tried again at the next keys when the storage was full: the note stays, and the file is kept then", async () => {
      await inWorld(
        async (world) => {
          world.attachments = { a1: attached() };
          world.files.noteAttached(["a1"], "t1");
          expect(await world.files.keepAttached(attached(), "a1")).toBeUndefined();
          expect(world.store.files.attachedPending().map((note) => note.att)).toEqual(["a1"]);
          world.backend.blobQuota = undefined;
          world.files.keysCame();
          await vi.waitFor(async () => expect(await listing(world)).toHaveLength(1), { timeout: 5000, interval: 250 });
          expect(world.store.files.attachedPending()).toEqual([]);
        },
        { blobQuota: 1 },
      );
    });

    it("is not tried again when the file is too big for the Library for good", async () => {
      await inWorld(async (world) => {
        const huge = attached({ bytes: new Uint8Array(10 * 1024 * 1024 + 1), name: "huge.bin", media: "application/octet-stream" });
        world.attachments = { a1: huge };
        world.files.noteAttached(["a1"], "t1");
        expect(await world.files.keepAttached(huge, "a1")).toBeUndefined();
        expect(world.store.files.attachedPending()).toEqual([]);
      });
    });
  });
});

describe("the Library files of messages that went when no one could ask, and of ids and files that are not what they were", { timeout: 60_000 }, () => {
  const ref = (id: string): AttachmentRef => ({ id, kind: "file", name: `${id}.svg`, mime: "text/plain", size: SVG.length });
  const named = (files: readonly FileRef[]) => files.map((file) => file.name);
  const gone = async (world: World, expected: readonly string[]) =>
    vi.waitFor(async () => expect(named(await listing(world)).sort()).toEqual([...expected].sort()), { timeout: 5000, interval: 250 });

  it("is deleted when its message went while the attachments' store was locked: whether an attachment is held needs no key", async () => {
    await inWorld(async (world) => {
      world.real = true;
      await world.putReal("a1", SVG, "m-1");
      world.files.noteAttached(["a1"], "t1", "m-1");
      expect((await world.files.keepAttached(attached(), "a1"))?.kept).toBe(true);
      await world.dropReal("a1");
      world.attachmentsLocked = true;
      await world.files.releaseAttached({ atts: ["a1"] });
      world.attachmentsLocked = false;
      world.files.keysCame();
      await gone(world, []);
      expect(world.fileBlobs()).toEqual([]);
    });
  });

  it("is kept while its attachment's record does not read: a record that cannot be read is not a message that is gone", async () => {
    await inWorld(async (world) => {
      world.real = true;
      await world.putReal("a1", SVG, "m-1");
      await world.putReal("a2", CSV, "m-2");
      world.files.noteAttached(["a1"], "t1", "m-1");
      await world.files.keepAttached(attached(), "a1");
      world.swapReal("a1", "a2");
      await world.files.releaseAttached({ atts: ["a1"] });
      world.files.keysCame();
      await settle();
      expect(named(await listing(world))).toEqual(["logo.svg"]);
      expect(world.store.files.attachedOf("a1")).toMatchObject({ released: false });
    });
  });

  it("is deleted at the next keys when the object restarted before the release that its message's end sent had run", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "t1", "m-1");
      await world.files.keepAttached(attached(), "a1");
      // the thread is erased: its attachment goes with it, and the release that follows never runs
      dropped(world, "a1");
      expect(await listing(world)).toHaveLength(1);
      world.restart();
      await gone(world, []);
      expect(world.fileBlobs()).toEqual([]);
    });
  });

  it("is deleted at the next keys when the send's end could not ask whether its message was stored", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      const later: Promise<unknown>[] = [];
      const host: AttachedHost = {
        files: world.files,
        parts: async (id) => ({ main: (world.attachments[id] as AttachedFile).bytes }),
        stored: async () => {
          throw new Error("unreadable");
        },
        later: (work) => void later.push(work),
        log: () => undefined,
      };
      const filed = await fileAttachments(host, [ref("a1")], "t1", "m-1");
      // the message was erased while the send was in flight
      dropped(world, "a1");
      filed.settle();
      await Promise.all(later);
      expect(await listing(world)).toHaveLength(1);
      world.files.keysCame();
      await gone(world, []);
    });
  });

  it("is not brought back by an id a client makes again for another message: that message's file is its own", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      await world.files.beginAttached(["a1"], "t1", "m-1");
      const first = await world.files.keepAttached(attached(), "a1");
      // m-1 is deleted while no device can be asked, so its file waits to be deleted; the client then makes an attachment of the same id for m-2
      dropped(world, "a1");
      world.noIntent = true;
      await world.files.releaseAttached({ atts: ["a1"] });
      world.noIntent = false;
      const other = attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV });
      world.attachments = { a1: other };
      await world.files.beginAttached(["a1"], "t2", "m-2");
      const second = await world.files.keepAttached(other, "a1");
      expect(second?.id).toBeDefined();
      expect(second?.id).not.toBe(first?.id);
      world.files.keysCame();
      await gone(world, ["budget.csv"]);
      expect(world.store.files.attachedOf("a1")).toMatchObject({ thread: "t2", message: "m-2", file: second?.id, released: false });
    });
  });

  it("is taken back by a repeat of the same message, which is the one that released it", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      await world.files.beginAttached(["a1"], "t1", "m-1");
      const first = await world.files.keepAttached(attached(), "a1");
      // the send ended unstored while no device could be asked, so its file waits to go; a repeat of the same message takes it back
      world.noIntent = true;
      await world.files.settleAttached(["a1"], async () => false);
      world.noIntent = false;
      expect(world.store.files.attachedOf("a1")).toMatchObject({ released: true });
      await world.files.beginAttached(["a1"], "t1", "m-1");
      expect((await world.files.keepAttached(attached(), "a1"))?.id).toBe(first?.id);
      expect(world.store.files.attachedOf("a1")).toMatchObject({ released: false });
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("is made again for a repeat when the first try's file was already deleted: the note names no file that is gone", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      await world.files.beginAttached(["a1"], "t1", "m-1");
      const first = await world.files.keepAttached(attached(), "a1");
      await world.files.settleAttached(["a1"], async () => false);
      await gone(world, []);
      // the file is gone though a note still names it, as when it is deleted between the try's end and its repeat
      world.storage.sql.exec("UPDATE file_attached SET file = ? WHERE att = 'a1'", first?.id ?? "");
      await world.files.beginAttached(["a1"], "t1", "m-1");
      const again = await world.files.keepAttached(attached(), "a1");
      expect(again?.id).toBeDefined();
      expect(again?.id).not.toBe(first?.id);
      expect(world.store.files.attachedOf("a1")).toMatchObject({ file: again?.id, released: false });
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("is made again for a repeat after a try that was not stored, with the file let go at once", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      await world.files.beginAttached(["a1"], "t1", "m-1");
      await world.files.keepAttached(attached(), "a1");
      await world.files.settleAttached(["a1"], async () => false);
      await gone(world, []);
      await world.files.beginAttached(["a1"], "t1", "m-1");
      expect((await world.files.keepAttached(attached(), "a1"))?.id).toBeDefined();
      expect(await listing(world)).toHaveLength(1);
    });
  });

  it("is let go at the next keys when its send ended without being able to ask whether the message was stored, and it was not", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached(), a2: attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV }) };
      await world.files.beginAttached(["a1"], "t1", "m-1");
      await world.files.beginAttached(["a2"], "t1", "m-2");
      await world.files.keepAttached(attached(), "a1");
      await world.files.keepAttached(world.attachments.a2 as AttachedFile, "a2");
      const unreadable = async (): Promise<boolean> => {
        throw new Error("unreadable");
      };
      await world.files.settleAttached(["a1"], unreadable);
      await world.files.settleAttached(["a2"], unreadable);
      expect(await listing(world)).toHaveLength(2);
      // m-1 was never stored (its attachment is held for good, unclaimed in the end); m-2 was
      world.unstored.add("m-1");
      world.files.keysCame();
      await gone(world, ["budget.csv"]);
      expect(world.store.files.attachedOf("a2")).toMatchObject({ released: false });
    });
  });

  it("is not brought back by an id a client makes again for another message, for a note made before messages were named", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "t1");
      const first = await world.files.keepAttached(attached(), "a1");
      dropped(world, "a1");
      world.noIntent = true;
      await world.files.releaseAttached({ atts: ["a1"] });
      world.noIntent = false;
      const other = attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV });
      world.attachments = { a1: other };
      await world.files.beginAttached(["a1"], "t2", "m-2");
      const second = await world.files.keepAttached(other, "a1");
      expect(second?.id).toBeDefined();
      expect(second?.id).not.toBe(first?.id);
      world.files.keysCame();
      await gone(world, ["budget.csv"]);
    });
  });

  describe("a file that cannot be kept for good", () => {
    it("is given up, and holds up none of the attachments behind it at the next keys", async () => {
      await inWorld(async (world) => {
        world.failures = [];
        world.noIntent = true;
        world.attachments = { a1: attached(), a2: attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV }) };
        world.files.noteAttached(["a1"], "t1", "m-1");
        world.files.noteAttached(["a2"], "t1", "m-2");
        await world.files.keepAttached(attached(), "a1");
        await world.files.keepAttached(world.attachments.a2 as AttachedFile, "a2");
        expect(world.store.files.attachedPending().map((note) => note.att)).toEqual(["a1", "a2"]);
        world.noIntent = false;
        vi.spyOn(world.store.files, "putStored").mockImplementationOnce(() => {
          throw new Error("the record cannot be made");
        });
        world.files.keysCame();
        await gone(world, ["budget.csv"]);
        expect(world.store.files.attachedPending()).toEqual([]);
        expect(world.failures).toHaveLength(1);
        // not tried again: a later keys finds nothing to keep and reports nothing more
        world.files.keysCame();
        await settle();
        expect(world.failures).toHaveLength(1);
      });
    });

    it("is still tried again at the next keys when what failed was the moment: no key to keep it under", async () => {
      await inWorld(async (world) => {
        world.noIntent = true;
        world.attachments = { a1: attached() };
        world.files.noteAttached(["a1"], "t1", "m-1");
        await world.files.keepAttached(attached(), "a1");
        vi.spyOn(world.store.files, "putStored").mockImplementationOnce(() => {
          throw new SealedStoreLocked();
        });
        world.noIntent = false;
        world.files.keysCame();
        await settle();
        expect(world.store.files.attachedPending().map((note) => note.att)).toEqual(["a1"]);
        world.files.keysCame();
        await gone(world, ["logo.svg"]);
      });
    });
  });

  describe("the files kept from attachments before notes were made", () => {
    /** A file as the release before the ledger kept it: saved as an attachment's, with no note. */
    async function legacy(world: World, name: string, text: string, over: Partial<FileSave> = {}): Promise<string> {
      const saved = await world.files
        .filesFor({ key: `turn:${name}`, owners: () => true, attached: () => true })
        .save({ bytes: encoder.encode(text), name, media: "text/plain", source: { kind: "attachment" }, ...over });
      if (!saved.ok) {
        throw new Error(`not saved: ${saved.why}`);
      }
      return saved.entry.id;
    }

    it("go once, when their message is gone: not those the person named or filed, nor one an attachment held now has the bytes of", async () => {
      await inWorld(async (world) => {
        await legacy(world, "orphan.txt", "an old photo of nobody's message");
        const renamed = await legacy(world, "scan.txt", "named by the person");
        await world.files.filesFor({ key: "turn:rename", owners: () => true, attached: () => true }).move(renamed, { name: "Lease.txt" });
        // before pins existed, naming left no pin: only the record's revision shows it
        world.storage.sql.exec("DELETE FROM file_pinned");
        await legacy(world, "filed.txt", "filed by the person", { path: "Trips" });
        await legacy(world, "held.txt", CSV);
        await world.files.filesFor({ key: "turn:task", owners: () => true }).save({
          bytes: encoder.encode("a task's"),
          name: "task.txt",
          media: "text/plain",
          source: { kind: "output" },
        });
        world.attachments = { a9: attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV }) };
        expect(await listing(world)).toHaveLength(5);
        world.files.keysCame();
        await gone(world, ["Lease.txt", "filed.txt", "held.txt", "task.txt"]);
        expect(world.store.files.legacySwept()).toBe(true);
        // once: a file of the same kind that comes after is not looked at again, and the same sweep run again changes nothing
        await legacy(world, "late.txt", "kept after the sweep");
        world.files.keysCame();
        world.restart();
        await settle();
        expect(named(await listing(world)).sort()).toEqual(["Lease.txt", "filed.txt", "held.txt", "late.txt", "task.txt"]);
      });
    });

    it("read no attachment when no file is a candidate, and write the sweep down", async () => {
      await inWorld(async (world) => {
        // a file the person named and one a task made are not candidates; a thousand-byte attachment the sweep has no reason to open
        const renamed = await legacy(world, "scan.txt", "named by the person");
        await world.files.filesFor({ key: "turn:rename", owners: () => true, attached: () => true }).move(renamed, { name: "Lease.txt" });
        world.storage.sql.exec("DELETE FROM file_pinned");
        world.attachments = { a1: attached(), a2: attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV }) };
        world.reads = 0;
        world.files.keysCame();
        await vi.waitFor(() => expect(world.store.files.legacySwept()).toBe(true), { timeout: 5000, interval: 100 });
        expect(world.reads).toBe(0);
        expect(named(await listing(world))).toEqual(["Lease.txt"]);
      });
    });

    it("read only the attachments that could hold a candidate's bytes", async () => {
      await inWorld(async (world) => {
        await legacy(world, "orphan.txt", "an old photo of nobody's message");
        await legacy(world, "held.txt", CSV);
        // a1 is a file of another size: ruled out by its reference, never opened; a2 has the bytes of held.txt
        world.attachments = { a1: attached(), a2: attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV }) };
        world.reads = 0;
        world.files.keysCame();
        await gone(world, ["held.txt"]);
        expect(world.reads).toBe(1);
      });
    });

    it("give up after a few keys when an attachment that could hold the bytes cannot be read, and release none", async () => {
      await inWorld(async (world) => {
        await legacy(world, "orphan.txt", "an old photo of nobody's message");
        world.attachments = { a9: attached() };
        world.attachmentsLocked = true;
        for (let keys = 1; keys <= 4; keys += 1) {
          world.files.keysCame();
          await settle();
          expect(world.store.files.legacySwept()).toBe(false);
        }
        world.files.keysCame();
        await vi.waitFor(() => expect(world.store.files.legacySwept()).toBe(true), { timeout: 5000, interval: 100 });
        // none was released: the file stays, and a later keys has nothing more to do
        world.attachmentsLocked = false;
        world.reads = 0;
        world.files.keysCame();
        await settle();
        expect(world.reads).toBe(0);
        expect(named(await listing(world))).toEqual(["orphan.txt"]);
        expect(world.store.files.attachedReleasedFiles()).toEqual([]);
      });
    });

    it("keep a picture whose name no longer ends in .webp: it was renamed", async () => {
      await inWorld(async (world) => {
        await legacy(world, "made.webp", "pixels of a picture nobody holds", { media: "image/webp" });
        await legacy(world, "Holiday.png", "pixels of another picture", { media: "image/webp" });
        world.files.keysCame();
        await gone(world, ["Holiday.png"]);
      });
    });

    it("wait while an attachment cannot be read, and go at the keys when it can", async () => {
      await inWorld(async (world) => {
        await legacy(world, "orphan.txt", "an old photo of nobody's message");
        world.attachments = { a9: attached() };
        world.real = true;
        await world.putReal("a9", SVG, "m-9");
        world.attachmentsLocked = true;
        world.files.keysCame();
        await settle();
        expect(world.store.files.legacySwept()).toBe(false);
        expect(await listing(world)).toHaveLength(1);
        world.attachmentsLocked = false;
        world.files.keysCame();
        await gone(world, []);
        expect(world.store.files.legacySwept()).toBe(true);
      });
    });
  });
});

describe("an attachment sent while no device has signed for the Library", { timeout: 60_000 }, () => {
  it("is not staged: nothing waits in the object, a task keeps all its room, and the same bytes are one item once keys come", async () => {
    await inWorld(async (world) => {
      world.noIntent = true;
      world.attachments = { a1: attached(), a2: attached({ name: "copy.svg" }), a3: attached({ bytes: encoder.encode(CSV), name: "budget.csv", words: CSV }) };
      for (const att of ["a1", "a2", "a3"]) {
        world.files.noteAttached([att], "");
        expect(await world.files.keepAttached(world.attachments[att] as AttachedFile, att)).toBeUndefined();
      }
      expect(world.store.files.waiting()).toEqual({ count: 0, bytes: 0 });
      // a task's saves, which do wait for a key, have all fifty places
      expect(await world.files.filesFor({ key: "run:1", owners: () => false }).room(10, 5)).toBe("ok");
      world.noIntent = false;
      world.files.keysCame();
      await vi.waitFor(async () => expect(await listing(world)).toHaveLength(2), { timeout: 5000, interval: 250 });
      const [one, two, three] = ["a1", "a2", "a3"].map((att) => world.store.files.attachedOf(att)?.file);
      expect(one).toBeDefined();
      expect(two).toBe(one);
      expect(three).not.toBe(one);
      expect(world.store.files.attachedPending()).toEqual([]);
    });
  });

  it("waits for the next keys, noted, when its store cannot be read at these: a locked store is not a gone attachment", async () => {
    await inWorld(async (world) => {
      world.noIntent = true;
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "t1");
      await world.files.keepAttached(attached(), "a1");
      world.noIntent = false;
      world.attachmentsLocked = true;
      world.files.keysCame();
      await settle();
      expect(await listing(world)).toEqual([]);
      expect(world.store.files.attachedPending().map((note) => note.att)).toEqual(["a1"]);
      world.attachmentsLocked = false;
      world.files.keysCame();
      await vi.waitFor(async () => expect(await listing(world)).toHaveLength(1), { timeout: 5000, interval: 250 });
    });
  });

  it("is dropped when its message went before the keys came, and nothing is kept for it", async () => {
    await inWorld(async (world) => {
      world.noIntent = true;
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "t1");
      await world.files.keepAttached(attached(), "a1");
      dropped(world, "a1");
      await world.files.releaseAttached({ thread: "t1" });
      world.noIntent = false;
      world.files.keysCame();
      await settle();
      expect(await listing(world)).toEqual([]);
      expect(world.store.files.attachedPending()).toEqual([]);
    });
  });
});

describe("what a message attached, to the work that reads files", { timeout: 60_000 }, () => {
  it("is read by the person's own turn and by no task, whatever else the task may read", async () => {
    await inWorld(async (world) => {
      world.attachments = { a1: attached() };
      world.files.noteAttached(["a1"], "");
      const kept = await world.files.keepAttached(attached(), "a1");
      const id = kept?.id ?? "";
      const device = await world.files.filesFor({ key: "turn:1", owners: () => true, attached: () => true }).save(pdf(1));
      const turn = world.files.filesFor({ key: "turn:2", owners: () => true, attached: () => true });
      // a task started in the person's turn reaches every file but this kind (rule 774)
      const task = world.files.filesFor({ key: "run:3", owners: () => true });
      // a turn that is not the person's own reads neither
      const reaction = world.files.filesFor({ key: "turn:4", owners: () => false });
      expect((await turn.list({ limit: 10 })).map((file) => file.id).sort()).toEqual([id, device.ok ? device.entry.id : ""].sort());
      expect((await task.list({ limit: 10 })).map((file) => file.id)).toEqual([device.ok ? device.entry.id : ""]);
      expect(await task.info(id)).toBeUndefined();
      expect(await task.read(id, 0, 100)).toBeUndefined();
      expect(await task.open(id)).toBeUndefined();
      expect(await task.byDigest(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(SVG))), SVG.length)).toBeUndefined();
      expect(await task.move(id, { name: "mine.svg" })).toBeUndefined();
      expect(await reaction.list({ limit: 10 })).toEqual([]);
      expect(await turn.info(id)).toMatchObject({ id });
      expect((await turn.read(id, 0, 10))?.text).toBe(SVG.slice(0, 10));
    });
  });
});

describe("the words an attachment is kept with", () => {
  const ref: AttachmentRef = { id: "a1", kind: "file", name: "long.txt", mime: "text/plain", size: 10 };
  it("say when they are the cut start of a longer file, and not otherwise", () => {
    expect(attachedItem(ref, { main: new Uint8Array(1), words: "x".repeat(100_000) }).cut).toBe(true);
    expect(attachedItem(ref, { main: new Uint8Array(1), words: "x".repeat(99_999) }).cut).toBe(false);
  });
});
