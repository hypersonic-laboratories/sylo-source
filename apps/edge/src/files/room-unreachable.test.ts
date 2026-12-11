// `room.unreachable`: a count of the Drive that cannot be taken refuses what fills it, and never what your Sylo is. While the backend's usage cannot be reached, a document, a
// picture, a thumbnail, a file and an app's saved item are refused as unavailable (not full: nothing says the Drive is full), and a chat message, a memory note and a journal
// line are kept and reach the outbox, as the always-save rule of Drive spec D5 (2.1) says. As soon as a count can be taken the same writes pass. In workerd over a real
// sealed store, real keys and the test backend, as `docs-caps.test.ts` is.
import type { FileSave } from "@sylo/cli/context";
import { describe, expect, it } from "vitest";
import { AppKvDesk, KvCall, type KvHost, type KvStore } from "../hub-apps/kv.ts";
import { SyloError } from "../hub-apps/sandbox.ts";
import { sendOutbox } from "../outbox.ts";
import { ArtifactUnreachable } from "../sealed-store.ts";
import { appRoom, FilesDesk, type FilesDeskHost } from "./files-desk.ts";
import { inWorld, type World } from "./test-files-world.ts";

const AT = Date.UTC(2026, 10, 12, 12);

/** A desk whose usage the test turns off and on, with a clock it moves past the ten seconds a count is fresh for, so each phase takes its own count. */
function counted(world: World) {
  const state: { down: boolean; at: number; asks: number } = { down: false, at: AT, asks: 0 };
  const host: FilesDeskHost = {
    ...world.host,
    now: () => state.at,
    backend: {
      ...world.host.backend,
      usage: async (intent) => {
        state.asks += 1;
        if (state.down) {
          throw new Error("the backend is down");
        }
        return world.host.backend.usage?.(intent) ?? { ok: false, status: 0, code: "unavailable" };
      },
    },
  };
  const desk = new FilesDesk(host);
  world.store.bindDriveRoom((total, backend) => desk.growthRoom(total, backend));
  const change = (down: boolean): void => {
    state.down = down;
    state.at += 60_000;
  };
  return { desk, state, change };
}

const pdf = (size: number): FileSave => ({
  bytes: new Uint8Array(size).fill(7).map((byte, at) => (byte + at) % 251),
  name: "paper.pdf",
  media: "application/pdf",
  source: { kind: "output" },
});

