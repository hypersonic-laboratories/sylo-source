// What the grant sheet's Allow signs for an app's schedules, against the real crypto core: one routine intent per entry with a signed form, built from the app's own manifest,
// naming `core` (and `files` when allowed) and nothing else, which your Sylo's chain takes in the background role.
import { appManifest } from "@sylo/bundle/manifest";
import { routineTimes } from "@sylo/bundle/schedule";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { appRoutineDrafts } from "./app-routines.ts";
import { routineDevice } from "./routine-device.ts";
import { RoutinesCore } from "./routines-core.ts";

const NOW = Date.UTC(2026, 9, 12, 8, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

const { app } = appManifest.parse({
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
    capabilities: [
      { api: "background", why: "Refresh" },
      { api: "files", why: "Keep a picture" },
    ],
    server: {
      entry: "server/index.js",
      functions: ["refresh", "daily", "fast"],
      schedule: [
        { run: "refresh", every: "30m" },
        { run: "daily", at: ["08:00"], days: [1, 5] },
        { run: "fast", every: "15m" },
      ],
    },
  },
});

describe("appRoutineDrafts", () => {
  it("builds one draft per entry with a signed form, from the manifest, in the device's zone", () => {
    const drafts = appRoutineDrafts(app, ["background"], "Europe/Lisbon");
    expect(drafts.map((each) => each.run)).toEqual(["refresh", "daily"]);
    expect(drafts[0]?.draft).toEqual({ schedule: routineTimes({ run: "refresh", every: "30m" }, "Europe/Lisbon"), scopes: ["core"] });
    expect(drafts[1]?.draft.schedule).toEqual({ tz: "Europe/Lisbon", at: [480], days: [1, 5] });
  });

  it("names files only when it was allowed, and builds nothing without background", () => {
    expect(appRoutineDrafts(app, ["background", "files"], "UTC")[0]?.draft.scopes).toEqual(["core", "files"]);
    expect(appRoutineDrafts(app, ["files"], "UTC")).toEqual([]);
  });
});

describe("signApp", () => {
  async function rig() {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    const verifier = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const opened = verifier.openChain({ heads: [device.genesis], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const routines = routineDevice(async () => device, {
      origin: "https://api.example.com",
      backendToken: async () => "backend-token",
      edgeOrigin: "https://edge.example.com",
      recipient: undefined,
      store: memoryStore(),
      fetch: async () => Response.json({}),
      now: () => NOW,
    });
    return { routines, chain: opened.chain, verifier };
  }

  it("signs the draft's schedule and scopes with a routine the chain takes, and nothing else", async () => {
    const { routines, chain, verifier } = await rig();
    const [first] = appRoutineDrafts(app, ["background", "files"], "UTC");
    const prepared = await routines.signApp(first?.draft as never);
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    const bytes = decodeBase64url(prepared.intent) ?? new Uint8Array();
    expect(chain.verifyIntent({ intent: bytes, now: NOW, as: "background", cancelled: [] })).toMatchObject({ ok: true, kind: "routine" });
    const body = verifier.decodeObject("intent", bytes);
    expect(body.ok && body.object.schedule).toEqual({ tz: "UTC", at: first?.draft.schedule.at });
    expect(body.ok && (body.object.scopes as { scope: string }[]).map((each) => each.scope).sort()).toEqual(["core", "files"]);
    expect(body.ok && body.object.ext).toBeUndefined();
  });

  it("refuses a draft that names a scope an app may not have, or no core", async () => {
    const { routines } = await rig();
    const schedule = { tz: "UTC", at: [0, 30] };
    expect(await routines.signApp({ schedule, scopes: ["core", "profile"] })).toEqual({ ok: false, code: "invalid_object" });
    expect(await routines.signApp({ schedule, scopes: ["files"] })).toEqual({ ok: false, code: "invalid_object" });
  });
});

describe("RoutinesCore.signApp", () => {
  const chat = (sent: string[], takes = true, companion = false) => ({
    getSnapshot: () => ({ routineCards: [], routines: undefined, isCompanion: companion }),
    onRoutines: () => () => undefined,
    ...(takes
      ? {
          appRoutine: (id: string, version: number, run: string, intent: string) => {
            sent.push(`${id} v${version} ${run} ${intent}`);
            return true;
          },
        }
      : {}),
  });
  const device = (ok: boolean) =>
    ({
      signApp: async () => (ok ? { ok: true, intent: "aW50ZW50", id: "id", routine: "r", deposited: true } : { ok: false, code: "no_device" }),
      hasSigned: async () => true,
    }) as never;
  const draft = { schedule: { tz: "UTC", at: [0, 30] }, scopes: ["core"] };

  it("sends what the device signed as app_routine, and nothing when it could not sign or the connection does not take it", async () => {
    const sent: string[] = [];
    expect(await new RoutinesCore(chat(sent) as never, device(true)).signApp("usage", 2, "refresh", draft)).toBe(true);
    expect(sent).toEqual(["usage v2 refresh aW50ZW50"]);
    expect(await new RoutinesCore(chat(sent) as never, device(false)).signApp("usage", 2, "refresh", draft)).toBe(false);
    expect(await new RoutinesCore(chat(sent, false) as never, device(true)).signApp("usage", 2, "refresh", draft)).toBe(false);
    expect(await new RoutinesCore(chat(sent, true, true) as never, device(true)).signApp("usage", 2, "refresh", draft)).toBe(false);
    expect(sent).toHaveLength(1);
  });
});
