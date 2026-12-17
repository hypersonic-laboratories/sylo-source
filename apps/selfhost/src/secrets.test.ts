import { describe, expect, it } from "vitest";
import { Refusal } from "./files.ts";
import { ROOT, USERS, VOLUME } from "./layout.ts";
import type { OwnDatabaseAnswer } from "./own-database.ts";
import {
  BACKEND_SECRETS,
  databaseFile,
  EDGE_SECRETS,
  ensureKeys,
  ensureServerKey,
  ensureUnlistedKey,
  envLine,
  envNames,
  KEY_FILES,
  type KeyDatabase,
  keepFile,
  RAN_HERE,
  type SecretsIo,
  type ServerKeyPublic,
} from "./secrets.ts";

/** A server key as the tool gives one: its seed, and the public parts the core computes from it, each standing apart by `n`. */
function serverKey(n: number): { readonly private: string; readonly public: ServerKeyPublic } {
  const text = (char: string) => `${char.repeat(42)}A`;
  return {
    private: text(String.fromCharCode(97 + n)),
    public: { identity: text("I"), server: text(String.fromCharCode(65 + n)), fingerprint: `K7MPQ-9WX4J-3HDRT-ZB8E${n}` },
  };
}

/** A volume in memory: each file with its owner and mode, how many times each key tool ran, and the folders that hold anything. */
function volume(
  existing: readonly string[] = [],
  empty: readonly string[] = [],
  texts: Readonly<Record<string, string>> = {},
  holding: readonly string[] = [],
) {
  const files = new Map<string, { text: string; owner: string; mode?: number }>(
    existing.map((path) => [path, { text: empty.includes(path) ? "" : (texts[path] ?? "kept"), owner: "?" }]),
  );
  const runs: string[] = [];
  const secured: string[] = [];
  let counter = 0;
  let made = 0;
  const io: SecretsIo = {
    exists: (path) => files.has(path),
    isEmpty: (path) => files.get(path)?.text === "",
    write: (path, text, owner, mode) => void files.set(path, { text, owner: owner.name, ...(mode === undefined ? {} : { mode }) }),
    secure: (path, owner) => {
      secured.push(`${path} ${owner.name}`);
    },
    keyTool: (tool, name) => {
      runs.push(tool);
      counter += 1;
      return Promise.resolve({ private: `${name}:private-${counter}`, public: { [name]: `public-${counter}` } });
    },
    randomHex: (bytes) => "a".repeat(bytes * 2),
    read: (path) => files.get(path)?.text ?? "",
    newServerKey: () => {
      runs.push("server-key new");
      made += 1;
      return Promise.resolve(serverKey(made));
    },
    serverKeyPublic: (seed) => {
      runs.push("server-key public");
      const n = seed.charCodeAt(0) - 97;
      return Promise.resolve(serverKey(n).public);
    },
    holdsAnything: (folder) => holding.includes(folder),
  };
  return { io, files, runs, secured };
}

/** The database inside the image, which its folder on the volume speaks for: never asked. */
const INSIDE: KeyDatabase = { kind: "inside" };

const keyLine = (n: number) => envLine("SERVER_KEY", serverKey(n).private);
const idLine = (n: number) => envLine("SERVER_KEY_ID", serverKey(n).public.server);

