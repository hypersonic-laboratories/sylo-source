// The developer route that gives a throwaway account an app with files in it (`/dev/app-files`, src/dev-app-files.ts): what it asks, that it writes through the files
// path an app's own put takes, and that it is reached only with a dev session on the caller's own Sylo, here and at staging, and does not exist in production or at a home.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AppFilesAsk, DEV_APP_FILES_BYTES, DEV_APP_FILES_MAX, type DevAppFilesDeps, devAppFiles, fillerOf, readAppFilesAsk } from "./dev-app-files.ts";
import { type World as FilesWorld, inWorld } from "./files/test-files-world.ts";
import { HubAppCaps } from "./hub-apps/caps.ts";
import { AppFilesDesk } from "./hub-apps/files.ts";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import worker, { type EdgeEnv } from "./main.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

// The Hub this build carries: the signed seed of the app a throwaway account is given.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return { HUB_SEED_TEXT: JSON.stringify(fixture.writer) };
});

const APP = "meeting-notes";
const WAIT_MS = 20_000;
const DAY = 86_400_000;

describe("what the dev route asks", () => {
  const read = (body: unknown): AppFilesAsk | "malformed" => readAppFilesAsk(JSON.stringify(body));

  it("takes an app, up to 20 files of a safe name and a size, and whether to add the app, and nothing else", () => {
    expect(
      read({
        app: APP,
        files: [
          { name: "Budget 2026.csv", bytes: 1200 },
          { name: "a", bytes: 1 },
        ],
        install: true,
      }),
    ).toEqual({
      app: APP,
      files: [
        { name: "Budget 2026.csv", bytes: 1200 },
        { name: "a", bytes: 1 },
      ],
      install: true,
    });
    expect(read({ app: APP, files: [{ name: "a.txt", bytes: 5 }] })).toMatchObject({ install: false });
    for (const body of [
      "",
      "[]",
      "null",
      { files: [{ name: "a", bytes: 1 }] },
      { app: "Not An App", files: [{ name: "a", bytes: 1 }] },
      { app: APP, files: [] },
      { app: APP, files: "a" },
      { app: APP, files: [{ name: "a", bytes: 1 }], install: "yes" },
      { app: APP, files: [{ name: "a", bytes: 1 }], account: "someone-else" },
      { app: APP, files: [{ name: "a", bytes: 1, run: "task" }] },
      { app: APP, files: [{ name: "a", bytes: 0 }] },
      { app: APP, files: [{ name: "a", bytes: 1.5 }] },
      { app: APP, files: [{ name: "a", bytes: "3" }] },
      { app: APP, files: [{ name: "", bytes: 1 }] },
      { app: APP, files: [{ name: "../escape.txt", bytes: 1 }] },
      { app: APP, files: [{ name: "a/b.txt", bytes: 1 }] },
      { app: APP, files: [{ name: ".hidden", bytes: 1 }] },
      { app: APP, files: [{ name: "trailing ", bytes: 1 }] },
      { app: APP, files: [{ name: "x".repeat(65), bytes: 1 }] },
      { app: APP, files: [{ name: "line\nbreak", bytes: 1 }] },
    ]) {
      expect(typeof body === "string" ? readAppFilesAsk(body) : read(body), JSON.stringify(body)).toBe("malformed");
    }
    expect(read({ app: APP, files: [{ name: "x".repeat(64), bytes: 1 }] })).not.toBe("malformed");
  });

  it("holds the caps: 20 files and 2 MiB in all, in any split", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `f${index}.txt`, bytes: 10 }));
    expect(read({ app: APP, files: many(DEV_APP_FILES_MAX) })).not.toBe("malformed");
    expect(read({ app: APP, files: many(DEV_APP_FILES_MAX + 1) })).toBe("malformed");
    expect(read({ app: APP, files: [{ name: "big", bytes: DEV_APP_FILES_BYTES }] })).not.toBe("malformed");
    expect(read({ app: APP, files: [{ name: "big", bytes: DEV_APP_FILES_BYTES + 1 }] })).toBe("malformed");
    expect(
      read({
        app: APP,
        files: [
          { name: "a", bytes: DEV_APP_FILES_BYTES / 2 },
          { name: "b", bytes: DEV_APP_FILES_BYTES / 2 + 1 },
        ],
      }),
    ).toBe("malformed");
    expect(readAppFilesAsk(`{"app":"${APP}","files":[],"pad":"${"x".repeat(9000)}"}`)).toBe("malformed");
  });

  it("fills a file with the same plain text for the same name and size, to the byte", () => {
    const one = fillerOf("a.txt", 1000);
    expect(one).toHaveLength(1000);
    expect(fillerOf("a.txt", 1000)).toEqual(one);
    expect(fillerOf("b.txt", 1000)).not.toEqual(one);
    expect(new TextDecoder().decode(fillerOf("a.txt", 7))).toBe("Sylo QA");
    expect(fillerOf("a.txt", 1)).toHaveLength(1);
  });
});

