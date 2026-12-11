// The home folder kept between starts, in real boxes (the browser-box spec, rules 171 to 180): a backup of a home with files in ~/Sylo and
// a sign-in in ~/.claude streams out to a stand-in for the edge's route, while a browser call made during it answers at once; a fresh box
// restores it and finds both, and none of the names a backup leaves out; and a backup that comes back cut short or changed leaves that home as
// it was. The test plays your Sylo, with the crypto core in this process. Each box runs the stand-in as root on its own loopback, where
// `home.sylo.internal` resolves. It starts two boxes in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1 (and
// `pnpm --filter @sylo/browser box build` first).
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { type BoxHomeStatus, boxHomeLineOps, HOME_ROUTE_HOST, readBoxHomeBegun, readBoxHomeKey, readBoxHomeStatus } from "@sylo/protocol/box/ops";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type StartedBox, startBox, stopBox } from "../box.ts";
import { docker, ENABLED, IMAGE, RUN_LABEL, Sylo, settle } from "./e2e.ts";
import { type TestSylo, testSylo } from "./home-sylo.ts";

// biome-ignore lint/style/noProcessEnv: CI keeps the boxes after the tests, so a failure's logs can be read from them.
const KEEP = process.env.SYLO_BOX_KEEP === "1";
const BACKUP_BOX = "sylo-home-e2e";
const RESTORE_BOX = "sylo-home-restore-e2e";
const STEP_MS = 180_000;
const HOME = "/home/neko";

/**
 * The edge's route as rule 173 has it, run as root on the box's loopback port 80, its object and uploads in root's folder: what it takes,
 * the token and whether a restore reads the object whole, cut short or with a byte changed, come from a file the test writes before each call.
 */
const STAND_IN = `import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const store = "/root/home-store";
mkdirSync(store + "/uploads", { recursive: true, mode: 0o700 });
let next = 1;
const read = (request) => new Promise((resolve) => { const chunks = []; request.on("data", (c) => chunks.push(c)); request.on("end", () => resolve(Buffer.concat(chunks))); });
createServer(async (request, response) => {
  const body = await read(request);
  const now = JSON.parse(readFileSync("/root/home-route.json", "utf8"));
  const answer = (status, json) => response.writeHead(status, json ? { "content-type": "application/json" } : {}).end(json ? JSON.stringify(json) : undefined);
  if (request.headers.authorization !== "Bearer " + now.token) return answer(401);
  const path = (request.url || "").split("/").filter(Boolean).map(decodeURIComponent);
  if (request.method === "GET" && path.join("/") === "restore") {
    if (now.mode !== "restore") return answer(409);
    if (!existsSync(store + "/object")) return answer(404);
    let bytes = Buffer.from(readFileSync(store + "/object"));
    if (now.serve === "cut") bytes = bytes.subarray(0, bytes.length - 40);
    if (now.serve === "changed") bytes[Math.floor(bytes.length / 2)] ^= 1;
    return response.writeHead(200, { "content-length": bytes.length }).end(bytes);
  }
  if (now.mode !== "backup") return answer(409);
  if (request.method === "POST" && path.length === 1 && path[0] === "backup") {
    const upload = "u" + next++;
    mkdirSync(store + "/uploads/" + upload);
    return answer(200, { upload });
  }
  const folder = store + "/uploads/" + path[1];
  if (path[0] !== "backup" || !/^u[0-9]+$/.test(path[1] || "") || !existsSync(folder)) return answer(404);
  if (request.method === "PUT" && path.length === 3) {
    await new Promise((resolve) => setTimeout(resolve, now.delayMs || 0));
    writeFileSync(folder + "/" + Number(path[2]), body);
    return answer(200, { etag: "tag-" + path[2] });
  }
  if (request.method === "POST" && path.length === 3 && path[2] === "end") {
    const whole = Buffer.concat(JSON.parse(body.toString("utf8")).parts.map((part) => readFileSync(folder + "/" + part.n)));
    writeFileSync(store + "/object", whole);
    rmSync(folder, { recursive: true });
    return answer(200, { size: whole.length });
  }
  if (request.method === "DELETE" && path.length === 2) {
    rmSync(folder, { recursive: true, force: true });
    return answer(204);
  }
  answer(404);
}).listen(80, "127.0.0.1");
`;

interface RouteSetting {
  readonly token: string;
  readonly mode: "backup" | "restore";
  readonly serve?: "whole" | "cut" | "changed";
  readonly delayMs?: number;
}