describe("the first start's secrets", () => {
  it("makes the session pair, the service key and the edge's token key once, each file its one reader's", async () => {
    const { io, files, runs } = volume();
    expect(await ensureKeys(io)).toBe("made");
    expect(runs).toEqual(["session-key", "service-key"]);
    const backend = files.get(KEY_FILES.backend);
    const edge = files.get(KEY_FILES.edge);
    expect(backend?.owner).toBe(USERS.backend.name);
    expect(edge?.owner).toBe(USERS.edge.name);
    expect(envNames(backend?.text ?? "")).toEqual([...BACKEND_SECRETS]);
    expect(envNames(edge?.text ?? "")).toEqual([...EDGE_SECRETS]);
    // The backend signs with the session key and checks the service key's public half; the edge holds the service key's private half.
    expect(backend?.text).toContain("SESSION_TOKEN_KEY='session-1:private-1'");
    expect(backend?.text).toContain(`SERVICE_KEYS='{"edge-1":"public-2"}'`);
    expect(edge?.text).toContain("EDGE_SERVICE_KEY='edge-1:private-2'");
    expect(edge?.text).toContain(`SESSION_TOKEN_KEYS='{"session-1":"public-1"}'`);
    expect(backend?.text).not.toContain("private-2");
    expect(edge?.text).not.toContain("private-1");
    expect(edge?.text).toContain(`HOME_TOKEN_KEY='${"a".repeat(64)}'`);
  });

  it("keeps them at every later start, each given its one reader and its owner-only mode again", async () => {
    const { io, runs, secured, files } = volume([KEY_FILES.backend, KEY_FILES.edge]);
    expect(await ensureKeys(io)).toBe("kept");
    expect(runs).toEqual([]);
    expect(secured).toEqual([`${KEY_FILES.backend} ${USERS.backend.name}`, `${KEY_FILES.edge} ${USERS.edge.name}`]);
    expect(files.get(KEY_FILES.backend)?.text).toBe("kept");
  });

  it("stops the start on an empty key file, naming it, rather than starting a process with no key", async () => {
    const { io, runs } = volume([KEY_FILES.backend, KEY_FILES.edge], [KEY_FILES.edge]);
    await expect(ensureKeys(io)).rejects.toThrow(Refusal);
    await expect(ensureKeys(io)).rejects.toThrow(`${KEY_FILES.edge} is empty`);
    expect(runs).toEqual([]);
    const database = volume([KEY_FILES.database], [KEY_FILES.database]);
    expect(() => keepFile(database.io, KEY_FILES.database, USERS.backend)).toThrow(`${KEY_FILES.database} is empty`);
    const kept = volume([KEY_FILES.database]);
    keepFile(kept.io, KEY_FILES.database, USERS.backend);
    expect(kept.secured).toEqual([`${KEY_FILES.database} ${USERS.backend.name}`]);
  });

  it("remakes both files when either is gone, as each names keys the other's reader checks", async () => {
    const { io, files, runs } = volume([KEY_FILES.backend]);
    expect(await ensureKeys(io)).toBe("made");
    expect(runs).toHaveLength(2);
    expect(files.get(KEY_FILES.backend)?.text).toContain("SESSION_TOKEN_KEY=");
  });

  it("writes values in single quotes, which sh and Node's --env-file both take as they are, and refuses one they couldn't", () => {
    expect(envLine("SERVICE_KEYS", '{"edge-1":"abc"}')).toBe(`SERVICE_KEYS='{"edge-1":"abc"}'\n`);
    expect(() => envLine("A", "it's")).toThrow(/quote/);
    expect(() => envLine("A", "two\nlines")).toThrow();
    expect(() => envLine("lower", "x")).toThrow();
    expect(databaseFile("b".repeat(64))).toBe(`DATABASE_URL='postgres://sylo:${"b".repeat(64)}@%2Frun%2Fsylo%2Fpostgres/sylo'\n`);
  });
});

describe("the backend's key for unlisted addresses' challenges", () => {
  it("is made when the volume lacks it, its file the backend's alone, on a new volume and on one set up before there was one", async () => {
    const fresh = volume();
    await ensureKeys(fresh.io);
    expect(ensureUnlistedKey(fresh.io)).toBe("made");
    const made = fresh.files.get(KEY_FILES.unlisted);
    expect([made?.owner, made?.mode, made?.text]).toEqual([USERS.backend.name, undefined, `UNLISTED_CHALLENGE_KEY='${"a".repeat(64)}'\n`]);
    // A volume an earlier image set up: its keys and the server's identity, and no file for this key.
    const kept = [KEY_FILES.backend, KEY_FILES.edge, KEY_FILES.server, KEY_FILES.serverId, KEY_FILES.database];
    const earlier = volume(kept);
    expect(await ensureKeys(earlier.io)).toBe("kept");
    expect(ensureUnlistedKey(earlier.io)).toBe("made");
    expect(earlier.runs).toEqual([]);
    expect(kept.map((path) => earlier.files.get(path)?.text)).toEqual(kept.map(() => "kept"));
    expect(envNames(earlier.files.get(KEY_FILES.unlisted)?.text ?? "")).toEqual(["UNLISTED_CHALLENGE_KEY"]);
  });

  it("is kept at every later start, given its reader and mode again, and stops the start by name when empty", () => {
    const { io, files, secured } = volume([KEY_FILES.unlisted]);
    expect(ensureUnlistedKey(io)).toBe("kept");
    expect([files.get(KEY_FILES.unlisted)?.text, secured]).toEqual(["kept", [`${KEY_FILES.unlisted} ${USERS.backend.name}`]]);
    const emptied = volume([KEY_FILES.unlisted], [KEY_FILES.unlisted]);
    expect(() => ensureUnlistedKey(emptied.io)).toThrow(`${KEY_FILES.unlisted} is empty`);
  });
});