describe("a count that cannot be taken", () => {
  it("room.unreachable-living: a chat message, a memory note and a journal line are kept and reach the outbox, and none of them asks the room question", async () => {
    await inWorld(async (world) => {
      const { desk, state, change } = counted(world);
      change(true);
      const before = world.store.outbox.size();
      await world.store.transcript.admit({ from: "person", text: "A message while the Drive cannot be counted", clientMessageId: "c-down" }, AT + 1);
      await world.store.notes.add("Likes the harbour in autumn", AT + 2, { outside: false, by: "sylo" });
      await world.store.journal.append({ at: AT + 3, day: "2026-11-12", kind: "task.finished", ref: { run: "run-down" }, p: { title: "A line" } });
      expect(world.store.outbox.size()).toBeGreaterThanOrEqual(before + 3);
      // Never asked: the always-save rule is that they do not depend on the count at all.
      expect(state.asks).toBe(0);
      expect(await world.store.transcript.acked("c-down")).toBeDefined();
      expect((await world.store.notes.list({ limit: 10 })).map((note) => note.text)).toContain("Likes the harbour in autumn");
      // And they are sent: the outbox drains them whatever the count says.
      const kinds: string[] = [];
      expect(
        await sendOutbox(
          world.store.outbox,
          async (body) => {
            for (const sent of (JSON.parse(new TextDecoder().decode(body)).changes ?? []) as { kind: string }[]) {
              kinds.push(sent.kind);
            }
            return { ok: true, body: {} };
          },
          () => undefined,
        ),
      ).toBe("drained");
      expect(kinds).toContain("message");
      expect(world.store.outbox.pending()).toBe(0);
      expect(desk).toBeDefined();
    });
  });

  it("room.unreachable-filling: a document, a picture, a thumbnail and a file are refused as unavailable while no count can be taken, and kept as soon as one can", async () => {
    await inWorld(async (world) => {
      const { desk, state, change } = counted(world);
      const store = world.store;
      // A document made while the count works, so a thumbnail has something to belong to.
      const made = await store.artifacts.create({ id: "d-up", title: "up", text: "words", state: "ready", now: AT, outside: false });
      expect(made.version).toBe(1);

      change(true);
      const asks = state.asks;
      await expect(store.artifacts.create({ id: "d-down", title: "down", text: "words", state: "ready", now: AT + 1, outside: false })).rejects.toBeInstanceOf(
        ArtifactUnreachable,
      );
      await expect(store.artifacts.revise("d-up", { text: "a body that is longer than the one it had" }, 1, AT + 2)).rejects.toBeInstanceOf(
        ArtifactUnreachable,
      );
      await expect(store.artifacts.room(500_000, 1)).rejects.toBeInstanceOf(ArtifactUnreachable);
      const thumb = { of: "1", r: 1, mime: "image/jpeg" as const, w: 8, h: 8, bytes: new TextEncoder().encode("a thumbnail ".repeat(20)) };
      expect(await store.artifactThumbs.put("d-up", thumb)).toBe("unreachable");
      expect(await desk.filesFor({ key: "turn:down", owners: () => true }).save(pdf(2000))).toEqual({ ok: false, why: "unavailable" });
      expect(state.asks).toBeGreaterThan(asks);
      // The tool's words say the Drive cannot be reached, and never that it is full.
      await expect(world.documents.libraryRoom(1)).rejects.toMatchObject({
        error: { code: "unavailable", message: "The person's Drive can't be reached right now." },
      });

      // A count can be taken again: the same writes pass.
      change(false);
      expect((await store.artifacts.create({ id: "d-down", title: "down", text: "words", state: "ready", now: AT + 1, outside: false })).version).toBe(1);
      expect((await store.artifacts.revise("d-up", { text: "a body that is longer than the one it had" }, 1, AT + 2))?.version).toBe(2);
      expect(await store.artifacts.room(500_000, 1)).toBe(true);
      expect(await store.artifactThumbs.put("d-up", { ...thumb, of: "2" })).toBe("stored");
      expect(await desk.filesFor({ key: "turn:up", owners: () => true }).save(pdf(2000))).toMatchObject({ ok: true });
    });
  });

  it("room.unreachable-full-is-not-unreachable: a count that is taken and has no room still says full, and a refused usage answer is unreachable too", async () => {
    await inWorld(async (world) => {
      const { desk, change } = counted(world);
      world.backend.usageLimit = 1000;
      change(false);
      expect(await desk.growthRoom(5000, 5000)).toBe("full");
      world.backend.usageLimit = undefined;
      change(false);
      expect(await desk.growthRoom(5000, 5000)).toBe("ok");
      // A usage answer that is not ok is no count either.
      const refusing = new FilesDesk({
        ...world.host,
        now: () => AT + 600_000,
        backend: { ...world.host.backend, usage: async () => ({ ok: false, status: 503, code: "unavailable" }) },
      });
      expect(await refusing.growthRoom(5000, 5000)).toBe("unreachable");
    });
  });

  it("room.unreachable-seams: no usage method (a plaintext object), a Pod's disk and no key held at all keep the answer they had", async () => {
    await inWorld(async (world) => {
      const { usage: _usage, ...noUsage } = world.host.backend;
      expect(await new FilesDesk({ ...world.host, backend: noUsage }).growthRoom(5000, 5000)).toBe("ok");
      const failing = { ...world.host.backend, usage: async () => Promise.reject(new Error("down")) };
      // A Pod keeps the disk's answer: there is no backend count there to fail.
      expect(await new FilesDesk({ ...world.host, quota: false, backend: failing }).growthRoom(5000, 5000)).toBe("ok");
      expect(await new FilesDesk({ ...world.host, quota: false, diskLow: () => true, backend: failing }).growthRoom(5000, 5000)).toBe("full");
      // No key held at all: the write's own key check refuses it as no_keys, as it always did.
      const keyless = new Proxy(world.keys, { get: (target, name) => (name === "holds" ? () => false : Reflect.get(target, name)) });
      expect(await new FilesDesk({ ...world.host, keys: keyless, anyIntent: async () => undefined }).growthRoom(5000, 5000)).toBe("ok");
    });
  });

  it("room.unreachable-keys-held: keys held but no usable intent (a cold object whose registration fails in an outage) is unreachable, and nothing that fills the Drive grows", async () => {
    await inWorld(async (world) => {
      expect(world.keys.holds("files")).toBe(true);
      // `anyIntent` is what the object answers when the session is held and `#register` fails: nothing usable.
      const desk = new FilesDesk({ ...world.host, anyIntent: async () => undefined });
      expect(await desk.growthRoom(5000, 5000)).toBe("unreachable");
      world.store.bindDriveRoom((total, backend) => desk.growthRoom(total, backend));
      await expect(
        world.store.artifacts.create({ id: "d-cold", title: "cold", text: "words", state: "ready", now: AT, outside: false }),
      ).rejects.toBeInstanceOf(ArtifactUnreachable);
      expect(await world.store.artifactThumbs.put("d-none", { of: "1", r: 1, mime: "image/jpeg", w: 8, h: 8, bytes: new Uint8Array(10) })).not.toBe("stored");
      // Registered again: the count is taken and the same write passes.
      const warm = new FilesDesk(world.host);
      world.store.bindDriveRoom((total, backend) => warm.growthRoom(total, backend));
      expect((await world.store.artifacts.create({ id: "d-cold", title: "cold", text: "words", state: "ready", now: AT, outside: false })).version).toBe(1);
    });
  });

  it("room.unreachable-core-only: core held, no files sub-intent and no usable intent (the ordinary state in an outage) refuses a document, a thumbnail, a saved item and an attachment copy", async () => {
    await inWorld(async (world) => {
      // A document made while the count works, so a thumbnail has something to belong to.
      const warm = new FilesDesk(world.host);
      world.store.bindDriveRoom((total, backend) => warm.growthRoom(total, backend));
      await world.store.artifacts.create({ id: "d-core", title: "core", text: "words", state: "ready", now: AT, outside: false });
      // The session holds `core` and not `files`; registration failed, so no intent is usable.
      const coreOnly = new Proxy(world.keys, { get: (target, name) => (name === "holds" ? (scope: string) => scope === "core" : Reflect.get(target, name)) });
      const desk = new FilesDesk({ ...world.host, keys: coreOnly, anyIntent: async () => undefined, now: () => AT + 600_000 });
      world.store.bindDriveRoom((total, backend) => desk.growthRoom(total, backend));
      await expect(
        world.store.artifacts.create({ id: "d-down", title: "down", text: "words", state: "ready", now: AT + 1, outside: false }),
      ).rejects.toBeInstanceOf(ArtifactUnreachable);
      const thumb = { of: "1", r: 1, mime: "image/jpeg" as const, w: 8, h: 8, bytes: new TextEncoder().encode("a thumbnail ".repeat(20)) };
      expect(await world.store.artifactThumbs.put("d-core", thumb)).toBe("unreachable");
      expect(() => appRoom("unreachable")).toThrow(SyloError);
      expect(await desk.growthRoom(2 * 500, 500)).toBe("unreachable");
      // No key of either kind: the write's own key check refuses, as it did.
      const none = new Proxy(world.keys, { get: (target, name) => (name === "holds" ? () => false : Reflect.get(target, name)) });
      expect(await new FilesDesk({ ...world.host, keys: none, anyIntent: async () => undefined }).growthRoom(5000, 5000)).toBe("ok");
    });
  });

  it("room.unreachable-no-session: a browser's grant alone (no session held) has no count to take and keeps the answer it had, a session held with no intent does not", async () => {
    await inWorld(async (world) => {
      const base = { ...world.host, anyIntent: async () => undefined, now: () => AT + 600_000 };
      expect(await new FilesDesk({ ...base, sessionHeld: () => false }).growthRoom(5000, 5000)).toBe("ok");
      expect(await new FilesDesk({ ...base, sessionHeld: () => true }).growthRoom(5000, 5000)).toBe("unreachable");
    });
  });

  it("room.unreachable-once: writes asking together share one count", async () => {
    await inWorld(async (world) => {
      const { desk, state } = counted(world);
      const answers = await Promise.all([desk.growthRoom(100, 100), desk.growthRoom(100, 100), desk.growthRoom(100, 100)]);
      expect(answers).toEqual(["ok", "ok", "ok"]);
      expect(state.asks).toBe(1);
    });
  });

  it("room.unreachable-kv: an app's saved item is refused as unavailable, not as a full Drive or its own room, while no count can be taken, and saved when one can", async () => {
    await inWorld(async (world) => {
      const { desk, change } = counted(world);
      const stored = new Map<string, string>();
      const store: KvStore = {
        ready: () => true,
        get: (_app, _bucket, key) => stored.get(key),
        keys: () => [...stored.keys()],
        stats: () => ({ keys: stored.size, bytes: 0 }),
        apply: () => ({ ok: true }) as never,
        wipe: () => 0,
        apps: () => [],
      };
      const host: KvHost = {
        store,
        now: () => AT,
        log: () => undefined,
        take: () => true,
        give: () => undefined,
        room: async (bytes) => appRoom(await desk.growthRoom(bytes, bytes)),
      };
      const call = () => new KvCall(new AppKvDesk(host), host, "app", () => true);
      change(true);
      const refused = await call()
        .set("k", { a: 1 })
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SyloError);
      expect(refused).toMatchObject({ code: "unavailable", message: "unavailable" });
      change(false);
      await expect(call().set("k", { a: 1 })).resolves.toBeUndefined();
      expect(() => appRoom("unreachable")).toThrow(SyloError);
      expect(appRoom("ok")).toBe(true);
      expect(appRoom("full")).toBe(false);
    });
  });
});