/** A box on Docker's own bridge, `home.sylo.internal` its own loopback, with the route's stand-in answering there. */
async function boxWithRoute(name: string, ports: { port: number; udpPort: number; brokerPort: number }): Promise<StartedBox> {
  const box = await startBox({
    name,
    image: IMAGE,
    ...ports,
    hosts: { [HOME_ROUTE_HOST]: "127.0.0.1" },
    ...(RUN_LABEL === undefined ? {} : { label: RUN_LABEL }),
  });
  await docker(["exec", "-i", "-u", "root", name, "sh", "-c", "umask 077 && cat > /root/home-route.mjs"], STAND_IN);
  await route(name, { token: "none", mode: "backup" });
  await docker(["exec", "-d", "-u", "root", name, "/usr/local/bin/node", "/root/home-route.mjs"]);
  const ask = "require('node:http').get('http://127.0.0.1:80/', (r) => process.exit(r.statusCode === 401 ? 0 : 1)).on('error', () => process.exit(1))";
  for (let tries = 0; tries < 40; tries++) {
    if (
      await docker(["exec", "-u", "root", name, "/usr/local/bin/node", "-e", ask]).then(
        () => true,
        () => false,
      )
    ) {
      return box;
    }
    await settle(250);
  }
  throw new Error("the route's stand-in never answered");
}

function route(name: string, setting: RouteSetting): Promise<string> {
  return docker(["exec", "-i", "-u", "root", name, "sh", "-c", "umask 077 && cat > /root/home-route.json"], JSON.stringify(setting));
}

/** A shell command as the box's user, in its home, and how it ended. */
function shell(name: string, command: string): Promise<string> {
  return docker(["exec", "-u", "neko", "-e", `HOME=${HOME}`, "-w", HOME, name, "sh", "-c", `${command} 2>&1; echo "exit=$?"`]);
}

const newToken = (): string => encodeBase64url(randomBytes(32));

/** The broker's last log lines: content-free, ops, codes and sizes, for a failure's message. */
function brokerLog(name: string): Promise<string> {
  return docker(["exec", name, "tail", "-n", "40", "/var/log/neko/broker.log"]).catch((error: unknown) => String(error));
}