/** The apps' files over the real Files desk, and the person's list of apps as a set. */
function rig(world: FilesWorld, options: { readonly puts?: number; readonly known?: readonly string[] } = {}) {
  const have = new Set<string>();
  const caps = new HubAppCaps(() => Date.now());
  let allowed = options.puts ?? Number.POSITIVE_INFINITY;
  let taken = 0;
  const files = new AppFilesDesk(
    {
      store: (app) => world.desk.filesForApp(app),
      owners: () => world.desk.appsWithFiles(),
      now: () => Date.now(),
      log: () => undefined,
      take: (app) => {
        taken += 1;
        return allowed-- > 0 && caps.takeFile(app);
      },
      give: (app, count) => caps.giveFiles(app, count),
    },
    async (_app, task) => task(),
  );
  const installs: string[] = [];
  const deps: DevAppFilesDeps = {
    listed: (app) => have.has(app),
    install: async (app) => {
      if (!(options.known ?? [APP]).includes(app)) {
        return "unknown_app";
      }
      installs.push(app);
      have.add(app);
      return "installed";
    },
    files,
  };
  return { deps, have, installs, takes: () => taken, store: (app: string) => world.desk.filesForApp(app) };
}

async function driveFiles(world: FilesWorld) {
  const pages: Extract<ServerFrame, { type: "files_page" }>[] = [];
  let cursor: string | undefined;
  do {
    await world.desk.list(world.socket, { type: "files_list", requestId: `l-${pages.length}`, ...(cursor === undefined ? {} : { cursor }) });
    const page = world.sent.at(-1);
    if (page?.type !== "files_page") {
      throw new Error("no page");
    }
    pages.push(page);
    cursor = page.next;
  } while (cursor !== undefined);
  return pages.flatMap((page) => page.files);
}

async function appLine(world: FilesWorld, app: string) {
  await world.desk.usage(world.socket, { type: "usage_get", requestId: `u-${world.sent.length}` });
  const frame = world.sent.at(-1);
  return frame?.type === "usage" ? frame.apps?.find((line) => line.app === app) : undefined;
}

