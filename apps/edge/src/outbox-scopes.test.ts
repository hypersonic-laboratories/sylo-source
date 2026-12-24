// The outbox's lanes (backend API spec, rules 37 to 40 and 62), over a real sealed store and the test backend, whose session names the conversation and `core` alone as a
// device's does: a song's copy under `files` waits for an intent naming `files` and holds up nothing, a store left stuck by a version that couldn't send one recovers in
// order, a row nothing can read is set aside, and what waited past the turn of its epoch is sealed again.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { inWorld, type World } from "./files/test-files-world.ts";
import { trackContext } from "./music/track-record.ts";
import { type PostChangeset, sendOutbox } from "./outbox.ts";
import { messageContext, type OutboxLane, outboxLanes, type RecordContext, SealedStore } from "./sealed-store.ts";
import type { LiveIntent } from "./sylo-keys.ts";

const FILE = (n: number) => `f${String(n).padStart(21, "A")}`;

interface Posted {
  readonly op: string;
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly envelope?: string;
}

const changesOf = (body: Uint8Array): Posted[] => JSON.parse(new TextDecoder().decode(body)).changes;

/** Copies a song's record as the music desk does, under the keys of `files`. */
function song(world: World, id: string, version: number): void {
  const ctx = trackContext(id, version);
  world.store.copies.put(ctx, world.keys.seal(ctx, new TextEncoder().encode(`song ${version}`)));
}

const say = (world: World, n: number) => world.store.transcript.admit({ from: "person", text: `Message ${n}`, clientMessageId: `m-${n}` }, n * 1000);

const filesIntent = (world: World): LiveIntent | undefined => world.keys.liveFor("files");

/** Every key of `files` goes, as when its sub-intent ends: only the session is left. */
function loseFiles(world: World): void {
  for (let held = filesIntent(world); held !== undefined; held = filesIntent(world)) {
    world.keys.dropRelease(held);
  }
}

/** Posts under the lane's own intent, noting what went. */
async function reaching(world: World, lane: OutboxLane, posts: Posted[][] = []): Promise<PostChangeset> {
  const intent = lane === "session" ? await world.host.anyIntent() : world.keys.liveFor(lane);
  if (intent === undefined) {
    throw new Error("no intent");
  }
  return (body) => {
    posts.push(changesOf(body));
    return world.reach.changeset(intent, body);
  };
}

const held = (world: World, scope: string): string[] =>
  world.backend
    .recordsOf(world.person)
    .filter((record) => record.scope === scope && record.deleted !== true)
    .map((record) => `${record.id} ${record.version}`)
    .sort();

const waiting = (world: World) => world.storage.sql.exec("SELECT scope, kind, record, version, parked_at FROM outbox ORDER BY id").toArray();

