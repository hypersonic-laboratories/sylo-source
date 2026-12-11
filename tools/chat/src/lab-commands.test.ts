// The lab commands against a stand-in Sylo on a real local socket: what they read into a folder, what they change, and what they refuse.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Credentials } from "./credentials.ts";
import { FAKE_AT, FakeSylo } from "./fake-sylo.ts";
import { LabClient, LabFailure } from "./lab-client.ts";
import {
  addNote,
  applyImport,
  BUSY_TRIES,
  BUSY_WAIT_MS,
  editNote,
  editPage,
  exportAll,
  exportFolder,
  type LabIo,
  pageFile,
  planImport,
  readNotes,
  readRuns,
  removeNotes,
  removePage,
  runsNamed,
} from "./lab-commands.ts";
import { journal, labJournalFile } from "./lab-store.ts";

const TOKEN = "lab-token";
let fake: FakeSylo;
let dir: string;
let client: LabClient;
let io: LabIo;

const credentials: Credentials = {
  source: "a lab device",
  userId: "lab-user",
  token: () => Promise.resolve(TOKEN),
  signer: () => Promise.resolve({ session: () => undefined }),
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lab-commands-"));
  fake = await FakeSylo.start([TOKEN]);
  fake.minor = PAGES_MINOR;
  fake.notes.push(
    { note: 2, version: 1, at: FAKE_AT, by: "you", text: "Bins go out on Tuesday" },
    { note: 1, version: 1, at: FAKE_AT, by: "sylo", text: "Ana's birthday is 12 May", topic: "People" },
  );
  fake.pages.push({
    page: "AAAAAAAAAAAAAAAAAAAAAA",
    address: "person/ana",
    title: "Ana",
    version: 3,
    by: "sylo",
    at: FAKE_AT,
    size: 11,
    article: "# Ana\n\nA friend.",
  } as never);
  client = await LabClient.open({ url: fake.url, credentials, timeoutMs: 5000 });
  io = { client, home: dir, env: "local", account: "account-a" };
});

