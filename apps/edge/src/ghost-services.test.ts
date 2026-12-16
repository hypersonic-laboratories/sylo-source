// What a ghost is given (./ghost.ts `ghostServices`), and what it is built from: every field of the deployment's `Services` is classified for a ghost, a ghost's services
// are exactly the six means it needs and none that writes, and the module's imports reach no store, index, memory writer, journal or broadcast.
import { describe, expect, it } from "vitest";
import { offersGhost } from "./env.ts";
import { GHOST_SERVICE_CLASS, ghostServices } from "./ghost.ts";
import source from "./ghost.ts?raw";
import { notHere, type Services } from "./services/services.ts";

describe("a ghost's services", () => {
  it("name every field of Services as read, refused or ephemeral, so a new field waits for a decision", () => {
    // `Services` has no runtime list of its own; the cloud's and a home's builders each fill every field, so one of them stands for the type.
    const filled: Record<keyof Services, true> = {
      images: true,
      localModel: true,
      newsPool: true,
      keeperReports: true,
      counts: true,
      places: true,
      flights: true,
      music: true,
      keptTotals: true,
      planSource: true,
      hub: true,
      customRuns: true,
      uncensored: true,
      ownBrowser: true,
      ownComputer: true,
      computers: true,
      receipts: true,
      backendTransport: true,
      serverIdentity: true,
      peers: true,
      sourceLimits: true,
    };
    expect(Object.keys(GHOST_SERVICE_CLASS).sort()).toEqual(Object.keys(filled).sort());
    for (const kind of Object.values(GHOST_SERVICE_CLASS)) {
      expect(["read", "refused", "ephemeral"]).toContain(kind);
    }
    // nothing that persists, indexes, counts or fans out is read by a ghost
    for (const field of ["images", "counts", "keeperReports", "keptTotals", "music", "peers"] as const) {
      expect(GHOST_SERVICE_CLASS[field]).toBe("refused");
    }
    void notHere;
  });

  it("are the model, the day's room, a read of standing lines, two reads (memory and the web), a name, a push with no words, a clock and a log: nothing that writes", () => {
    const made = ghostServices({
      model: undefined,
      room: () => true,
      known: async () => [],
      recall: undefined,
      web: undefined,
      name: () => undefined,
      push: () => undefined,
      now: () => 0,
      log: () => undefined,
      // a field smuggled in is not carried
      ...({ store: "x", broadcast: "y" } as object),
    });
    expect(Object.keys(made).sort()).toEqual(["known", "log", "model", "name", "now", "push", "recall", "room", "web"]);
    expect(Object.isFrozen(made)).toBe(true);
  });

  it("is built from a module that imports nothing that keeps, indexes, journals or tells", () => {
    const imports = [...source.matchAll(/^import[^;]*from "([^"]+)";/gmu)].map((found) => found[1]);
    expect(imports.sort()).toEqual(
      ["./log.ts", "./model/contract.ts", "./services/services.ts", "./turn-host.ts", "@sylo/protocol/client/frames", "@sylo/protocol/client/ghost"].sort(),
    );
    // `turn-host.ts` and `services.ts` are imported for types only: no value of either is used here
    expect(source).toMatch(/import type \{ CallModel \} from "\.\/turn-host\.ts"/u);
    expect(source).toMatch(/import type \{ Services \} from "\.\/services\/services\.ts"/u);
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/.*$/gmu, "");
    expect(code).not.toMatch(/storage|\.sql|sealed|broadcast|memoryIndex|journal|notes|admit|fetch\(|kv\b/iu);
  });

  it("declare only the two reads as tools, and keep a run's answer to a write the one line that it is not here", () => {
    const declared = [...source.matchAll(/name: "([a-z_]+)"/gu)].map((found) => found[1]);
    expect(declared.sort()).toEqual(["recall", "web_search"]);
    expect(source).toContain("Not in a ghost chat");
  });

  it("are offered on staging and locally and never in production, a home or an unknown deployment", () => {
    expect(offersGhost("local")).toBe(true);
    expect(offersGhost("staging")).toBe(true);
    expect(offersGhost("production")).toBe(false);
    expect(offersGhost(undefined)).toBe(false);
  });
});