describe("what the dev route does", () => {
  it("adds the app when asked and writes each file into its folder as the app's own, in the Drive as the app's", async () => {
    await inWorld(async (world) => {
      const { deps, installs } = rig(world);
      const answer = await devAppFiles(
        {
          app: APP,
          install: true,
          files: [
            { name: "Notes.md", bytes: 3000 },
            { name: "Budget.csv", bytes: 1200 },
          ],
        },
        deps,
      );
      expect(answer).toMatchObject({ state: { app: APP, installed: true, written: 2, bytes: 4200 } });
      expect(installs).toEqual([APP]);
      const rows = world.rows.ownedBy(`app:${APP}`);
      expect(rows.map((row) => row.bytes).sort()).toEqual([1200, 3000]);
      expect(world.desk.appsWithFiles()).toEqual([APP]);
      // The folder: the Drive lists them as the app's, in its folder, and the app's usage line counts them.
      const listed = (await driveFiles(world)).filter((file) => file.app === APP);
      expect(listed.map((file) => file.name).sort()).toEqual(["Budget.csv", "Notes.md"]);
      expect(listed.every((file) => file.appFolder === true)).toBe(true);
      expect(await appLine(world, APP)).toMatchObject({ app: APP, count: 2 });
      // The bytes are the deterministic filler, read back as the app would read them.
      const first = await world.desk.filesForApp(APP).read(listed.find((file) => file.name === "Notes.md")?.id ?? "", 10_000);
      expect(first.ok && first.bytes).toEqual(fillerOf("Notes.md", 3000));
    });
  });

  it("gives rows that Save its files to Drive hands to the person as From the app, and Clear removes", async () => {
    await inWorld(async (world) => {
      const { deps, store } = rig(world);
      await devAppFiles(
        {
          app: APP,
          install: true,
          files: [
            { name: "one.txt", bytes: 10 },
            { name: "two.txt", bytes: 20 },
          ],
        },
        deps,
      );
      expect(await store(APP).keep()).toBe(2);
      const kept = (await driveFiles(world)).filter((file) => file.fromApp === APP);
      expect(kept.map((file) => file.name).sort()).toEqual(["one.txt", "two.txt"]);
      expect(kept.every((file) => file.app === undefined)).toBe(true);
      await devAppFiles({ app: APP, install: false, files: [{ name: "three.txt", bytes: 5 }] }, deps);
      expect(await store(APP).wipe()).toEqual({ gone: 1, left: 0 });
      expect(world.rows.ownedBy(`app:${APP}`)).toEqual([]);
    });
  });

  it("writes to an app the person already has without adding it, and refuses one they do not have unless asked to add it", async () => {
    await inWorld(async (world) => {
      const { deps, have, installs } = rig(world);
      const files = [{ name: "a.txt", bytes: 4 }];
      expect(await devAppFiles({ app: APP, files, install: false }, deps)).toEqual({ refused: "not_added" });
      expect(world.desk.appsWithFiles()).toEqual([]);
      have.add(APP);
      expect(await devAppFiles({ app: APP, files, install: true }, deps)).toMatchObject({ state: { installed: false, written: 1 } });
      expect(installs).toEqual([]);
    });
  });

  it("refuses an app the Hub does not list, and one it cannot add now, and writes nothing", async () => {
    await inWorld(async (world) => {
      const { deps } = rig(world);
      const files = [{ name: "a.txt", bytes: 4 }];
      expect(await devAppFiles({ app: "no-such-app", files, install: true }, deps)).toEqual({ refused: "unknown_app" });
      const busy = { ...deps, install: async () => "unavailable" as const };
      expect(await devAppFiles({ app: APP, files, install: true }, busy)).toEqual({ refused: "unavailable" });
      expect(world.desk.appsWithFiles()).toEqual([]);
    });
  });

  it("stops at the first refusal of the files path, with every file before it kept", async () => {
    await inWorld(async (world) => {
      const { deps } = rig(world, { puts: 2 });
      const answer = await devAppFiles({ app: APP, install: true, files: ["a", "b", "c", "d"].map((name) => ({ name: `${name}.txt`, bytes: 3 })) }, deps);
      expect(answer).toMatchObject({ state: { written: 2, bytes: 6, stopped: "rate_limited" } });
      expect(world.rows.ownedBy(`app:${APP}`)).toHaveLength(2);
    });
  });

  it("takes one of the app's day for each file, as an app's own put does", async () => {
    await inWorld(async (world) => {
      const { deps, takes } = rig(world);
      await devAppFiles({ app: APP, install: true, files: ["a", "b", "c"].map((name) => ({ name: `${name}.txt`, bytes: 3 })) }, deps);
      expect(takes()).toBe(3);
    });
  });
});

let key: SessionKey;
beforeAll(async () => {
  key = await sessionKey("session-1");
});

const TOKEN = "app-files-route-token".padEnd(40, "0");
const BODY = JSON.stringify({ app: APP, files: [{ name: "a.txt", bytes: 10 }], install: true });

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return { ...env, DEV_TOKENS: JSON.stringify({ [TOKEN]: "app-files-route" }), SESSION_TOKEN_KEYS: keysSecret(key), ...overrides } as EdgeEnv;
}

