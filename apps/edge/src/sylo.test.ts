import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER_ID_HEADER } from "./connect.ts";
import { docsEnabled } from "./files/docs-move.ts";
import { inDocsWorld } from "./files/test-docs-world.ts";
import { appSealFor } from "./hub-apps/app-seal.ts";
import { bucketOf, SealedAppKv } from "./sealed-app-kv.ts";
import { syloStub } from "./sylo.ts";
import syloSource from "./sylo.ts?raw";
import { inKvWorld } from "./test-app-kv.ts";

function upgrade(userId?: string): RequestInit {
  return { headers: userId === undefined ? { upgrade: "websocket" } : { upgrade: "websocket", [USER_ID_HEADER]: userId } };
}

describe("your Sylo", () => {
  it("answers a request that isn't a WebSocket upgrade with 426", async () => {
    const response = await syloStub(env, "dora").fetch("https://sylo.invalid/connect");
    expect(response.status).toBe(426);
    expect(await response.text()).toBe("This route takes only a WebSocket upgrade\n");
  });

  it("refuses a connection that names someone else, and keeps no identity from it", async () => {
    const stub = syloStub(env, "erin");
    for (const init of [upgrade(), upgrade("frank"), upgrade("Erin")]) {
      const response = await stub.fetch("https://sylo.invalid/connect", init);
      expect(response.status).toBe(421);
    }
    expect(await runInDurableObject(stub, (instance) => instance.userId)).toBeUndefined();
  });

  it("accepts its own person's connection and remembers them across a restart", async () => {
    const stub = syloStub(env, "gwen");
    const response = await stub.fetch("https://sylo.invalid/connect", upgrade("gwen"));
    expect(response.status).toBe(101);
    expect(response.headers.get("sec-websocket-protocol")).toBe("sylo");
    response.webSocket?.accept();
    response.webSocket?.close(1000);
    await evictDurableObject(stub, { webSockets: "close" });
    expect(await runInDurableObject(stub, (instance) => instance.userId)).toBe("gwen");
  });
});

describe("the Hub apps' folder keys are not made in production", () => {
  it("app-seal.production-off: with SYLO_ENV production no app seal is made, no app_keys row is written, and a bucket is written as it was", async () => {
    await inKvWorld(async ({ storage, sealer, store }) => {
      const keys = {
        holds: () => sealer.unlocked,
        seal: (ctx: never, plain: Uint8Array) => sealer.seal(ctx, plain),
        open: (ctx: never, envelope: Uint8Array) => sealer.open(ctx, envelope),
      };
      const host = {
        storage,
        keys,
        crypto: { appSeal: () => ({ ok: false as const, code: "never" }), appOpen: () => ({ ok: false as const, code: "never" }) },
        copies: store.copies,
        sent: () => undefined,
      };
      // The one place the object asks, as it asks it (`#newAppSeal` in sylo.ts): production, a home on production and an unknown deployment get none.
      for (const where of [
        { SYLO_ENV: "production" },
        { SYLO_ENV: "home", HOME_ENVIRONMENT: "production" },
        { SYLO_ENV: "production", HOME_ENVIRONMENT: "staging" },
        {},
      ]) {
        expect(appSealFor(where, host), JSON.stringify(where)).toBeUndefined();
      }
      const seal = appSealFor({ SYLO_ENV: "production" }, host);
      const kv = new SealedAppKv({
        storage,
        keys,
        ...(seal === undefined ? {} : { appSeal: seal }),
        copies: store.copies,
        sent: () => undefined,
        log: () => undefined,
      });
      const bucket = await bucketOf("k");
      expect(kv.apply("alpha", new Map([["k", { bucket, value: '"v"' }]]), { keys: 10, bytes: 10_000 }).outcome).toBe("done");
      expect(kv.get("alpha", bucket, "k")).toBe('"v"');
      expect(storage.sql.exec("SELECT count(*) AS n FROM app_keys").one().n).toBe(0);
      const written = storage.sql.exec("SELECT sealed FROM app_kv").one();
      expect(
        sealer.open(
          { use: "record", scope: "core", kind: "app-kv", id: String(storage.sql.exec("SELECT record FROM app_kv").one().record), version: 1 },
          new Uint8Array(written.sealed as ArrayBuffer),
        )[0],
      ).toBe(0x7b);
    });
  });

  it("app-seal.production-off: the object builds its app seal only through appSealFor, which is the only caller of the AppSeal constructor", () => {
    expect(syloSource.match(/appSealFor\(/gu)?.length).toBe(1);
    expect(syloSource).not.toMatch(/new AppSeal\(/u);
  });
});

describe("the move of documents into backend blobs is not made in production", () => {
  it("docs.production-off: with SYLO_ENV production the state never leaves none, nothing is told, no blob is put and no catalog record is queued", async () => {
    // The one place the object asks (`#newDocsMove` in sylo.ts), asked as it asks it: production, a home on production and an unknown deployment are never allowed.
    for (const where of [{ SYLO_ENV: "production" }, { SYLO_ENV: "home", HOME_ENVIRONMENT: "production" }, {}]) {
      expect(docsEnabled(where), JSON.stringify(where)).toBe(false);
    }
    await inDocsWorld(
      async (rig) => {
        await rig.seed(4);
        for (let step = 0; step < 3; step++) {
          expect(await rig.move.step()).toBe("idle");
        }
        expect(rig.move.state()).toBe("none");
        expect(rig.world.storage.kv.get("drive_docs")).toBeUndefined();
        expect(rig.world.backend.roomCalls).toEqual([]);
        expect(rig.coreBlobs()).toBe(0);
        expect(rig.world.storage.sql.exec("SELECT count(*) AS n FROM outbox WHERE kind = 'artifact'").one().n).toBe(0);
        expect(rig.world.storage.sql.exec("SELECT count(*) AS n FROM artifact_bodies WHERE blob_ok = 1 OR blob IS NOT NULL").one().n).toBe(0);
      },
      { enabled: docsEnabled({ SYLO_ENV: "production" }) },
    );
  });

  it("docs.production-off: the object builds its move only with docsEnabled, from its own environment, and the machine has no other way to turn on", () => {
    expect(syloSource.match(/docsEnabled\(/gu)?.length).toBe(1);
    expect(syloSource).toMatch(/enabled: docsEnabled\(this\.env\)/u);
    expect(syloSource.match(/new DocsMove\(/gu)?.length).toBe(1);
  });
});