describe("a song's copy and the conversation in one outbox", () => {
  it("go in changesets of their own, the conversation's whole and in order while the song waits for an intent naming files", async () => {
    await inWorld(async (world) => {
      const session = await world.host.anyIntent();
      expect(session?.scopes.map((granted) => granted.scope).sort()).toEqual(["conversation", "core"]);
      await say(world, 1);
      song(world, FILE(1), 1);
      await say(world, 2);
      song(world, FILE(1), 2);
      await say(world, 3);
      loseFiles(world);

      const posts: Posted[][] = [];
      expect(world.store.outbox.pending("session")).toBe(3);
      expect(await sendOutbox(world.store.outbox, await reaching(world, "session", posts))).toBe("drained");
      expect(posts.map((changes) => changes.map((change) => change.scope))).toEqual([["conversation", "conversation", "conversation"]]);
      expect(world.store.outbox.pending("session")).toBe(0);
      expect(world.store.outbox.pending("files")).toBe(2);
      // A move waits for the lanes that can send alone: the song goes along in the package.
      expect(world.store.outbox.emptyFor((lane) => lane === "session")).toBe(true);
      expect(world.store.outbox.emptyFor(() => true)).toBe(false);

      // The intent comes: the record's two versions go one after the other, a changeset holding each record once.
      await world.grant();
      posts.length = 0;
      expect(await sendOutbox(world.store.outbox, await reaching(world, "files", posts), undefined, "files")).toBe("drained");
      expect(posts.map((changes) => changes.map((change) => `${change.scope} ${change.version}`))).toEqual([["files 1"], ["files 2"]]);
      expect(held(world, "files").filter((each) => each.startsWith(FILE(1)))).toEqual([`${FILE(1)} 2`]);
      expect(world.store.outbox.size()).toBe(0);
    });
  });

  it("a library of songs before a message takes none of the room of the message's changeset", async () => {
    await inWorld(async (world) => {
      for (let n = 0; n < 150; n += 1) {
        song(world, FILE(n), 1);
      }
      await say(world, 1);
      const posts: Posted[][] = [];
      expect(await sendOutbox(world.store.outbox, await reaching(world, "session", posts))).toBe("drained");
      expect(posts.map((changes) => changes.map((change) => change.kind))).toEqual([["message"]]);
      posts.length = 0;
      expect(await sendOutbox(world.store.outbox, await reaching(world, "files", posts), undefined, "files")).toBe("drained");
      expect(posts.map((changes) => changes.length)).toEqual([100, 50]);
    });
  });

  it("each keeps its own changeset while the other's waits for its answer", async () => {
    await inWorld(async (world) => {
      const { outbox } = world.store;
      song(world, FILE(1), 1);
      await say(world, 1);
      expect(await sendOutbox(outbox, async () => ({ ok: false, status: 503, code: "unavailable" }), undefined, "files")).toBe("held");
      const kept = outbox.batch("files");
      expect(outbox.batch("session")).toBeUndefined();
      expect(await sendOutbox(outbox, await reaching(world, "session"))).toBe("drained");
      expect(held(world, "conversation")).toHaveLength(1);
      expect(outbox.batch("files")).toEqual(kept);
      // The same bytes go again under the same key.
      const posts: Uint8Array[] = [];
      const post = await reaching(world, "files");
      expect(
        await sendOutbox(
          outbox,
          (body) => {
            posts.push(body);
            return post(body);
          },
          undefined,
          "files",
        ),
      ).toBe("drained");
      expect(posts).toEqual([kept?.body]);
    });
  });

  it("a song kept and then removed leaves nothing at the backend, and its delete follows its put", async () => {
    await inWorld(async (world) => {
      const { outbox, copies } = world.store;
      const post = await reaching(world, "files");
      song(world, FILE(1), 1);
      expect(await sendOutbox(outbox, post, undefined, "files")).toBe("drained");
      copies.drop(trackContext(FILE(1), 1));
      loseFiles(world);
      expect(outbox.pending("files")).toBe(1);
      await world.grant();
      expect(await sendOutbox(outbox, await reaching(world, "files"), undefined, "files")).toBe("drained");
      expect(held(world, "files").filter((each) => each.startsWith(FILE(1)))).toEqual([]);
      expect(outbox.size()).toBe(0);
    });
  });

  it.each(
    [true, false].flatMap((isKept) => [true, false].flatMap((isApplied) => [true, false].map((isAccompanied) => ({ isKept, isApplied, isAccompanied })))),
  )(
    "a song removed while its changeset is unanswered leaves nothing at the backend (kept before $isKept, applied $isApplied, beside another $isAccompanied)",
    async (each) => {
      await inWorld(async (world) => {
        const { outbox, copies } = world.store;
        const post = await reaching(world, "files");
        const version = each.isKept ? 2 : 1;
        if (each.isKept) {
          song(world, FILE(1), 1);
          expect(await sendOutbox(outbox, post, undefined, "files")).toBe("drained");
        }
        song(world, FILE(1), version);
        if (each.isAccompanied) {
          song(world, FILE(2), 1);
        }
        const unanswered: PostChangeset = async (body) => {
          if (each.isApplied) {
            expect(await post(body)).toMatchObject({ ok: true });
          }
          return { ok: false, status: 0, code: "unavailable" };
        };
        expect(await sendOutbox(outbox, unanswered, undefined, "files")).toBe("held");
        copies.drop(trackContext(FILE(1), version));
        expect(await sendOutbox(outbox, post, undefined, "files")).toBe("drained");
        expect(held(world, "files").filter((record) => record.startsWith("fA"))).toEqual(each.isAccompanied ? [`${FILE(2)} 1`] : []);
        expect(outbox.size()).toBe(0);
      });
    },
  );

  it("a song's delete the backend refuses with another version at every try waits on its own, is never dropped, and holds up no other song", async () => {
    await inWorld(async (world) => {
      const { outbox, copies } = world.store;
      const post = await reaching(world, "files");
      const posts: Posted[][] = [];
      let version = 5;
      // Another hand moves the first song's record on between one try and the next.
      const moving: PostChangeset = async (body) => {
        const changes = changesOf(body);
        posts.push(changes);
        const index = changes.findIndex((change) => change.id === FILE(1));
        version += 1;
        return index < 0 ? post(body) : { ok: false, status: 409, code: "version_conflict", conflicts: [{ index, version }] };
      };
      const songs = (): string[] => held(world, "files").filter((record) => record.startsWith("fA"));
      song(world, FILE(1), 1);
      expect(await sendOutbox(outbox, post, undefined, "files")).toBe("drained");
      copies.drop(trackContext(FILE(1), 1));
      song(world, FILE(2), 1);
      // Added again since: its put is not sent ahead of the delete it follows.
      song(world, FILE(1), 3);
      expect(await sendOutbox(outbox, moving, undefined, "files", 0)).toBe("drained");
      expect(posts.map((changes) => changes.map((change) => `${change.op} ${change.id === FILE(1) ? 1 : 2}`))).toEqual([
        ["delete 1", "put 2"],
        ["delete 1", "put 2"],
        ["put 2"],
        ["delete 1"],
      ]);
      expect(songs()).toEqual([`${FILE(1)} 1`, `${FILE(2)} 1`]);

      // Before its wait is over what came meanwhile goes without it, and then it is asked once, after that.
      const due = () => outbox.due("files") ?? 0;
      for (const [n, now] of [[3, () => due() - 1] as const, [4, due] as const, [5, due] as const]) {
        posts.length = 0;
        song(world, FILE(n), 1);
        const isDue = now() >= due();
        expect(await sendOutbox(outbox, moving, undefined, "files", now())).toBe("drained");
        expect(posts.map((changes) => changes.map((change) => change.id))).toEqual([[FILE(n)], ...(isDue ? [[FILE(1)]] : [])]);
      }
      expect(outbox.pending("files")).toBe(2);

      // The record rests: told the version it is at, the delete goes at the try after, and the put behind it.
      expect(await sendOutbox(outbox, post, undefined, "files", due())).toBe("drained");
      expect(await sendOutbox(outbox, post, undefined, "files", due())).toBe("drained");
      expect(songs()).toEqual([`${FILE(1)} 3`, ...[2, 3, 4, 5].map((n) => `${FILE(n)} 1`)]);
      expect(outbox.size()).toBe(0);
    });
  });

  it("a song the plan's room refuses is parked, its later version behind it, and both go in order once there is room", async () => {
    await inWorld(async (world) => {
      const { outbox } = world.store;
      const post = await reaching(world, "files");
      const full: PostChangeset = async () => ({ ok: false, status: 403, code: "quota_exceeded" });
      song(world, FILE(1), 1);
      expect(await sendOutbox(outbox, full, undefined, "files")).toBe("drained");
      expect(outbox.parked()).toBe(1);
      song(world, FILE(1), 2);
      await say(world, 1);
      expect(await sendOutbox(outbox, await reaching(world, "session"))).toBe("drained");
      await sendOutbox(outbox, post, undefined, "files");
      outbox.unpark(0, Date.now() + 1e10);
      expect(await sendOutbox(outbox, post, undefined, "files")).toBe("drained");
      expect(held(world, "files").filter((record) => record.startsWith("fA"))).toEqual([`${FILE(1)} 2`]);
    });
  });
});

