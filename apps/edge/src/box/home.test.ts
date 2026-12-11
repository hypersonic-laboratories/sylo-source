// Your Sylo's side of the box's home kept between starts (the browser-box spec, rules 171 to 180): when it restores and backs up, what it keeps
// of each backup, and what it never does: back up a start's home it didn't restore, or wrap a backup's key the record doesn't name.
import { env } from "cloudflare:workers";
import type { BrowserAnswer } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type BoxHomeStatus, type HomeFailure, MAX_HOME_BACKUP_BYTES } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../log.ts";
import { BACKUP_EVERY_MS, BoxHome, bucketStore, type HomeKeys, HomeNotReady, type HomeStore, MAX_RESTORES, PARK_BACKUP_MS } from "./home.ts";
import type { HomeRouteProps } from "./home-route.ts";
import type { Kept } from "./life.ts";

const START = "s".repeat(22);
const NEXT_START = "n".repeat(22);
const PREFIX = "sylo-test";
const BACKUP = encodeBase64url(new Uint8Array(16).fill(7));
const NEWER = encodeBase64url(new Uint8Array(16).fill(8));
const WORKSPACE = { kem: 32, pk: new Uint8Array(32).fill(3) };
const MINUTE = 60_000;

class MemoryKept implements Kept {
  readonly values = new Map<string, unknown>();
  get(key: string): unknown {
    return this.values.get(key);
  }
  put(key: string, value: unknown): void {
    this.values.set(key, structuredClone(value));
  }
  delete(key: string): boolean {
    return this.values.delete(key);
  }
}

/** The store as the route leaves it: objects by key, with their bytes. */
class MemoryStore implements HomeStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly sweeps: { prefix: string; keep: readonly string[] }[] = [];
  async size(key: string): Promise<number | undefined> {
    return this.objects.get(key)?.length;
  }
  async head(key: string, length: number): Promise<Uint8Array | undefined> {
    return this.objects.get(key)?.slice(0, length);
  }
  async sweep(prefix: string, keep: readonly string[]): Promise<void> {
    this.sweeps.push({ prefix, keep: [...keep] });
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(`${prefix}/`) && !keep.includes(key)) {
        this.objects.delete(key);
      }
    }
  }
}

type Ending = "kept" | Exclude<HomeFailure, "stopped"> | "stopped";

/**
 * The box's home's line as a test drives it: each backup or restore runs for `polls` looks of `home_status`, then ends as the next of
 * `endings` says, or `ends` once none is left; a backup that ends kept writes its object to the store at the key the route was given. A restore
 * answers with the backup id `ids` names for its object, `BACKUP` by default.
 */
class FakeBox {
  start: string | undefined = START;
  signins = 0;
  polls = 1;
  ends: Ending = "kept";
  readonly endings: Ending[] = [];
  readonly ids = new Map<string, string>();
  /** The backup id a backup's end names, the one `home_backup` answered by default. */
  endedId = NEWER;
  size = 4096;
  header = 120;
  answers: "home" | "old" = "home";
  routed = true;
  holdsNow = false;
  readonly calls: { op: string; args: Readonly<Record<string, string | number>> }[] = [];
  readonly routes: HomeRouteProps[] = [];
  #status: BoxHomeStatus = { state: "idle", signins: 0 };
  #left = 0;
  #props: HomeRouteProps = { mode: "closed" };

  readonly store: MemoryStore;

  constructor(store: MemoryStore) {
    this.store = store;
  }

  routes_(): boolean {
    return this.routed;
  }

  async route(props: HomeRouteProps): Promise<boolean> {
    this.routes.push(props);
    this.#props = props;
    return true;
  }