describe("the server's identity key", () => {
  it("is made once by the core, the seed the edge's alone and the id public beside it, the key written first", async () => {
    const { io, files, runs } = volume();
    expect(await ensureServerKey(io, INSIDE)).toEqual({ state: "made", key: serverKey(1).public });
    expect(runs).toEqual(["server-key new"]);
    expect([...files.keys()]).toEqual([KEY_FILES.server, KEY_FILES.serverId]);
    expect(files.get(KEY_FILES.server)).toEqual({ text: keyLine(1), owner: USERS.edge.name });
    expect(files.get(KEY_FILES.serverId)).toEqual({ text: idLine(1), owner: ROOT.name, mode: 0o644 });
    expect(files.get(KEY_FILES.serverId)?.text).not.toContain(serverKey(1).private);
  });

  it("is kept at every later start, never made again: given its reader and mode, its public parts read from it by the core", async () => {
    const { io, files, runs, secured } = volume(
      [KEY_FILES.server, KEY_FILES.serverId],
      [],
      { [KEY_FILES.server]: keyLine(1), [KEY_FILES.serverId]: idLine(1) },
      RAN_HERE.map((written) => written.folder),
    );
    expect(await ensureServerKey(io, INSIDE)).toEqual({ state: "kept", key: serverKey(1).public });
    expect(runs).toEqual(["server-key public"]);
    expect(secured).toEqual([`${KEY_FILES.server} ${USERS.edge.name}`]);
    expect(files.get(KEY_FILES.server)?.text).toBe(keyLine(1));
    expect(files.get(KEY_FILES.serverId)).toEqual({ text: idLine(1), owner: ROOT.name, mode: 0o644 });
  });

  it("writes its id again when only the id is gone, as a start cut short between the two leaves it", async () => {
    const { io, files } = volume([KEY_FILES.server], [], { [KEY_FILES.server]: keyLine(2) });
    expect((await ensureServerKey(io, INSIDE)).state).toBe("kept");
    expect(files.get(KEY_FILES.serverId)?.text).toBe(idLine(2));
  });

  it("stops the start, never making another, when the key is gone from a volume that had one or that a server ran on, naming what is there", async () => {
    // Postgres's cluster among them: the backend makes an account before the edge makes its object, so objects alone can be empty while accounts exist.
    expect(RAN_HERE.map((written) => written.folder)).toEqual([VOLUME.postgres, VOLUME.objects, VOLUME.blobs, VOLUME.caddy]);
    for (const [where, made] of [
      [KEY_FILES.serverId, volume([KEY_FILES.serverId], [], { [KEY_FILES.serverId]: idLine(1) })],
      // The files folder alone is the one case said otherwise (below).
      ...RAN_HERE.filter((written) => written.folder !== VOLUME.blobs).map((written) => [written.folder, volume([], [], {}, [written.folder])] as const),
    ] as const) {
      await expect(ensureServerKey(made.io, INSIDE), where).rejects.toThrow(Refusal);
      await expect(ensureServerKey(made.io, INSIDE), where).rejects.toThrow(`${KEY_FILES.server}) is gone, but a server ran on this volume`);
      await expect(ensureServerKey(made.io, INSIDE), where).rejects.toThrow(`: ${where} holds its `);
      await expect(ensureServerKey(made.io, INSIDE), where).rejects.toThrow("Restore it from a backup of this volume.");
      expect(made.runs, where).toEqual([]);
      expect(made.files.has(KEY_FILES.server), where).toBe(false);
    }
  });

  it("offers to move files out only when the files folder alone holds something, and never names a folder only a server writes in that offer", async () => {
    const refusal = async (made: ReturnType<typeof volume>) =>
      ensureServerKey(made.io, INSIDE).then(
        () => "",
        (error: unknown) => (error as Error).message,
      );
    // The files folder alone may be a disk mounted there with files of its own: what was found, then each case with its condition first.
    const filesOnly = volume([], [], {}, [VOLUME.blobs, VOLUME.keys]);
    expect(await refusal(filesOnly)).toBe(
      "This server's identity key (/data/keys/server.env) is missing, and /data/blobs is not empty: that is where a server keeps people's files. " +
        "If this server ever held accounts, restore /data/keys/server.env and /data/keys/server-id.env from a backup of this volume: " +
        "without them its accounts can't be opened. " +
        "If this volume is new and the files in /data/blobs are your own (a disk mounted there that wasn't empty), move them out of it and start again.",
    );
    expect(filesOnly.runs).toEqual([]);
    // A folder only a server writes, alone or beside the files folder: the words before, which name the first folder found and nothing to move or empty.
    const serverOnly = [VOLUME.postgres, VOLUME.objects, VOLUME.caddy];
    for (const folders of [...serverOnly.map((folder) => [folder]), ...serverOnly.map((folder) => [VOLUME.blobs, folder])]) {
      const said = await refusal(volume([], [], {}, folders));
      const named = RAN_HERE.find((written) => folders.includes(written.folder))?.folder ?? "";
      expect(said, folders.join(" ")).toContain(`is gone, but a server ran on this volume: ${named} holds its `);
      expect(said, folders.join(" ")).toContain("Restore it from a backup of this volume.");
      expect(said, folders.join(" ")).not.toMatch(/move|empty/i);
      for (const other of RAN_HERE.map((written) => written.folder).filter((folder) => folder !== named)) {
        expect(said, folders.join(" ")).not.toContain(other);
      }
    }
    // A kept id is never a new volume's, whatever the folders hold.
    for (const folders of [[], [VOLUME.blobs]]) {
      const kept = await refusal(volume([KEY_FILES.serverId], [], { [KEY_FILES.serverId]: idLine(1) }, folders));
      expect(kept).toContain(`${KEY_FILES.serverId} holds its key's id`);
      expect(kept).not.toMatch(/move|empty/i);
    }
  });

  it("is made on a volume no server ran on, the session keys of a first start cut short before it included", async () => {
    const { io, files } = volume([KEY_FILES.backend, KEY_FILES.edge], [], {}, [VOLUME.keys]);
    expect((await ensureServerKey(io, INSIDE)).state).toBe("made");
    expect(files.get(KEY_FILES.serverId)?.text).toBe(idLine(1));
  });

  it("stops the start on a key file of another key than the one this server was made with, or of none, and on an empty one", async () => {
    const swapped = volume([KEY_FILES.server, KEY_FILES.serverId], [], { [KEY_FILES.server]: keyLine(3), [KEY_FILES.serverId]: idLine(1) });
    await expect(ensureServerKey(swapped.io, INSIDE)).rejects.toThrow("another key than the one this server was made with");
    expect(swapped.files.get(KEY_FILES.serverId)?.text).toBe(idLine(1));
    for (const text of [envLine("SERVER_KEY", "short"), "garbage", `${keyLine(1)}${keyLine(2)}`]) {
      const broken = volume([KEY_FILES.server], [], { [KEY_FILES.server]: text });
      await expect(ensureServerKey(broken.io, INSIDE), text).rejects.toThrow(`${KEY_FILES.server} holds no server key`);
      expect(broken.runs, text).toEqual([]);
    }
    // Its own words: removing it makes no new key while its id stays, and a new volume is a new server to every app set up for this one.
    for (const [what, made] of [
      ["empty", volume([KEY_FILES.server, KEY_FILES.serverId], [KEY_FILES.server], { [KEY_FILES.serverId]: idLine(1) })],
      ["of no key", volume([KEY_FILES.server], [], { [KEY_FILES.server]: "garbage" })],
      ["swapped", swapped],
    ] as const) {
      const refused = await ensureServerKey(made.io, INSIDE).then(
        () => "",
        (error: unknown) => (error instanceof Refusal ? error.message : "not a refusal"),
      );
      expect(refused, what).toContain("Restore it from a backup of this volume.");
      expect(refused, what).toContain("every app set up for this one stops and shows that the server changed");
      expect(refused, what).not.toContain("remove it");
    }
    const empty = volume([KEY_FILES.server], [KEY_FILES.server]);
    await expect(ensureServerKey(empty.io, INSIDE)).rejects.toThrow(`${KEY_FILES.server} is empty: it is this server's identity key`);
    expect(empty.runs).toEqual([]);
    expect(empty.secured).toEqual([]);
  });

  it("is never touched by the session and service keys' remaking: those two files alone are made again", async () => {
    const { io, files } = volume([KEY_FILES.backend, KEY_FILES.server, KEY_FILES.serverId], [], {
      [KEY_FILES.server]: keyLine(1),
      [KEY_FILES.serverId]: idLine(1),
    });
    expect(await ensureKeys(io)).toBe("made");
    expect(files.get(KEY_FILES.server)?.text).toBe(keyLine(1));
    expect(files.get(KEY_FILES.serverId)?.text).toBe(idLine(1));
  });
});