describe.skipIf(!ENABLED)("the home folder kept between starts", () => {
  let you: TestSylo;
  let backupBox: StartedBox | undefined;
  let restoreBox: StartedBox | undefined;
  let backupSylo: Sylo | undefined;
  let restoreSylo: Sylo | undefined;
  let kept: Extract<BoxHomeStatus, { state: "backed_up" }> | undefined;
  let object: Buffer | undefined;
  let scratch: string;

  async function status(sylo: Sylo): Promise<BoxHomeStatus> {
    const read = readBoxHomeStatus(await sylo.done("home_status"));
    if (read === undefined) {
      throw new Error("home_status answered what rule 177 doesn't give");
    }
    return read;
  }

  async function settled(sylo: Sylo, name: string): Promise<BoxHomeStatus> {
    for (let tries = 0; tries < 600; tries++) {
      const now = await status(sylo);
      if (now.state !== "backing_up" && now.state !== "restoring") {
        return now;
      }
      await settle(250);
    }
    const log = await docker(["exec", name, "tail", "-n", "30", "/var/log/neko/broker.log"]).catch((error: unknown) => String(error));
    throw new Error(`the home's work never ended. The broker's log:\n${log}`);
  }

  /** A restore of the object the restore box's route holds, its header wrapped again by your Sylo to a new restore key of the box's. */
  async function restore(token: string): Promise<BoxHomeStatus> {
    if (restoreSylo === undefined || kept === undefined || object === undefined) {
      throw new Error("no backup to restore");
    }
    const key = readBoxHomeKey(await restoreSylo.done("home_key"));
    if (key === undefined) {
      throw new Error("home_key answered no restore key");
    }
    const header = you.rewrap(object.subarray(0, kept.header), decodeBase64url(kept.backup) ?? new Uint8Array(), key);
    expect(readBoxHomeBegun(await restoreSylo.done("home_restore", { header: encodeBase64url(header), token }))).toBe(kept.backup);
    return settled(restoreSylo, RESTORE_BOX);
  }

  beforeAll(async () => {
    // A box left by an earlier run holds its ports; only these two names are ours to remove.
    await stopBox(BACKUP_BOX).catch(() => undefined);
    await stopBox(RESTORE_BOX).catch(() => undefined);
    you = await testSylo();
    scratch = await mkdtemp(join(tmpdir(), "sylo-home-e2e-"));
    backupBox = await boxWithRoute(BACKUP_BOX, { port: 20_660, udpPort: 20_661, brokerPort: 20_662 });
    backupSylo = new Sylo(backupBox.brokerUrl, backupBox.secret);
    await backupSylo.hello;
  }, 240_000);

  // CI keeps a box for its logs only when a test of this file failed: two boxes left up for nothing slow the runner the next files share.
  let failed = false;
  afterEach((context) => {
    failed ||= context.task.result?.state === "fail";
  });

  afterAll(async () => {
    backupSylo?.close();
    restoreSylo?.close();
    await rm(scratch, { recursive: true, force: true });
    if (!(KEEP && failed)) {
      await stopBox(BACKUP_BOX).catch(() => undefined);
      await stopBox(RESTORE_BOX).catch(() => undefined);
    }
  }, 60_000);

  it(
    "lists the home's ops at the box's minor",
    async () => {
      const hello = await (backupSylo as Sylo).hello;
      expect(hello.minor).toBe(BOX_MINOR);
      expect(hello.ops).toEqual(expect.arrayContaining([...boxHomeLineOps]));
    },
    STEP_MS,
  );

  it(
    "streams a backup of ~/Sylo and a sign-in out to the route in sealed parts, and a browser call made during it answers at once",
    async () => {
      const sylo = backupSylo as Sylo;
      const seeded = await shell(
        BACKUP_BOX,
        [
          "mkdir -p Sylo/deep .claude .cache profile",
          "printf 'kept between starts' > Sylo/notes.md",
          `printf '{"claudeAiOauth":"fake"}' > .claude/.credentials.json`,
          "printf 'a cache' > .cache/left-out",
          "printf 'planted' > profile/left-out",
          // Bytes that don't compress, so the backup goes in several parts of 8 MiB, each of which the stand-in takes its time over.
          "head -c 20000000 /dev/urandom > Sylo/deep/noise.bin",
        ].join(" && "),
      );
      expect(seeded).toBe("exit=0\n");
      const token = newToken();
      await route(BACKUP_BOX, { token, mode: "backup", delayMs: 3000 });
      const begun = readBoxHomeBegun(await sylo.done("home_backup", { kem: you.workspace.kem, pk: encodeBase64url(you.workspace.pk), token }));
      expect(begun).toBeDefined();
      // The call answers while the backup is still under way (its parts are held 3 s): that the backup is still backing up after it is the proof,
      // where a bound on the call's own time would measure the runner.
      await sylo.done("observe");
      expect((await status(sylo)).state).toBe("backing_up");
      const ended = await settled(sylo, BACKUP_BOX);
      if (ended.state !== "backed_up") {
        throw new Error(`the backup ended ${JSON.stringify(ended)}. The broker's log:
${await brokerLog(BACKUP_BOX)}`);
      }
      expect(ended.backup).toBe(begun);
      kept = ended;
      await docker(["cp", `${BACKUP_BOX}:/root/home-store/object`, join(scratch, "object")]);
      object = await readFile(join(scratch, "object"));
      expect(object.length).toBe(ended.size);
      expect(object.includes("kept between starts")).toBe(false);
    },
    STEP_MS,
  );

  it(
    "restores it in a fresh box, which finds both, and none of the names a backup leaves out",
    async () => {
      restoreBox = await boxWithRoute(RESTORE_BOX, { port: 20_670, udpPort: 20_671, brokerPort: 20_672 });
      restoreSylo = new Sylo(restoreBox.brokerUrl, restoreBox.secret);
      await restoreSylo.hello;
      await docker(["exec", "-u", "root", RESTORE_BOX, "mkdir", "-p", "/root/home-store"]);
      await docker(["cp", join(scratch, "object"), `${RESTORE_BOX}:/root/home-store/object`]);
      const token = newToken();
      await route(RESTORE_BOX, { token, mode: "restore", serve: "whole" });
      const restored = await restore(token);
      if (restored.state !== "restored") {
        throw new Error(`the restore ended ${JSON.stringify(restored)}. The broker's log:
${await brokerLog(RESTORE_BOX)}`);
      }
      expect(restored).toMatchObject({ state: "restored", backup: kept?.backup, size: kept?.size });
      expect(await shell(RESTORE_BOX, "cat Sylo/notes.md")).toBe("kept between startsexit=0\n");
      // biome-ignore lint/security/noSecrets: a made-up sign-in of the test's own, not a secret.
      expect(await shell(RESTORE_BOX, "cat .claude/.credentials.json")).toBe('{"claudeAiOauth":"fake"}exit=0\n');
      expect(await shell(RESTORE_BOX, "stat -c '%U %s' Sylo/notes.md Sylo/deep/noise.bin")).toBe("neko 19\nneko 20000000\nexit=0\n");
      expect(await shell(RESTORE_BOX, "test ! -e .cache/left-out && test ! -e profile/left-out && test -d profile")).toBe("exit=0\n");
      expect(await shell(RESTORE_BOX, "ls -a | grep -c '^.sylo-home-'")).toBe("0\nexit=1\n");
    },
    STEP_MS,
  );

  it(
    "leaves the home as it was when the backup comes back cut short or with a byte changed",
    async () => {
      expect(await shell(RESTORE_BOX, "printf 'this start' > Sylo/after.md")).toBe("exit=0\n");
      for (const serve of ["cut", "changed"] as const) {
        const token = newToken();
        await route(RESTORE_BOX, { token, mode: "restore", serve });
        const ended = await restore(token);
        expect(ended).toMatchObject({ state: "failed", op: "restore", code: "refused" });
        expect(await shell(RESTORE_BOX, "cat Sylo/after.md Sylo/notes.md")).toBe("this startkept between startsexit=0\n");
        expect(await shell(RESTORE_BOX, "ls -a | grep -c '^.sylo-home-'")).toBe("0\nexit=1\n");
      }
    },
    STEP_MS,
  );
});