  async call(op: string, args: Readonly<Record<string, string | number>>): Promise<BrowserAnswer> {
    this.calls.push({ op, args });
    if (this.answers === "old") {
      return { outcome: "refused", code: "unsupported" };
    }
    switch (op) {
      case "home_status":
        return { outcome: "done", text: JSON.stringify(this.#look()) };
      case "home_key":
        return { outcome: "done", text: JSON.stringify({ kem: 32, pk: encodeBase64url(new Uint8Array(32).fill(5)) }) };
      case "home_backup":
        this.#begin("backing_up");
        return { outcome: "done", text: JSON.stringify({ backup: NEWER }) };
      case "home_restore":
        this.#begin("restoring");
        return { outcome: "done", text: JSON.stringify({ backup: this.#restoring() }) };
      default:
        return { outcome: "refused", code: "unsupported" };
    }
  }

  #restoring(): string {
    return this.#props.mode === "restore" ? (this.ids.get(this.#props.key) ?? BACKUP) : BACKUP;
  }

  #begin(state: "backing_up" | "restoring"): void {
    this.#status = { state, bytes: 0, signins: this.signins };
    this.#left = this.polls;
    this.#ending = this.endings.shift() ?? this.ends;
  }

  #ending: Ending = "kept";

  #look(): BoxHomeStatus {
    if (this.#status.state === "backing_up" || this.#status.state === "restoring") {
      if (this.#left > 0) {
        this.#left -= 1;
        return { ...this.#status, signins: this.signins };
      }
      this.#status = this.#ended(this.#status.state);
    }
    return { ...this.#status, signins: this.signins };
  }

  #ended(state: "backing_up" | "restoring"): BoxHomeStatus {
    const op = state === "backing_up" ? "backup" : "restore";
    if (this.#ending !== "kept") {
      return { state: "failed", op, code: this.#ending, signins: this.signins };
    }
    if (op === "restore") {
      return { state: "restored", backup: this.#restoring(), size: this.size, signins: this.signins };
    }
    if (this.#props.mode === "backup") {
      this.store.objects.set(this.#props.key, new Uint8Array(this.size).fill(9));
    }
    return { state: "backed_up", backup: this.endedId, size: this.size, header: this.header, signins: this.signins };
  }
}

interface Harness {
  readonly home: BoxHome;
  readonly box: FakeBox;
  readonly store: MemoryStore;
  readonly kept: MemoryKept;
  readonly logged: LogFields[];
  readonly wraps: { header: Uint8Array; backup: Uint8Array; to: { kem: number; pk: Uint8Array } }[];
  readonly clock: { now: number };
  devices: boolean;
}

function harness(options: { plain?: boolean; noStore?: boolean; noScope?: boolean } = {}): Harness {
  const store = new MemoryStore();
  const box = new FakeBox(store);
  const kept = new MemoryKept();
  const logged: LogFields[] = [];
  const clock = { now: 1_800_000_000_000 };
  const wraps: Harness["wraps"] = [];
  const h = { box, store, kept, logged, wraps, clock, devices: true } as Omit<Harness, "home"> & { home?: BoxHome };
  const keys: HomeKeys = {
    workspaceKey: () => (options.noScope === true ? undefined : WORKSPACE),
    intent: async () => h.devices,
    rewrap: (input) => {
      wraps.push(input);
      return { ok: true, header: new Uint8Array([...input.header, 0xaa]) };
    },
  };
  let counter = 0;
  h.home = new BoxHome({
    kept,
    box: {
      start: () => box.start,
      routes: () => box.routes_(),
      route: (props) => box.route(props),
      call: (op, args) => box.call(op, args),
      held: () => box.holdsNow,
    },
    keys: options.plain === true ? undefined : keys,
    store: options.noStore === true ? undefined : store,
    prefix: PREFIX,
    now: () => clock.now,
    wait: async (ms) => {
      clock.now += ms;
    },
    random: (bytes) => new Uint8Array(bytes).fill(++counter),
    log: (_event, fields) => void logged.push(fields),
    failed: () => undefined,
  });
  return h as Harness;
}

/** A newest backup already kept, as a park in an earlier start left it. */
function withBackup(h: Harness): string {
  const key = `${PREFIX}/older-object`;
  h.store.objects.set(key, new Uint8Array(4096).fill(1));
  h.kept.put("box.home", { object: "older-object", backup: BACKUP, size: 4096, header: 120, at: 1 });
  return key;
}

const ops = (box: FakeBox): string[] => box.calls.map((call) => call.op).filter((op) => op !== "home_status");

describe("the box's home, kept between starts", () => {
  it("keeps nothing for a Sylo that seals nothing, a store not bound yet, or a box with no route: no call goes to the box", async () => {
    for (const [h, why] of [
      [harness({ plain: true }), "plain"],
      [harness({ noStore: true }), "no_store"],
    ] as const) {
      withBackup(h);
      expect(await h.home.ready(h.clock.now + MINUTE)).toBe("plain");
      await h.home.beforePark(START);
      await h.home.tick();
      expect(h.box.calls).toEqual([]);
      expect(h.logged).toContainEqual({ op: "backup", outcome: why, at: "park" });
    }

    const docker = harness();
    docker.box.routed = false;
    expect(await docker.home.ready(docker.clock.now + MINUTE)).toBe("plain");
    await docker.home.beforePark(START);
    expect(docker.box.calls).toEqual([]);
  });

  it("finds nothing to restore at a first start, then backs the home up as the box parks: sealed to the workspace key, with a token and an object of its own", async () => {
    const h = harness();
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    expect(h.box.calls).toEqual([]);
    await h.home.beforePark(START);
    const begun = h.box.calls.find((call) => call.op === "home_backup");
    const route = h.box.routes[0];
    expect(route?.mode).toBe("backup");
    if (route?.mode !== "backup") {
      throw new Error("no backup route");
    }
    expect(route.key.startsWith(`${PREFIX}/`)).toBe(true);
    expect(route.most).toBe(MAX_HOME_BACKUP_BYTES);
    expect(begun?.args).toEqual({ kem: 32, pk: encodeBase64url(WORKSPACE.pk), token: route.token });
    expect(route.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The route is closed once the backup ended, and the record names the new object alone.
    expect(h.box.routes.at(-1)).toEqual({ mode: "closed" });
    expect(h.kept.get("box.home")).toEqual({ object: route.key.slice(PREFIX.length + 1), backup: NEWER, size: 4096, header: 120, at: h.clock.now });
    expect(h.store.sweeps).toEqual([{ prefix: PREFIX, keep: [route.key] }]);
    expect(h.logged).toContainEqual({ op: "backup", outcome: "kept", size: 4096, ms: expect.any(Number) });
  });

  it("restores the newest backup before a start's first call: its header read from the store, its key wrapped for the id the record names", async () => {
    const h = harness();
    const key = withBackup(h);
    h.box.polls = 3;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(ops(h.box)).toEqual(["home_key", "home_restore"]);
    expect(h.wraps).toHaveLength(1);
    expect(h.wraps[0]?.header).toEqual(new Uint8Array(120).fill(1));
    expect(encodeBase64url(h.wraps[0]?.backup ?? new Uint8Array())).toBe(BACKUP);
    expect(h.wraps[0]?.to.pk).toEqual(new Uint8Array(32).fill(5));
    const restore = h.box.calls.find((call) => call.op === "home_restore");
    const route = h.box.routes[0];
    expect(route).toEqual({ mode: "restore", key, token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(restore?.args).toEqual({
      header: encodeBase64url(new Uint8Array([...new Uint8Array(120).fill(1), 0xaa])),
      token: route?.mode === "restore" ? route.token : "",
    });
    expect(h.box.routes.at(-1)).toEqual({ mode: "closed" });
    // Once restored, the start's later calls go on at once.
    h.box.calls.length = 0;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(h.box.calls).toEqual([]);
    expect(h.home.readiness()).toBe("restored");
  });

  it("a start whose backup no device opens runs on its own home and keeps the backup", async () => {
    const h = harness();
    const key = withBackup(h);
    const pointer = structuredClone(h.kept.get("box.home"));
    h.devices = false;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    // Nothing of the person's is opened or sent: no restore key, no wrap, no route, no box call; the pointer and its object stay.
    expect(h.box.calls).toEqual([]);
    expect(h.box.routes).toEqual([]);
    expect(h.wraps).toEqual([]);
    expect(h.kept.get("box.home")).toEqual(pointer);
    expect(h.store.objects.has(key)).toBe(true);
    expect(h.logged).toContainEqual({ op: "restore", outcome: "unopened", home: "empty" });
    expect(h.logged).not.toContainEqual({ op: "restore", outcome: "no_keys" });
    // The start settles once: a later call neither waits for a device again nor asks the box anything.
    h.devices = true;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    expect(h.box.calls).toEqual([]);
    // A later start where a device signs restores that same backup.
    h.box.start = NEXT_START;
    h.box.polls = 0;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(ops(h.box)).toEqual(["home_key", "home_restore"]);
    expect(h.wraps).toHaveLength(1);
  });

  it("a held start never backs up over an unopened backup, at a park, a tick or a sign-in", async () => {
    const h = harness();
    const key = withBackup(h);
    const pointer = structuredClone(h.kept.get("box.home"));
    h.devices = false;
    await h.home.ready(h.clock.now + MINUTE);
    h.box.signins = 3;
    h.home.touched();
    h.clock.now += 60 * MINUTE;
    await h.home.tick();
    await h.home.beforePark(START);
    expect(ops(h.box)).toEqual([]);
    expect(h.box.routes).toEqual([]);
    expect(h.kept.get("box.home")).toEqual(pointer);
    expect(h.store.objects.has(key)).toBe(true);
    expect(h.store.sweeps).toEqual([]);
    expect(h.logged).toContainEqual({ op: "backup", outcome: "held" });
  });

  it("the sweep keeps a held backup's object when the next start restores and backs up", async () => {
    const h = harness();
    const key = withBackup(h);
    h.devices = false;
    await h.home.ready(h.clock.now + MINUTE);
    h.box.start = NEXT_START;
    h.devices = true;
    h.box.polls = 0;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(h.store.sweeps.every((sweep) => sweep.keep.includes(key))).toBe(true);
    expect(h.store.objects.has(key)).toBe(true);
  });

  it("says the files are still coming at its deadline, and settles the same restore at the next call without beginning another", async () => {
    const h = harness();
    withBackup(h);
    h.box.polls = 10;
    await expect(h.home.ready(h.clock.now + 3000)).rejects.toEqual(new HomeNotReady("restoring"));
    expect(ops(h.box)).toEqual(["home_key", "home_restore"]);
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(ops(h.box)).toEqual(["home_key", "home_restore"]);
  });

  it("lets go of a backup the box's core refused: the start keeps its own home, and the next backup replaces the record", async () => {
    const h = harness();
    withBackup(h);
    h.box.ends = "refused";
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    expect(h.kept.get("box.home")).toBeUndefined();
    h.box.ends = "kept";
    await h.home.beforePark(START);
    expect(h.kept.get("box.home")).toMatchObject({ backup: NEWER });
    expect(h.store.objects.size).toBe(1);
  });

  it("keeps the record and the backup when a restore fails for the box's own reasons, and backs up nothing of that start", async () => {
    for (const code of ["disk", "killed", "swap", "store", "stopped"] as const) {
      const h = harness();
      const key = withBackup(h);
      h.box.ends = code;
      await expect(h.home.ready(h.clock.now + MINUTE), code).rejects.toEqual(new HomeNotReady("restoring"));
      expect(h.kept.get("box.home"), code).toMatchObject({ object: "older-object", backup: BACKUP });
      expect(h.store.objects.has(key), code).toBe(true);
      expect(h.home.readiness(), code).toBe("fresh");
      // A sign-in made in this start asks for a backup, which only a restored home may give: none goes over the backup kept.
      h.box.signins = 1;
      await h.home.beforePark(START);
      expect(
        ops(h.box).filter((op) => op === "home_backup"),
        code,
      ).toEqual([]);
      expect(h.store.objects.has(key), code).toBe(true);
      expect(h.store.sweeps, code).toEqual([]);
      expect(h.logged, code).toContainEqual({ op: "restore", outcome: "failed", code });
    }
  });

  it("tries a restore whose tar was killed again at the next call, and it comes back", async () => {
    const h = harness();
    withBackup(h);
    h.box.endings.push("killed");
    await expect(h.home.ready(h.clock.now + MINUTE)).rejects.toEqual(new HomeNotReady("restoring"));
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(ops(h.box)).toEqual(["home_key", "home_restore", "home_key", "home_restore"]);
    expect(h.kept.get("box.home")).toMatchObject({ object: "older-object", restored: true });
  });

  it("begins a few restores a start at most, then says the computer is unavailable until the next start tries again", async () => {
    const h = harness();
    const key = withBackup(h);
    h.box.ends = "disk";
    for (let round = 1; round < MAX_RESTORES; round++) {
      await expect(h.home.ready(h.clock.now + MINUTE)).rejects.toEqual(new HomeNotReady("restoring"));
    }
    await expect(h.home.ready(h.clock.now + MINUTE)).rejects.toEqual(new HomeNotReady("unavailable"));
    await expect(h.home.ready(h.clock.now + MINUTE)).rejects.toEqual(new HomeNotReady("unavailable"));
    expect(ops(h.box).filter((op) => op === "home_restore")).toHaveLength(MAX_RESTORES);
    expect(h.store.objects.has(key)).toBe(true);
    h.box.start = NEXT_START;
    h.box.ends = "kept";
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(ops(h.box).filter((op) => op === "home_restore")).toHaveLength(MAX_RESTORES + 1);
  });

  it("lets go of a backup tar refused when nothing restored before it is kept: the start keeps its own home", async () => {
    const h = harness();
    withBackup(h);
    h.box.ends = "archive";
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    expect(h.kept.get("box.home")).toBeUndefined();
  });

  it("falls back to the last backup restored whole when the newest is refused, and lets that one go once a newer one is restored", async () => {
    const h = harness();
    const older = withBackup(h);
    h.box.polls = 0;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(h.kept.get("box.home")).toMatchObject({ object: "older-object", restored: true });
    // Two backups in this start: the one restored stays in the store beside each, the first of them goes once the second is kept.
    h.box.signins = 1;
    await h.home.tick();
    await h.home.tick();
    const first = h.kept.get("box.home") as { object: string };
    expect(h.kept.get("box.home.good")).toMatchObject({ object: "older-object" });
    h.box.signins = 2;
    await h.home.tick();
    await h.home.tick();
    const second = h.kept.get("box.home") as { object: string; backup: string };
    expect(second.object).not.toBe(first.object);
    expect([...h.store.objects.keys()].sort()).toEqual([older, `${PREFIX}/${second.object}`].sort());
    expect(h.store.sweeps.at(-1)).toEqual({ prefix: PREFIX, keep: [`${PREFIX}/${second.object}`, older] });

    // The next start: the newest is refused by the core, so the one restored before it comes back instead.
    h.box.start = NEXT_START;
    h.box.signins = 0;
    h.box.ids.set(`${PREFIX}/${second.object}`, NEWER);
    h.box.endings.push("refused");
    await expect(h.home.ready(h.clock.now + MINUTE)).rejects.toEqual(new HomeNotReady("restoring"));
    expect(h.kept.get("box.home")).toMatchObject({ object: "older-object", backup: BACKUP });
    expect(h.kept.get("box.home.good")).toBeUndefined();
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(h.box.routes.filter((route) => route.mode === "restore").map((route) => (route.mode === "restore" ? route.key : ""))).toEqual([
      older,
      `${PREFIX}/${second.object}`,
      older,
    ]);
  });

  it("never sweeps the last backup restored whole, and lets it go once the newest is restored", async () => {
    const h = harness();
    const older = withBackup(h);
    h.box.polls = 0;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    await h.home.beforePark(START);
    const newest = h.kept.get("box.home") as { object: string };
    expect(h.store.objects.has(older)).toBe(true);
    h.box.start = NEXT_START;
    h.box.ids.set(`${PREFIX}/${newest.object}`, NEWER);
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    expect(h.kept.get("box.home")).toMatchObject({ object: newest.object, restored: true });
    expect(h.kept.get("box.home.good")).toBeUndefined();
    expect([...h.store.objects.keys()]).toEqual([`${PREFIX}/${newest.object}`]);
  });

  it("keeps no backup whose end names another backup than the one its call began", async () => {
    const h = harness();
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    h.box.endedId = BACKUP;
    await h.home.beforePark(START);
    expect(h.kept.get("box.home")).toBeUndefined();
    expect(h.logged).toContainEqual({ op: "backup", outcome: "other_backup" });
  });

  it("reads no header longer than a backup's longest from the store", async () => {
    const h = harness();
    withBackup(h);
    h.kept.put("box.home", { object: "older-object", backup: BACKUP, size: 1 << 30, header: 1 << 29, at: 1 });
    const read: number[] = [];
    const head = h.store.head.bind(h.store);
    h.store.head = async (key, length) => {
      read.push(length);
      return head(key, length);
    };
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    expect(read).toEqual([]);
  });

  it("never backs up a start whose home it didn't restore, as a browser task's start leaves it, nor restores one at a park", async () => {
    const h = harness();
    const key = withBackup(h);
    await h.home.beforePark(START);
    await h.home.tick();
    expect(ops(h.box)).toEqual([]);
    expect(h.store.objects.has(key)).toBe(true);
    expect(h.logged).toContainEqual({ op: "backup", outcome: "not_restored", at: "park" });
  });

  it("restores a start that wasn't once a coding program's sign-in changed in it, then backs it up", async () => {
    const h = harness();
    withBackup(h);
    h.box.polls = 0;
    h.box.signins = 2;
    await h.home.tick();
    expect(ops(h.box)).toEqual(["home_key", "home_restore", "home_backup"]);
    // The next look settles the backup the tick began without waiting for it.
    await h.home.tick();
    expect(h.kept.get("box.home")).toMatchObject({ backup: NEWER });
    expect(h.kept.get("box.home.start")).toMatchObject({ signins: 2 });
    await h.home.tick();
    expect(ops(h.box)).toEqual(["home_key", "home_restore", "home_backup"]);
  });

  it("backs up every so often while calls held the box, and soon after a sign-in changed, never waiting in the alarm", async () => {
    const h = harness();
    h.box.polls = 0;
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    h.home.touched();
    await h.home.tick();
    expect(ops(h.box)).toEqual([]);
    h.clock.now += BACKUP_EVERY_MS;
    await h.home.tick();
    expect(ops(h.box)).toEqual(["home_backup"]);
    await h.home.tick();
    expect(h.kept.get("box.home")).toMatchObject({ backup: NEWER });
    h.box.signins = 1;
    await h.home.tick();
    expect(ops(h.box)).toEqual(["home_backup", "home_backup"]);
  });

  it("keeps the backup before when one is refused for its size, and says so until one is kept", async () => {
    const h = harness();
    const key = withBackup(h);
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("restored");
    h.box.ends = "too_large";
    await h.home.beforePark(START);
    expect(h.home.tooLarge()).toBe(true);
    expect(h.kept.get("box.home")).toMatchObject({ object: "older-object" });
    expect(h.store.objects.has(key)).toBe(true);
    h.box.ends = "kept";
    await h.home.beforePark(START);
    expect(h.home.tooLarge()).toBe(false);
    expect(h.kept.get("box.home")).toMatchObject({ backup: NEWER });
  });

  it("records no backup the store doesn't hold at the size the box said", async () => {
    const h = harness();
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    const sized = h.box;
    sized.size = 4096;
    const store = h.store;
    const original = store.size.bind(store);
    store.size = async (key) => ((await original(key)) ?? 0) + 1;
    await h.home.beforePark(START);
    expect(h.kept.get("box.home")).toBeUndefined();
    expect(h.logged).toContainEqual({ op: "backup", outcome: "unstored" });
  });

  it("waits for a backup under way before the park's own, and gives up on it at the park's deadline", async () => {
    const h = harness();
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    h.home.touched();
    h.clock.now += BACKUP_EVERY_MS;
    h.box.polls = 2;
    await h.home.tick();
    await h.home.beforePark(START);
    expect(ops(h.box)).toEqual(["home_backup", "home_backup"]);
    h.box.polls = Math.ceil(PARK_BACKUP_MS / 1000) + 5;
    await h.home.beforePark(START);
    expect(h.logged).toContainEqual({ op: "backup", outcome: "unfinished", at: "park" });
  });

  it("forgets a call of a start that went, and treats a box that runs none of the home's ops as one that keeps nothing", async () => {
    const h = harness();
    h.kept.put("box.home.pending", { start: "g".repeat(22), op: "backup", object: "lost", at: 1, signins: 0 });
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    expect(h.kept.get("box.home.pending")).toBeUndefined();

    const old = harness();
    withBackup(old);
    old.box.answers = "old";
    expect(await old.home.ready(old.clock.now + MINUTE)).toBe("plain");
    await old.home.beforePark(START);
    expect(old.box.calls.filter((call) => call.op === "home_backup")).toEqual([]);
  });

  it("logs no name, key, token or id of the home's: only ops, outcomes, codes, sizes and durations", async () => {
    const h = harness();
    withBackup(h);
    await h.home.ready(h.clock.now + MINUTE);
    h.box.signins = 1;
    await h.home.beforePark(START);
    for (const fields of h.logged) {
      for (const value of Object.values(fields)) {
        expect(typeof value === "number" || /^[a-z_]+$/.test(String(value)), JSON.stringify(fields)).toBe(true);
      }
    }
  });

  it("restarts the home's state at each new start, and needs a workspace key in the bundle to back up", async () => {
    const h = harness();
    expect(await h.home.ready(h.clock.now + MINUTE)).toBe("empty");
    h.box.start = NEXT_START;
    expect(h.home.readiness()).toBe("fresh");
    const unscoped = harness({ noScope: true });
    expect(await unscoped.home.ready(unscoped.clock.now + MINUTE)).toBe("empty");
    await unscoped.home.beforePark(START);
    expect(unscoped.logged).toContainEqual({ op: "backup", outcome: "no_scope" });
    expect(ops(unscoped.box)).toEqual([]);
  });

  it("deletes every object of this Sylo's with the account, whatever the record names, and the record with them", async () => {
    const h = harness();
    withBackup(h);
    h.store.objects.set(`${PREFIX}/stray`, new Uint8Array(3));
    h.store.objects.set("another-sylo/object", new Uint8Array(3));
    await h.home.purge();
    expect([...h.store.objects.keys()]).toEqual(["another-sylo/object"]);
    expect(["box.home", "box.home.good", "box.home.start", "box.home.pending"].map((key) => h.kept.get(key))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("the store over the environment's bucket", () => {
  const bucket = (env as unknown as { readonly BOX_BACKUPS: R2Bucket }).BOX_BACKUPS;

  it("reads an object's size and its header's bytes alone, and sweeps one Sylo's place but the object kept", async () => {
    const store = bucketStore(bucket);
    await bucket.put("sylo-sweep/keep", new Uint8Array(300).fill(4));
    await bucket.put("sylo-sweep/old", new Uint8Array(10));
    await bucket.put("sylo-sweeper/other", new Uint8Array(10));
    expect(await store.size("sylo-sweep/keep")).toBe(300);
    expect(await store.size("sylo-sweep/none")).toBeUndefined();
    expect(await store.head("sylo-sweep/keep", 120)).toEqual(new Uint8Array(120).fill(4));
    expect(await store.head("sylo-sweep/none", 120)).toBeUndefined();
    await bucket.put("sylo-sweep/good", new Uint8Array(10));
    await store.sweep("sylo-sweep", ["sylo-sweep/keep", "sylo-sweep/good"]);
    expect((await bucket.list({ prefix: "sylo-sweep" })).objects.map((object) => object.key)).toEqual([
      "sylo-sweep/good",
      "sylo-sweep/keep",
      "sylo-sweeper/other",
    ]);
    await store.sweep("sylo-sweep", []);
    expect((await bucket.list({ prefix: "sylo-sweep" })).objects.map((object) => object.key)).toEqual(["sylo-sweeper/other"]);
  });
});
