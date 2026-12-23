// A pod app's schedule is kept from the grant sheet alone: the device's signed routine intent is checked against the routine the pod builds from the installed manifest, and
// kept as the app's own routine with no card in the thread. A mismatch, an app that is gone, a grant without `background` or a full list keep nothing. Real crypto core.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { appManifest } from "@sylo/bundle/manifest";
import { routineTimes } from "@sylo/bundle/schedule";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { type InstalledAppSchedule, RoutineDesk } from "../routines.ts";
import { syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";

const manifest = appManifest.parse({
  sylo: 1,
  kind: "app",
  id: "usage",
  version: 1,
  title: "Usage",
  subtitle: "Limits",
  description: "Shows limits.",
  by: "Me",
  can: ["Read"],
  cannot: ["Write"],
  app: {
    view: "view/index.html",
    glyph: "gauge",
    capabilities: [
      { api: "net", why: "Read", origins: ["https://api.example.com"] },
      { api: "background", why: "Refresh" },
    ],
    server: {
      entry: "server/index.js",
      functions: ["refresh", "fast", "daily"],
      schedule: [
        { run: "refresh", every: "30m" },
        { run: "daily", at: ["08:00"] },
        { run: "fast", every: "15m" },
      ],
    },
  },
});

const REF = { app: "usage", version: 1, run: "refresh" } as const;
const EVERY_30M = { tz: "UTC", at: routineTimes({ run: "refresh", every: "30m" }, "UTC")?.at ?? [] };

async function rig(storage: DurableObjectStorage, installed: (id: string) => InstalledAppSchedule | undefined) {
  const person = new TestPerson();
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const session = person.session(keys.activationKey);
  const decode = (text: string): Uint8Array => {
    const bytes = decodeBase64url(text);
    if (bytes === undefined) {
      throw new Error("not base64url");
    }
    return bytes;
  };
  const opened = await keys.openSession(decode(session.intent), decode(session.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  const broadcast: ServerFrame[] = [];
  const desk = new RoutineDesk({
    storage,
    log: () => undefined,
    keys,
    heads: async () => person.heads,
    now: () => Date.now(),
    ready: () => true,
    installedApp: installed,
    broadcast: (frame) => broadcast.push(frame),
    sendTo: () => undefined,
    changed: () => undefined,
    register: async () => ({ ok: true }),
    say: async () => undefined,
    toRun: async () => false,
    toTurns: () => undefined,
    serialize: (task) => task(),
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
  });
  return { person, desk, broadcast, storage };
}

const app = (granted: readonly string[], version = 1): InstalledAppSchedule => ({ version, title: "Usage", manifest: manifest.app, granted });
const within = (run: (storage: DurableObjectStorage) => Promise<void>) =>
  runInDurableObject(syloStub(env, `pod-routines-${crypto.randomUUID()}`), (_instance, state) => run(state.storage));
const cards = (storage: DurableObjectStorage): number => Number(storage.sql.exec("SELECT count(*) AS n FROM routine_cards").one().n);
const kept = (storage: DurableObjectStorage): number => Number(storage.sql.exec("SELECT count(*) AS n FROM routines").one().n);

describe("an app's schedule kept from its grant sheet", () => {
  it("keeps a matching intent as the app's routine, with no card and nothing in the person's list", async () => {
    await within(async (storage) => {
      const r = await rig(storage, () => app(["net", "background"]));
      const signed = r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] });
      expect(await r.desk.keepApp(REF, signed.bytes)).toBe("kept");
      expect(kept(storage)).toBe(1);
      expect(r.desk.appOf(signed.routine)).toEqual({ id: "usage", run: "refresh" });
      expect(cards(storage)).toBe(0);
      expect(r.broadcast.filter((frame) => frame.type === "card")).toEqual([]);
      const list = r.desk.listFrame();
      // listed flagged, so a device renews it; the client keeps it out of the person's own routines
      expect(list.type === "routines" ? list.routines.map((each) => each.app) : undefined).toEqual([true]);
      expect(r.desk.titles()).toEqual([]);
    });
  });

  it("keeps the files scope only when files was allowed", async () => {
    await within(async (storage) => {
      const r = await rig(storage, () => app(["background", "files"]));
      expect(await r.desk.keepApp(REF, r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] }).bytes)).toBe("refused");
      expect(await r.desk.keepApp(REF, r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core", "files"] }).bytes)).toBe("kept");
    });
  });

  it("refuses a schedule, a scope or an allowance the manifest does not give, and keeps nothing", async () => {
    await within(async (storage) => {
      const r = await rig(storage, () => app(["background"]));
      const asked = { schedule: EVERY_30M, scopes: ["core"] };
      const hourly = { tz: "UTC", at: routineTimes({ run: "x", every: "1h" }, "UTC")?.at ?? [] };
      expect(await r.desk.keepApp(REF, r.person.routineIntent({ schedule: hourly, scopes: ["core"] }).bytes)).toBe("refused");
      expect(await r.desk.keepApp(REF, r.person.routineIntent({ ...asked, scopes: ["core", "profile"] }).bytes)).toBe("refused");
      expect(await r.desk.keepApp(REF, r.person.routineIntent(asked, { allow: new Uint8Array(32).fill(7) }).bytes)).toBe("refused");
      expect(await r.desk.keepApp(REF, r.person.routineIntent(asked, { look: true }).bytes)).toBe("refused");
      expect(kept(storage)).toBe(0);
    });
  });

  it("refuses an app that is not installed at that version, an entry with no signed form, and a grant without background", async () => {
    await within(async (storage) => {
      const signed = (r: Awaited<ReturnType<typeof rig>>) => r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] }).bytes;
      const gone = await rig(storage, () => undefined);
      expect(await gone.desk.keepApp(REF, signed(gone))).toBe("refused");
      const moved = await rig(storage, () => app(["background"], 2));
      expect(await moved.desk.keepApp(REF, signed(moved))).toBe("refused");
      const open = await rig(storage, () => app(["background"]));
      expect(await open.desk.keepApp({ ...REF, run: "fast" }, signed(open))).toBe("refused");
      expect(await open.desk.keepApp({ ...REF, run: "missing" }, signed(open))).toBe("refused");
      const none = await rig(storage, () => app(["net"]));
      expect(await none.desk.keepApp(REF, signed(none))).toBe("refused");
      expect(kept(storage)).toBe(0);
    });
  });

  it("replaces the routine of an entry signed again, and stops it when the app is removed", async () => {
    await within(async (storage) => {
      const r = await rig(storage, () => app(["background"]));
      const first = r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] });
      expect(await r.desk.keepApp(REF, first.bytes)).toBe("kept");
      // The same intent again is no new routine: refused, and the one kept stays.
      expect(await r.desk.keepApp(REF, first.bytes)).toBe("refused");
      const second = r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] });
      expect(await r.desk.keepApp(REF, second.bytes)).toBe("kept");
      const live = r.desk.appRoutines().filter((each) => each.state !== "stopping");
      expect(live.map((each) => each.routine)).toEqual([second.routine]);
      r.desk.stopApp("usage");
      expect(r.desk.appRoutines().every((each) => each.state === "stopping")).toBe(true);
    });
  });

  it("keeps a routine for each entry of one function, told apart by times and days, and one signed again replaces its own alone", async () => {
    await within(async (storage) => {
      const schedule = [
        { run: "daily", at: ["08:00"] },
        { run: "daily", at: ["20:30"] },
        { run: "daily", at: ["08:00"], days: [6, 7] },
      ];
      const server = { entry: "server/index.js" as const, functions: ["daily"], schedule };
      const r = await rig(storage, () => ({ ...app(["background"]), manifest: { ...manifest.app, server } }));
      const ref = { ...REF, run: "daily" };
      const sign = (times: { at: number[]; days?: number[] }) => r.person.routineIntent({ schedule: { tz: "UTC", ...times }, scopes: ["core"] });
      const live = () =>
        r.desk
          .appRoutines()
          .filter((each) => each.state !== "stopping")
          .map((each) => each.routine)
          .sort();
      const [morning, evening, weekend] = [sign({ at: [480] }), sign({ at: [1230] }), sign({ at: [480], days: [6, 7] })];
      for (const signed of [morning, evening, weekend]) {
        expect(await r.desk.keepApp(ref, signed.bytes)).toBe("kept");
      }
      expect(live()).toEqual([morning.routine, evening.routine, weekend.routine].sort());
      const again = sign({ at: [1230] });
      expect(await r.desk.keepApp(ref, again.bytes)).toBe("kept");
      expect(live()).toEqual([morning.routine, again.routine, weekend.routine].sort());
      // times or days no entry of the function has
      expect(await r.desk.keepApp(ref, sign({ at: [540] }).bytes)).toBe("refused");
      expect(await r.desk.keepApp(ref, sign({ at: [1230], days: [6, 7] }).bytes)).toBe("refused");
    });
  });

  it("answers full once the person holds the most routines", async () => {
    await within(async (storage) => {
      const r = await rig(storage, () => app(["background"]));
      const schedule = JSON.stringify(EVERY_30M);
      for (let at = 0; at < 32; at += 1) {
        storage.sql.exec(
          "INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, record, sealed, created_at) VALUES (?, x'00', ?, 0, 1, x'00', ?, 0, ?, '[]', 'active', 'r', x'00', 0)",
          `held-${at}`,
          `id-${at}`,
          `id-${at}`,
          schedule,
        );
      }
      expect(await r.desk.keepApp(REF, r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] }).bytes)).toBe("full");
      expect(kept(storage)).toBe(32);
    });
  });

  it("stops an app's routine whose signed times no longer match its entry, and keeps one that does", async () => {
    await within(async (storage) => {
      const r = await rig(storage, () => app(["background"]));
      const first = r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] });
      expect(await r.desk.keepApp(REF, first.bytes)).toBe("kept");
      const entryOf = (every: "30m" | "1h") => ({ run: "refresh", every }) as const;
      r.desk.stopApp("usage", (_run, signed) => JSON.stringify(routineTimes(entryOf("30m"), signed?.tz ?? "UTC")?.at) === JSON.stringify(signed?.at));
      expect(r.desk.appRoutines().map((each) => each.state)).toEqual(["active"]);
      r.desk.stopApp("usage", (_run, signed) => JSON.stringify(routineTimes(entryOf("1h"), signed?.tz ?? "UTC")?.at) === JSON.stringify(signed?.at));
      expect(r.desk.appRoutines().map((each) => each.state)).toEqual(["stopping"]);
    });
  });

  it("lets only one of two frames in at once take the last place, and notices a files grant dropped while it waited", async () => {
    await within(async (storage) => {
      let calls = 0;
      // the files grant is there when the frame is read and gone by the time its check ended
      const r = await rig(storage, () => app(calls++ < 1 ? ["background", "files"] : ["background"]));
      const row = (at: number) =>
        storage.sql.exec(
          "INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, record, sealed, created_at) VALUES (?, x'00', ?, 0, 1, x'00', ?, 0, ?, '[]', 'active', 'r', x'00', 0)",
          `held-${at}`,
          `id-${at}`,
          `id-${at}`,
          JSON.stringify(EVERY_30M),
        );
      for (let at = 0; at < 31; at += 1) {
        row(at);
      }
      const daily = { tz: "UTC", at: [480] };
      calls = 99;
      const both = await Promise.all([
        r.desk.keepApp(REF, r.person.routineIntent({ schedule: EVERY_30M, scopes: ["core"] }).bytes),
        r.desk.keepApp({ ...REF, run: "daily" }, r.person.routineIntent({ schedule: daily, scopes: ["core"] }).bytes),
      ]);
      expect([...both].sort()).toEqual(["full", "kept"]);
      calls = 0;
      const dropped = await r.desk.keepApp({ ...REF, run: "daily" }, r.person.routineIntent({ schedule: daily, scopes: ["core", "files"] }).bytes);
      expect(dropped).toBe("refused");
    });
  });
});