afterEach(async () => {
  client.close();
  await fake.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("the runs an export reads", () => {
  it("are every run a task's message or a journal entry names, each once, in the order first named", () => {
    const thread = [
      { seq: 1, text: "hi" },
      { seq: 2, runId: "run-b" },
      { seq: 3, runId: "run-a" },
      { seq: 4, runId: "run-b" },
    ];
    const days = [
      { day: "2026-10-22", entries: [{ id: "j2", ref: { run: "run-c" } }, { id: "j1", ref: { run: "run-a" } }, { id: "j0" }] },
      { day: "2026-10-21" },
    ];
    expect(runsNamed(thread, days)).toEqual(["run-b", "run-a", "run-c"]);
    expect(runsNamed([], [])).toEqual([]);
  });
});

describe("reading each run's detail", () => {
  interface Minute {
    readonly reader: LabClient;
    readonly paused: number[];
    readonly pause: (ms: number) => Promise<void>;
  }

  /**
   * A client whose Sylo carries out `ops` reads in a minute and answers `busy` past them (client protocol, rule 150), its minute counted by the pauses the
   * export makes: what any Sylo does to an export of more runs than its minute holds, with nothing running.
   */
  function minuteOf(ops: number): Minute {
    const events: { readonly kind: string; readonly opId: string }[] = [];
    const paused: number[] = [];
    let taken: number[] = [];
    let now = 0;
    const readRunDetail = (opId: string, runId: string): readonly never[] => {
      taken = taken.filter((at) => now - at < 60_000);
      if (taken.length >= ops) {
        events.push({ kind: "journal_result", opId, outcome: "refused", code: "busy" } as { kind: string; opId: string });
      } else {
        taken.push(now);
        events.push({ kind: "run_detail", opId, detail: { type: "run_detail", opId, runId, title: runId } } as { kind: string; opId: string });
      }
      return [];
    };
    const reader = {
      session: { takesJournal: true, readRunDetail },
      apply: () => undefined,
      of: (kind: string) => events.filter((event) => event.kind === kind),
      until: <T>(_what: string, check: () => T | undefined): Promise<T> => Promise.resolve(check() as T),
    } as unknown as LabClient;
    const pause = (ms: number): Promise<void> => {
      paused.push(ms);
      now += ms;
      return Promise.resolve();
    };
    return { reader, paused, pause };
  }

  it("asks again for a run it was answered busy for once the minute has room, so the newest runs of a long export are read too", async () => {
    const { reader, paused, pause } = minuteOf(3);
    const ids = ["r1", "r2", "r3", "r4", "r5"];
    const runs = (await readRuns(reader, ids, pause)) as { runId: string; unavailable?: string }[];
    expect(runs.map((run) => run.runId)).toEqual(ids);
    expect(runs.filter((run) => run.unavailable !== undefined)).toEqual([]);
    expect(paused.length).toBeGreaterThan(0);
    expect(paused.every((ms) => ms === BUSY_WAIT_MS)).toBe(true);
  });

  it("lists a run as busy only once its tries are spent", async () => {
    const { reader, paused, pause } = minuteOf(0);
    expect(await readRuns(reader, ["r1"], pause)).toEqual([{ runId: "r1", unavailable: "busy" }]);
    expect(paused).toHaveLength(BUSY_TRIES - 1);
  });
});

describe("reading everything into a folder", () => {
  it("writes the notes and pages at mode 600 in a folder of mode 700, and says only how many", async () => {
    const out = join(dir, "export");
    const counts = await exportAll(io, out, ["notes", "pages"]);
    expect(counts).toEqual({ notes: 2, pages: 1 });
    expect(statSync(out).mode & 0o777).toBe(0o700);
    for (const file of ["notes.json", "pages.json", "manifest.json", join("pages", pageFile("person/ana", "AAAAAAAAAAAAAAAAAAAAAA"))]) {
      expect(statSync(join(out, file)).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(readFileSync(join(out, "notes.json"), "utf8")).map((note: { text: string }) => note.text)).toContain("Bins go out on Tuesday");
    expect(readFileSync(join(out, "pages", "person__ana.md"), "utf8")).toBe("# Ana\n\nA friend.");
    expect(JSON.stringify(counts)).not.toContain("Ana");
  });

  it("never makes a file name from an address of an odd shape", () => {
    expect(pageFile("person/ana", "AAAAAAAAAAAAAAAAAAAAAA")).toBe("person__ana.md");
    expect(pageFile("../../etc/passwd", "AAAAAAAAAAAAAAAAAAAAAA")).toBe("page-AAAAAAAAAAAAAAAAAAAAAA.md");
    expect(pageFile("a/b/c", "x/../y")).toBe("page-xy.md");
  });

  it("says a part is unavailable rather than failing the others", async () => {
    const counts = await exportAll(io, join(dir, "export"), ["todos", "notes"]);
    expect(counts.notes).toBe(2);
    expect(counts.todos).toBe("unavailable");
  });

  it("refuses a folder that already holds something else, and reuses one an export made", async () => {
    const other = join(dir, "other");
    mkdirSync(other);
    writeFileSync(join(other, "thing.txt"), "x");
    expect(() => exportFolder(other)).toThrow(LabFailure);
    const out = join(dir, "export");
    await exportAll(io, out, ["notes"]);
    expect(exportFolder(out)).toBe(out);
  });
});

describe("changing the account the way a device does", () => {
  it("adds, edits and removes a note, each under the version it listed, and journals each without its words", async () => {
    expect((await addNote(io, "Passport in the blue drawer")).outcome).toBe("done");
    const added = (await readNotes(client)).notes.find((note) => note.text === "Passport in the blue drawer");
    expect(added).toBeDefined();
    const target = { note: added?.note ?? 0, version: added?.version ?? 0 };
    expect((await editNote(io, target, { text: "Passport in the red drawer" })).outcome).toBe("done");
    expect(fake.notes.some((note) => note.text === "Passport in the red drawer")).toBe(true);
    const edited = (await readNotes(client)).notes.find((note) => note.note === target.note);
    expect((await removeNotes(io, [{ note: target.note, version: edited?.version ?? 0 }])).outcome).toBe("done");
    expect(fake.notes.some((note) => note.text.includes("Passport"))).toBe(false);
    const lines = readFileSync(labJournalFile(dir, "local"), "utf8").trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).verb)).toEqual(["note.add", "note.edit", "note.remove"]);
    expect(readFileSync(labJournalFile(dir, "local"), "utf8")).not.toContain("Passport");
    expect(statSync(labJournalFile(dir, "local")).mode & 0o777).toBe(0o600);
  });

  it("refuses to edit a note your Sylo didn't list", async () => {
    await expect(editNote(io, { note: 99, version: 1 }, { text: "x" })).rejects.toThrow(/isn't in the notes/);
  });

  it("refuses a change made on a version that is no longer current, and writes nothing", async () => {
    const before = JSON.stringify(fake.notes);
    expect(await editNote(io, { note: 2, version: 7 }, { text: "overwritten" })).toEqual({ outcome: "refused", code: "changed" });
    expect(await removeNotes(io, [{ note: 2, version: 7 }])).toEqual({ outcome: "refused", code: "changed" });
    expect(JSON.stringify(fake.notes)).toBe(before);
    expect((await editPage(io, "person/ana", "# overwritten", 2)).code).toBe("changed");
    expect((await removePage(io, "person/ana", 2)).code).toBe("changed");
    expect(fake.pages).toHaveLength(1);
    expect((await editPage(io, "person/ana", "# Ana\n\nEdited.", 3)).outcome).toBe("done");
  });
});

describe("importing", () => {
  it("takes only a folder exported from this account in this environment", async () => {
    const out = join(dir, "export");
    await exportAll(io, out, ["notes"]);
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({ tool: "sylo-chat-lab", env: "local", account: "account-a" });
    await expect(planImport(io, out)).resolves.toBeDefined();
    await expect(planImport({ ...io, env: "staging" }, out)).rejects.toThrow(/export again from this account/);
    await expect(planImport({ ...io, account: "account-b" }, out)).rejects.toThrow(/export again from this account/);
    const { account: _account, ...old } = manifest;
    writeFileSync(join(out, "manifest.json"), JSON.stringify(old));
    await expect(planImport(io, out)).rejects.toBeInstanceOf(LabFailure);
    rmSync(join(out, "manifest.json"));
    await expect(planImport(io, out)).rejects.toBeInstanceOf(LabFailure);
    writeFileSync(join(out, "manifest.json"), '{"name":"a web app"}');
    await expect(planImport(io, out)).rejects.toBeInstanceOf(LabFailure);
  });

  it("plans only what was edited in the folder and is still at the version the export read, and changes nothing", async () => {
    const out = join(dir, "export");
    await exportAll(io, out, ["notes", "pages"]);
    const exported = JSON.parse(readFileSync(join(out, "notes.json"), "utf8")) as { note: number; text: string }[];
    const changed = exported.map((note) => (note.note === 2 ? { ...note, text: "Bins go out on Wednesday" } : note));
    writeFileSync(join(out, "notes.json"), JSON.stringify([{ text: "A new fact", topic: "Home" }, { text: "Bins go out on Tuesday" }, ...changed]));
    writeFileSync(join(out, "pages", "person__ana.md"), "# Ana\n\nA friend, changed.");
    writeFileSync(join(out, "pages", "person__bo.md"), "# Bo");
    const plan = await planImport(io, out);
    expect(plan.addNotes).toEqual([{ text: "A new fact", topic: "Home" }]);
    expect(plan.editNotes).toEqual([{ note: 2, version: 1, text: "Bins go out on Wednesday" }]);
    expect(plan.editPages).toEqual([{ address: "person/ana", version: 3, article: "# Ana\n\nA friend, changed." }]);
    expect(plan.skipped).toEqual({ notes: 1, pages: 1, changed: 0 });
    expect(fake.notes).toHaveLength(2);
  });

  it("leaves alone what changed since the export, so an old export never writes over newer work", async () => {
    const out = join(dir, "export");
    await exportAll(io, out, ["notes", "pages"]);
    writeFileSync(join(out, "pages", "person__ana.md"), "# Ana\n\nMy edit.");
    const page = fake.pages[0] as { version: number; article: string };
    page.version = 4;
    page.article = "# Ana\n\nSomeone else's newer edit.";
    const note = fake.notes.find((each) => each.note === 2);
    if (note !== undefined) {
      note.version = 2;
      note.text = "Bins go out on Friday";
    }
    const plan = await planImport(io, out);
    expect(plan.editPages).toEqual([]);
    expect(plan.editNotes).toEqual([]);
    expect(plan.skipped.changed).toBe(2);
    expect((await applyImport(io, plan)).refused).toBeUndefined();
    expect(page.article).toBe("# Ana\n\nSomeone else's newer edit.");
  });

  it("applies a plan under the exported versions", async () => {
    const out = join(dir, "export");
    await exportAll(io, out, ["notes", "pages"]);
    writeFileSync(join(out, "pages", "person__ana.md"), "# Ana\n\nMy edit.");
    expect(await applyImport(io, await planImport(io, out))).toEqual({ notes: 0, pages: 1 });
    expect((fake.pages[0] as { article: string }).article).toBe("# Ana\n\nMy edit.");
  });

  it("refuses a notes file that isn't a list, without a word of it", async () => {
    const out = join(dir, "export");
    await exportAll(io, out, ["notes"]);
    writeFileSync(join(out, "notes.json"), '{"text": "private words"}');
    const error = await planImport(io, out).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LabFailure);
    expect(String((error as Error).message)).not.toContain("private");
    writeFileSync(join(out, "notes.json"), '[{"text": "private words"');
    expect(String(((await planImport(io, out).catch((caught: unknown) => caught)) as Error).message)).not.toContain("private");
  });
});

describe("the folder is not a way to write elsewhere", () => {
  it("doesn't take a folder with a manifest of its own for an earlier export", () => {
    const other = join(dir, "web-project");
    mkdirSync(other);
    writeFileSync(join(other, "manifest.json"), '{"name":"a web app"}');
    expect(() => exportFolder(other)).toThrow(LabFailure);
  });

  it("refuses a git work tree", () => {
    const repo = join(dir, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    expect(() => exportFolder(join(repo, "out"))).toThrow(/git work tree/);
  });

  it("writes through no link, and reads through none", async () => {
    const out = join(dir, "export");
    await exportAll(io, out, ["notes"]);
    const target = join(dir, "victim.txt");
    writeFileSync(target, "keep me");
    rmSync(join(out, "notes.json"));
    symlinkSync(target, join(out, "notes.json"));
    expect((await exportAll(io, out, ["notes"])).notes).toBe("unavailable");
    expect(readFileSync(target, "utf8")).toBe("keep me");
    await expect(planImport(io, out)).rejects.toThrow();
  });
});

describe("the journal", () => {
  it("never throws when it can't be written", () => {
    expect(() => journal("/nonexistent/\0/home", "local", { at: 1, verb: "x", outcome: "done" })).not.toThrow();
  });
});