describe("the server's identity key, on a database of the person's own", () => {
  /** The person's own database, answering `answer` each time it is asked, each ask written into `runs` beside the key tools' runs. */
  function own(answer: OwnDatabaseAnswer, runs: string[] = []): { readonly database: KeyDatabase; readonly runs: string[] } {
    const ask = () => {
      runs.push(`asked: ${answer.database}`);
      return Promise.resolve(answer);
    };
    return { database: { kind: "own", ask }, runs };
  }

  const refusalOf = (made: ReturnType<typeof volume>, database: KeyDatabase) =>
    ensureServerKey(made.io, database).then(
      () => "",
      (error: unknown) => (error instanceof Refusal ? error.message : "not a refusal"),
    );

  it("is made on a new volume once the database answered that no server used it, asked before the core makes the key", async () => {
    const made = volume();
    expect(await ensureServerKey(made.io, own({ database: "new" }, made.runs).database)).toEqual({ state: "made", key: serverKey(1).public });
    expect(made.runs).toEqual(["asked: new", "server-key new"]);
    expect(made.files.get(KEY_FILES.serverId)?.text).toBe(idLine(1));
  });

  it("stops a new volume's start on a database a server's migrations ran on, making no key and saying what to do", async () => {
    const made = volume([KEY_FILES.backend, KEY_FILES.edge], [], {}, [VOLUME.keys]);
    const said = await refusalOf(made, own({ database: "used", version: 48 }, made.runs).database);
    expect(said).toBe(
      "This server's identity key (/data/keys/server.env) is missing, and your database (DATABASE_URL) already belongs to a server: the backend's " +
        "migrations ran there (version 48), and every account in it belongs to that server's key. " +
        "If this is that server, restore /data/keys/server.env and /data/keys/server-id.env from a backup of its volume and start again. " +
        "If the database is meant to be new, point DATABASE_URL at an empty database. A new key here would make another server: every app set up " +
        "for the one that used this database would stop and show that the server changed, and the accounts in it couldn't be opened.",
    );
    expect(made.runs).toEqual(["asked: used"]);
    expect(made.files.has(KEY_FILES.server)).toBe(false);
    expect(made.files.has(KEY_FILES.serverId)).toBe(false);
  });

  it("makes no key on a guess: a database it couldn't ask stops the start, in words that say why and what to change", async () => {
    for (const [answer, words] of [
      [{ database: "unreachable", code: "ECONNREFUSED" }, ["didn't answer (ECONNREFUSED)", "DATABASE_TLS=verify", "The next start asks again."]],
      [{ database: "unreachable", code: "none" }, ["didn't answer (no error code)"]],
      [{ database: "refused", code: "28P01" }, ["refused the connection (SQLSTATE 28P01: the user or password in DATABASE_URL is wrong)"]],
      [{ database: "refused", code: "3D000" }, ["(SQLSTATE 3D000: the database DATABASE_URL names doesn't exist: make it, empty, first)"]],
      [{ database: "refused", code: "XX000" }, ["refused the connection (SQLSTATE XX000)."]],
      [
        { database: "misconfigured", variables: "DATABASE_TLS,DATABASE_URL", details: "DATABASE_TLS: a unix socket carries no TLS" },
        ["DATABASE_TLS and DATABASE_URL can't be read as the backend reads them: DATABASE_TLS: a unix socket carries no TLS.", "Fix it and start again."],
      ],
    ] as const) {
      const made = volume();
      const said = await refusalOf(made, own(answer, made.runs).database);
      for (const word of [...words, "it couldn't ask, so the start stops here and has made no key"]) {
        expect(said, answer.database).toContain(word);
      }
      expect(made.runs, answer.database).toEqual([`asked: ${answer.database}`]);
      expect(made.files.size, answer.database).toBe(0);
    }
  });

  it("keeps a kept key without asking, and leaves a volume's own refusals as they are, the database never asked", async () => {
    const asking: KeyDatabase = { kind: "own", ask: () => Promise.reject(new Error("the database was asked")) };
    const kept = volume([KEY_FILES.server, KEY_FILES.serverId], [], { [KEY_FILES.server]: keyLine(1), [KEY_FILES.serverId]: idLine(1) });
    expect(await ensureServerKey(kept.io, asking)).toEqual({ state: "kept", key: serverKey(1).public });
    const idOnly = volume([KEY_FILES.serverId], [], { [KEY_FILES.serverId]: idLine(1) });
    expect(await refusalOf(idOnly, asking)).toContain(`${KEY_FILES.serverId} holds its key's id`);
    for (const written of RAN_HERE) {
      expect(await refusalOf(volume([], [], {}, [written.folder]), asking), written.folder).toContain(written.folder);
    }
    const swapped = volume([KEY_FILES.server, KEY_FILES.serverId], [], { [KEY_FILES.server]: keyLine(3), [KEY_FILES.serverId]: idLine(1) });
    expect(await refusalOf(swapped, asking)).toContain("another key than the one this server was made with");
  });
});
