// A program that puts a link in a folder's place while the box reads, lists or writes a file of ~/Sylo (the browser-box spec, rules 163 to 165, 205 and
// 212): the box stays in the folder it found. The swap is made by the box's own hook, the moment a folder was looked at, so nothing here is left to luck.
// POSIX alone, as the box is, so a Windows checkout skips it.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { COMPUTER_EDIT_MINOR, COMPUTER_PART_BYTES, readBoxComputerFiles, readBoxComputerStream } from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CallEnded, type RunningCall } from "./calls.ts";
import { Computer } from "./computer.ts";
import { HeldFolder } from "./computer-folder.ts";

const POSIX = process.platform !== "win32";

let root: string;
let folder: string;
/** A folder outside ~/Sylo, where a link leads: nothing in it may be read, named or changed. */
let outside: string;
let computer: Computer;
/** What a program does as the box holds the folder of this path for the nth time from now. */
let swap: { readonly path: string; nth: number; readonly make: () => void } | undefined;
let next = 1;

function call(op: string, args: Record<string, unknown>, over: Partial<RunningCall> = {}): Promise<string> {
  const running: RunningCall = {
    callId: `c${next++}`,
    op,
    args,
    deadline: Date.now() + 60_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: COMPUTER_EDIT_MINOR,
  };
  // Not a copy: a test may end a call's budget while it runs.
  return computer.call(Object.setPrototypeOf(over, running) as RunningCall);
}

const put = (name: string, text: string): Promise<string> =>
  call("computer_put", { name, part: 1, parts: 1, size: text.length, data: Buffer.from(text).toString("base64url") });

/** Moves the folder `path` of ~/Sylo away, to `moved` beside it, and puts a link to `to` in its place. */
function link(path: string, to = outside): () => void {
  return () => {
    renameSync(join(folder, path), join(root, "moved"));
    symlinkSync(to, join(folder, path));
  };
}

const moved = (...path: string[]): string => readFileSync(join(root, "moved", ...path), "utf8");

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof CallEnded ? error.code : undefined;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "sylo-computer-folder-test-"));
  folder = join(root, "home", "Sylo");
  outside = join(root, "outside");
  mkdirSync(join(folder, "app", "src"), { recursive: true });
  mkdirSync(join(outside, "src"), { recursive: true });
  swap = undefined;
  computer = new Computer({
    bare: true,
    folder,
    home: join(root, "home"),
    scratch: root,
    streams: { free: async () => 1e12 },
    held: async (path) => {
      if (swap?.path === path && --swap.nth === 0) {
        swap.make();
      }
    },
  });
  // The first call of a box sweeps ~/Sylo, which holds it once more than any later one.
  await call("computer_files", {});
});