function ask(bearer: string | undefined, init: { readonly method?: string; readonly body?: string } = {}, overrides: Partial<EdgeEnv> = {}): Promise<Response> {
  return worker.fetch(
    new Request("https://edge.example.com/dev/app-files", {
      method: init.method ?? "POST",
      headers: bearer === undefined ? {} : { authorization: `Bearer ${bearer}` },
      ...(init.body === undefined ? {} : { body: init.body }),
    }),
    edgeEnv(overrides),
  );
}

describe("the dev route's gate", () => {
  it("does not exist in production or at a home, and takes only a dev session at staging", async () => {
    for (const deployment of ["production", "Production", "home", "development"]) {
      const response = await ask(TOKEN, { body: BODY }, { SYLO_ENV: deployment });
      expect([response.status, await response.text()], deployment).toEqual([404, "Not found\n"]);
      expect((await ask(undefined, { body: BODY }, { SYLO_ENV: deployment })).status, deployment).toBe(404);
      expect((await ask(TOKEN, { method: "GET" }, { SYLO_ENV: deployment })).status, deployment).toBe(404);
    }
    expect((await ask(undefined, { body: BODY })).status).toBe(401);
    const email = await ask(await mintToken(key, { acct: accountOf(52), dev: undefined }), { body: BODY });
    expect([email.status, await email.text()]).toEqual([403, "The dev routes take only a session from dev sign-in\n"]);
    expect((await ask(TOKEN, { method: "GET" })).status).toBe(405);
    expect((await ask(TOKEN, { method: "PUT", body: BODY })).status).toBe(405);
    for (const body of [
      "",
      "{}",
      '{"app":"meeting-notes"}',
      '{"app":"meeting-notes","files":[{"name":"a/b","bytes":1}]}',
      '{"account":"x","app":"a","files":[]}',
    ]) {
      expect((await ask(TOKEN, { body })).status, body).toBe(400);
    }
  });

  it("reaches the caller's Sylo and says so when it keeps no Files, where a dev token has none", async () => {
    const response = await ask(TOKEN, { body: BODY });
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("This Sylo cannot keep files now; open it signed in as this account first\n");
  });
});

describe("the object's own refusal", () => {
  it("is refused for a name that is not the object's own, and in production, so the refusal does not rest on the route", async () => {
    const request: AppFilesAsk = { app: APP, files: [{ name: "a.txt", bytes: 1 }], install: true };
    const stub = syloStub(env, "app-files-own");
    expect(await stub.appFilesForDev("someone-else", request)).toBe("refused");
    // The object reads where it runs from its own environment: a production one refuses its own name too.
    const production = await runInDurableObject(stub, async (instance) => {
      const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
      const was = mutable.env.SYLO_ENV;
      mutable.env = { ...mutable.env, SYLO_ENV: "production" };
      try {
        return await instance.appFilesForDev("app-files-own", request);
      } finally {
        mutable.env = { ...mutable.env, ...(was === undefined ? {} : { SYLO_ENV: was }) };
      }
    });
    expect(production).toBe("refused");
  });
});

// An account's Sylo, with the Hub's signed app, reached over its dev session: the whole route, the record, the files and what a device is told.
const woken = new Set<string>();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.writer.issued + DAY);
});
afterEach(async () => {
  vi.useRealTimers();
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

async function account(): Promise<{ readonly person: TestPerson; readonly device: Device; readonly token: string }> {
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  woken.add(person.name);
  const device = await connect(person.name);
  device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: ["app_folders"] });
  const opened = await device.drain();
  const welcome = opened.find((frame) => frame.type === "welcome");
  const activationKey = welcome?.type === "welcome" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  const { id: __, ...files } = person.session(activationKey, { kind: "sub", scopes: [{ scope: "files", epoch: 1 }] });
  device.send(files);
  device.send({ type: "apps_set", apps: [...DEFAULT_APPS] });
  await device.until((frame) => frame.type === "apps", WAIT_MS);
  return { person, device, token: await mintToken(key, { acct: encodeBase64url(person.account), env: "local" }) };
}