describe("a store left stuck by a version that sent only the conversation and core", () => {
  it("recovers on the first try, in order and with nothing lost: a changeset already made, the messages behind the song and an erased message's delete", async () => {
    await inWorld(async (world) => {
      const { outbox } = world.store;
      const post = await reaching(world, "session");
      await say(world, 1);
      expect(await sendOutbox(outbox, post)).toBe("drained");
      await say(world, 2);
      // A changeset made before the song came, its answer lost though the backend took it.
      const unanswered: PostChangeset = async (body) => {
        await post(body);
        return { ok: false, status: 0, code: "unreachable" };
      };
      expect(await sendOutbox(outbox, unanswered)).toBe("held");
      song(world, FILE(1), 1);
      await say(world, 3);
      const [first] = world.storage.sql.exec("SELECT record FROM transcript WHERE seq = 1").toArray();
      const erased = messageContext(String(first?.record));
      // An erasure's delete of a message it took out, as `Records.takeBack` queues it.
      world.storage.sql.exec(
        "INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('delete', 'conversation', 'message', ?, 2, X'')",
        erased.id,
      );
      await say(world, 4);
      loseFiles(world);

      // The object starts again on the new version, over the same storage.
      const store = new SealedStore(world.storage, world.keys);
      const posts: Posted[][] = [];
      expect(await sendOutbox(store.outbox, await reaching(world, "session", posts))).toBe("drained");
      expect(posts.map((changes) => changes.map((change) => `${change.op} ${change.scope}`))).toEqual([
        ["put conversation"],
        ["put conversation", "delete conversation", "put conversation"],
      ]);
      expect(held(world, "conversation")).toHaveLength(3);
      expect(held(world, "conversation")).not.toContain(`${erased.id} 1`);
      expect(waiting(world)).toEqual([expect.objectContaining({ scope: "files", kind: "track", parked_at: null })]);
      expect(store.outbox.setAside()).toBe(0);
    });
  });
});