afterEach(() => {
  computer.stop();
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!POSIX)("a link put in a folder's place while the box is at a file in it", () => {
  it("has a put written to the folder it found, whichever folder on the way is swapped", async () => {
    swap = { path: "app", nth: 1, make: link("app") };
    expect(await put("app/config.json", "new")).toBe('{"put":3}');
    expect(moved("config.json")).toBe("new");
    expect(readdirSync(outside, { recursive: true })).toEqual(["src"]);
  });

  it("has a put go on into a folder of the one it found, and make a missing one there", async () => {
    swap = { path: "app", nth: 1, make: link("app") };
    expect(await put("app/src/index.ts", "new")).toBe('{"put":3}');
    expect(moved("src", "index.ts")).toBe("new");
    rmSync(join(folder, "app"));
    renameSync(join(root, "moved"), join(folder, "app"));
    swap = { path: "app", nth: 1, make: link("app") };
    expect(await put("app/made/index.ts", "new")).toBe('{"put":3}');
    expect(moved("made", "index.ts")).toBe("new");
    expect(readdirSync(outside, { recursive: true })).toEqual(["src"]);
  });

  it("has a put refuse ~/Sylo itself as a link, and stay in the one it found when it is swapped", async () => {
    swap = { path: "", nth: 1, make: link("") };
    expect(await code(put("notes.md", "new"))).toBe("failed");
    expect(await code(put("notes.md", "new"))).toBe("failed");
    expect(readdirSync(outside, { recursive: true })).toEqual(["src"]);
    expect(readdirSync(join(root, "moved"))).toEqual(["app"]);
  });

  it("has an edit look at and replace the file of the folder it found", async () => {
    // The same bytes outside, so the last look before the move finds nothing changed there.
    writeFileSync(join(folder, "app", "a.env"), "port=1\n");
    writeFileSync(join(outside, "a.env"), "port=1\n");
    swap = { path: "app", nth: 2, make: link("app") };
    expect(await call("computer_put", { name: "app/a.env", before: "port=1", after: "port=2" })).toBe('{"found":1}');
    expect(readFileSync(join(outside, "a.env"), "utf8")).toBe("port=1\n");
    expect(moved("a.env")).toBe("port=2\n");
    expect(readdirSync(folder)).toEqual(["app"]);
  });

  it("has a file taken from the folder it found, never the one the link leads to", async () => {
    writeFileSync(join(folder, "app", "token"), "mine");
    writeFileSync(join(outside, "token"), "a sign-in");
    swap = { path: "app", nth: 1, make: link("app") };
    await call("computer_file", { path: "app/token" });
    expect(Buffer.from(decodeBase64url(await call("computer_take", { part: 1 })) ?? "").toString()).toBe("mine");
  });

  it("has a listing name nothing the link leads to", async () => {
    mkdirSync(join(folder, "a-first"));
    writeFileSync(join(folder, "app", "src", "index.ts"), "x");
    writeFileSync(join(outside, "sign-in"), "outside");
    writeFileSync(join(outside, "src", "sign-in"), "outside");
    // ~/Sylo was read, with `app` a folder in it, when the listing is in the folder before it.
    swap = { path: "a-first", nth: 1, make: link("app") };
    expect(await listed()).toEqual([]);
    rmSync(join(folder, "app"));
    renameSync(join(root, "moved"), join(folder, "app"));
    // `app` was read, with `src` a folder in it, and is still held when it is swapped.
    mkdirSync(join(folder, "app", "z-last"));
    swap = { path: "app/src", nth: 1, make: link("app") };
    writeFileSync(join(folder, "app", "z-last", "b.ts"), "x");
    mkdirSync(join(outside, "z-last"));
    writeFileSync(join(outside, "z-last", "sign-in"), "outside");
    expect(await listed()).toEqual(["app/src/index.ts", "app/z-last/b.ts"]);
  });
});

const listed = async (): Promise<string[] | undefined> => readBoxComputerFiles(await call("computer_files", {}))?.files.map((file) => file.path);

describe.skipIf(!POSIX)("the folders a listing holds", () => {
  let opened: number;
  let most: number;
  const now = new Set<HeldFolder>();

  beforeEach(() => {
    opened = 0;
    most = 0;
    now.clear();
    const open = HeldFolder.open.bind(HeldFolder);
    vi.spyOn(HeldFolder, "open").mockImplementation(async (path) => {
      const held = await open(path);
      const close = held.close.bind(held);
      vi.spyOn(held, "close").mockImplementation(() => {
        now.delete(held);
        return close();
      });
      opened += 1;
      now.add(held);
      most = Math.max(most, now.size);
      return held;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens each folder once, and holds no more of a chain of them the deeper it goes", async () => {
    const deep = Array.from({ length: 60 }, () => "d").join("/");
    mkdirSync(join(folder, deep), { recursive: true });
    writeFileSync(join(folder, deep, "end.txt"), "x");
    rmSync(join(folder, "app"), { recursive: true });
    expect(await listed()).toEqual([`${deep}/end.txt`]);
    expect([opened, most, now.size]).toEqual([61, 2, 0]);
  });

  it("holds a folder only while it has more to go to: of a wide tree the way down, not the width", async () => {
    for (let n = 0; n < 40; n++) {
      mkdirSync(join(folder, "app", "src", `p${n}`, "lib"), { recursive: true });
      writeFileSync(join(folder, "app", "src", `p${n}`, "lib", "x"), "x");
    }
    expect(await listed()).toHaveLength(40);
    // ~/Sylo, app, src, and a p and a lib in each of 40.
    expect([opened, most, now.size]).toEqual([83, 3, 0]);
  });

  it("stops where its call's budget ends or it is cancelled, and lets every folder go", async () => {
    for (const name of ["a", "b", "c"]) {
      mkdirSync(join(folder, "app", "src", name));
    }
    const past = { deadline: Date.now() + 60_000 };
    swap = { path: "app/src/a", nth: 1, make: () => Object.assign(past, { deadline: 0 }) };
    expect(await code(call("computer_files", {}, past))).toBe("budget");
    expect([opened, now.size]).toEqual([4, 0]);
    const stop = new AbortController();
    swap = { path: "app/src/a", nth: 1, make: () => stop.abort() };
    const ended = await call("computer_files", {}, { cancelled: stop.signal }).catch((error: unknown) => error);
    expect(ended instanceof CallEnded && ended.outcome).toBe("cancelled");
    expect([opened, now.size]).toEqual([8, 0]);
  });
});

it.skipIf(!POSIX)("goes through a folder it may not read, as by its path, and a listing passes over it alone", async () => {
  writeFileSync(join(folder, "app", "a.env"), "port=1");
  mkdirSync(join(folder, "z"));
  writeFileSync(join(folder, "z", "b.txt"), "x");
  chmodSync(join(folder, "app"), 0o300);
  try {
    expect(await put("app/new.txt", "new")).toBe('{"put":3}');
    expect(await call("computer_put", { name: "app/a.env", before: "port=1", after: "port=2" })).toBe('{"found":1}');
    expect(await call("computer_file", { path: "app/a.env" })).toBe('{"size":6,"parts":1}');
    // The superuser reads any folder, so only another user's listing passes it over.
    expect(await listed()).toEqual(process.getuid?.() === 0 ? ["app/a.env", "app/new.txt", "z/b.txt"] : ["z/b.txt"]);
  } finally {
    chmodSync(join(folder, "app"), 0o700);
  }
});

describe.skipIf(!POSIX)("another folder put in ~/Sylo's place while a stream comes", () => {
  const bytes = Buffer.alloc(COMPUTER_PART_BYTES + 1, 7);
  const part = (n: number, named: Record<string, unknown>): Promise<string> =>
    call("computer_put", {
      name: "deck.bin",
      part: n,
      parts: 2,
      size: bytes.length,
      data: bytes.subarray((n - 1) * COMPUTER_PART_BYTES, n * COMPUTER_PART_BYTES).toString("base64url"),
      ...named,
    });
  const begin = async (): Promise<string | undefined> =>
    readBoxComputerStream(await part(1, { sha256: createHash("sha256").update(bytes).digest("hex") }))?.stream;

  it("fails the stream at a link, and removes its file from the folder it was written in", async () => {
    writeFileSync(join(outside, "deck.bin"), "outside");
    const stream = await begin();
    link("")();
    expect(await code(part(2, { stream }))).toBe("failed");
    expect(readdirSync(join(root, "moved"))).toEqual(["app"]);
    expect(readFileSync(join(outside, "deck.bin"), "utf8")).toBe("outside");
  });

  it("moves and removes nothing through a link put there as the file is placed", async () => {
    writeFileSync(join(outside, "deck.bin"), "outside");
    const stream = await begin();
    swap = { path: "", nth: 1, make: link("") };
    expect(await code(part(2, { stream }))).toBe("failed");
    expect(readdirSync(join(root, "moved"))).toEqual(["app"]);
    expect(readFileSync(join(outside, "deck.bin"), "utf8")).toBe("outside");
  });

  it("places the file in the folder that is ~/Sylo when the last part comes", async () => {
    const stream = await begin();
    renameSync(folder, join(root, "moved"));
    mkdirSync(folder);
    expect(await part(2, { stream })).toBe(`{"put":${bytes.length}}`);
    expect(readFileSync(join(folder, "deck.bin")).equals(bytes)).toBe(true);
    expect(readdirSync(join(root, "moved"))).toEqual(["app"]);
  });
});

it.skipIf(!POSIX)("gives no path of a folder that was let go, as its descriptor's number may be another file's", async () => {
  const held = await HeldFolder.open(folder);
  await held.close();
  expect(() => held.at("notes.md")).toThrow("let go");
});