describe("the route in an account's own Sylo", () => {
  it("adds the app the Hub lists, writes the files, and a device sees the folder, the app's line and the app in its apps", async () => {
    const { device, token } = await account();
    const response = await ask(token, {
      body: JSON.stringify({
        app: APP,
        install: true,
        files: [
          { name: "Notes.md", bytes: 2000 },
          { name: "Budget.csv", bytes: 500 },
        ],
      }),
    });
    expect([response.status, await response.json()]).toEqual([200, expect.objectContaining({ app: APP, installed: true, written: 2, bytes: 2500 })]);
    // The record lists the app, so the Hub's page and the Drive's Apps list show it.
    const apps = await device.until((frame) => frame.type === "apps" && frame.apps?.some((entry) => entry.app === APP) === true, WAIT_MS);
    expect(apps.frame.type).toBe("apps");
    // The Drive: two files in the app's folder and a usage line for the app.
    device.send({ type: "files_list", requestId: "l-1" });
    const page = await device.until((frame) => frame.type === "files_page" && frame.requestId === "l-1", WAIT_MS);
    const listed = page.frame.type === "files_page" ? page.frame.files.filter((file) => file.app === APP) : [];
    expect(listed.map((file) => file.name).sort()).toEqual(["Budget.csv", "Notes.md"]);
    expect(listed.every((file) => file.appFolder === true)).toBe(true);
    device.send({ type: "usage_get", requestId: "u-1" });
    const usage = await device.until((frame) => frame.type === "usage" && frame.requestId === "u-1", WAIT_MS);
    expect(usage.frame.type === "usage" ? usage.frame.apps?.find((line) => line.app === APP) : undefined).toMatchObject({ app: APP, count: 2 });
    // Save its files to Drive: the rows become the person's, From the app.
    device.send({ type: "app_files_keep", opId: "k-1", app: APP });
    await device.until((frame) => frame.type === "files_result" && frame.opId === "k-1" && frame.outcome === "done", WAIT_MS);
    device.send({ type: "files_list", requestId: "l-2" });
    const after = await device.until((frame) => frame.type === "files_page" && frame.requestId === "l-2", WAIT_MS);
    const from = after.frame.type === "files_page" ? after.frame.files.filter((file) => file.fromApp === APP) : [];
    expect(from.map((file) => file.name).sort()).toEqual(["Budget.csv", "Notes.md"]);
  });

  it("writes again to the app it added, adds it only once, and never reaches another account", async () => {
    const mine = await account();
    const body = (name: string) => JSON.stringify({ app: APP, install: true, files: [{ name, bytes: 10 }] });
    expect(await (await ask(mine.token, { body: body("a.txt") })).json()).toMatchObject({ installed: true, written: 1 });
    expect(await (await ask(mine.token, { body: body("b.txt") })).json()).toMatchObject({ installed: false, written: 1 });
    // Another account's token reaches its own Sylo alone (which holds no keys here): this one's folder still holds exactly its two files.
    const stranger = await ask(await mintToken(key, { acct: accountOf(77), env: "local" }), { body: body("c.txt") });
    expect(stranger.status).toBe(503);
    mine.device.send({ type: "usage_get", requestId: "u-2" });
    const usage = await mine.device.until((frame) => frame.type === "usage" && frame.requestId === "u-2", WAIT_MS);
    expect(usage.frame.type === "usage" ? usage.frame.apps?.find((line) => line.app === APP) : undefined).toMatchObject({ app: APP, count: 2 });
  });

  it("answers 422 for an app the Hub does not list and 409 for one not added without install", async () => {
    const { token } = await account();
    const files = [{ name: "a.txt", bytes: 1 }];
    expect((await ask(token, { body: JSON.stringify({ app: "no-such-app", install: true, files }) })).status).toBe(422);
    expect((await ask(token, { body: JSON.stringify({ app: APP, files }) })).status).toBe(409);
  });
});