describe("a change no version here can read", () => {
  it("is set aside and counted once, holds up nothing, is never dropped, and goes when a version that reads it opens the store", async () => {
    await inWorld(async (world) => {
      const { sql } = world.storage;
      sql.exec("INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('put', 'later-scope', 'thing', 'r-1', 1, X'01')");
      sql.exec("INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('put', 'core', 'thing', 'r-2', 1, 'not bytes')");
      await say(world, 1);
      const { outbox } = new SealedStore(world.storage, world.keys);
      expect(await sendOutbox(outbox, await reaching(world, "session"))).toBe("drained");
      expect(held(world, "conversation")).toHaveLength(1);
      expect(outbox.setAside()).toBe(2);
      expect(outbox.setAside()).toBe(0);
      expect(outbox.size()).toBe(2);
      expect(outboxLanes().map((lane) => outbox.pending(lane))).toEqual([0, 0, 0, 0]);
      expect(outbox.emptyFor(() => true)).toBe(true);
      // Neither is room's to offer again, nor counted as parked, which would wake the object each hour.
      expect(outbox.parked()).toBe(0);
      expect(outbox.unpark(0, Date.now() + 1e12)).toBe(0);

      // Opened again by the same version: still aside, and not reported again.
      const again = new SealedStore(world.storage, world.keys);
      expect(again.outbox.pending("session")).toBe(0);
      expect(again.outbox.setAside()).toBe(0);
      // As a version that has a lane for the scope reads the first.
      sql.exec("UPDATE outbox SET scope = 'core' WHERE record = 'r-1'");
      expect(new SealedStore(world.storage, world.keys).outbox.pending("session")).toBe(1);
    });
  });
});

it("a hundred rows that can't be read, before a message, don't end the send before it", async () => {
  await inWorld(async (world) => {
    for (let n = 0; n < 100; n += 1) {
      world.storage.sql.exec("INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('put', 'core', 'thing', ?, 1, 'not bytes')", `r-${n}`);
    }
    await say(world, 1);
    expect(await sendOutbox(world.store.outbox, await reaching(world, "session"))).toBe("drained");
    expect(held(world, "conversation")).toHaveLength(1);
    expect(world.store.outbox.setAside()).toBe(100);
  });
});

describe("a change that waited past the turn of its scope's epoch", () => {
  /** The backend's rule 33: a changeset with a put of an epoch that isn't its scope's current one is refused whole. */
  const strict = (world: World, post: PostChangeset): PostChangeset => {
    return async (body) => {
      const old = changesOf(body).some((change) => {
        const kid = change.envelope === undefined ? undefined : world.keys.envelopeHeader(decodeBase64url(change.envelope) ?? new Uint8Array())?.kid;
        const current = world.person.chain.currentEpoch(change.scope, Date.now());
        return kid !== undefined && current.ok && kid.join() !== current.kid.join();
      });
      return old ? { ok: false, status: 409, code: "wrong_epoch" } : post(body);
    };
  };

  async function turned(world: World, keep: boolean): Promise<LiveIntent> {
    const before = await world.host.anyIntent();
    world.person.addEpoch("conversation", 2);
    await world.keys.loadChain(async (from) => world.person.heads.slice(from), true);
    const frame = world.person.session(world.keys.activationKey);
    const opened = await world.keys.openSession(
      decodeBase64url(frame.intent) ?? new Uint8Array(),
      decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
      async () => world.person.heads,
    );
    if (!opened.ok || before === undefined) {
      throw new Error("the session was refused");
    }
    expect(await world.reach.register(opened.intent)).toMatchObject({ ok: true });
    if (!keep) {
      world.keys.dropRelease(before);
    }
    return opened.intent;
  }

  it("is sealed again as it is, at its version, and goes in its order with nothing dropped", async () => {
    await inWorld(async (world) => {
      await say(world, 1);
      await say(world, 2);
      const intent = await turned(world, true);
      await say(world, 3);
      const events: [string, unknown][] = [];
      const posts: Posted[][] = [];
      const post = strict(world, (body) => {
        posts.push(changesOf(body));
        return world.reach.changeset(intent, body);
      });
      expect(await sendOutbox(world.store.outbox, post, (event, fields) => void events.push([event, fields.changes]))).toBe("drained");
      // Refused once with nothing dropped, then taken.
      expect(events).toEqual([
        ["outbox.dropped", 0],
        ["outbox.sent", 3],
      ]);
      expect(posts).toHaveLength(1);
      const texts = (posts[0] ?? []).map((change) => {
        const ctx: RecordContext = { use: "record", scope: "conversation", kind: change.kind, id: change.id, version: change.version };
        return JSON.parse(world.person.open("conversation", { ...ctx }, decodeBase64url(change.envelope ?? "") ?? new Uint8Array())).text;
      });
      expect(texts).toEqual(["Message 1", "Message 2", "Message 3"]);
      expect(world.store.outbox.size()).toBe(0);
    });
  });

  it("is set aside alone when no key held opens it, and takes nothing of its changeset with it", async () => {
    await inWorld(async (world) => {
      await say(world, 1);
      const intent = await turned(world, false);
      await say(world, 2);
      const post = strict(world, (body) => world.reach.changeset(intent, body));
      const { outbox } = world.store;
      expect(await sendOutbox(outbox, post)).toBe("drained");
      expect(held(world, "conversation")).toHaveLength(1);
      expect(outbox.setAside()).toBe(1);
      expect(outbox.size()).toBe(1);
      expect(outbox.emptyFor(() => true)).toBe(true);
    });
  });

  it("is offered again, once for each time keys come, and goes when one of them opens it", async () => {
    await inWorld(async (world) => {
      await say(world, 1);
      const intent = await turned(world, false);
      const post = strict(world, (body) => world.reach.changeset(intent, body));
      const { outbox } = world.store;
      expect(await sendOutbox(outbox, post)).toBe("drained");
      expect(outbox.setAside()).toBe(1);

      // Another session of the new epoch alone opens nothing older.
      const open = async (scopes: { scope: string; epoch: number }[]): Promise<void> => {
        const frame = world.person.session(world.keys.activationKey, { scopes });
        const opened = await world.keys.openSession(
          decodeBase64url(frame.intent) ?? new Uint8Array(),
          decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
          async () => world.person.heads,
        );
        expect(opened).toMatchObject({ ok: true });
      };
      const [core, now] = [world.person.current("core"), world.person.current("conversation")];
      await open([now, core]);
      outbox.reach("session");
      expect(outbox.pending("session")).toBe(0);
      expect(outbox.setAside()).toBe(0);

      await open([{ scope: "conversation", epoch: 1 }, now, core]);
      outbox.reach("files");
      expect(outbox.pending("session")).toBe(0);
      outbox.reach("session");
      expect(outbox.pending("session")).toBe(1);
      expect(await sendOutbox(outbox, post)).toBe("drained");
      expect(held(world, "conversation")).toHaveLength(1);
      expect(outbox.size()).toBe(0);
    });
  });
});
