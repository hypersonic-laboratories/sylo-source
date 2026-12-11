// Rebuilding notes from a reviewed plan, against a stand-in Sylo on a real local socket: what a plan changes, that a note rewritten keeps who
// wrote it, that a second run changes nothing, that a note changed since is left alone, and that an earlier export puts the notes back.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Credentials } from "./credentials.ts";
import { FAKE_AT, FakeSylo } from "./fake-sylo.ts";
import { LabClient } from "./lab-client.ts";
import { editNote, exportAll, type LabIo } from "./lab-commands.ts";
import { applyRebuild, draftRebuild, planRebuild, planUndo, REBUILD_FILE, rebuildPace } from "./lab-rebuild.ts";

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

const OAKLAND = [{ name: "Oakland", kind: "place" as const }];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lab-rebuild-"));
  fake = await FakeSylo.start([TOKEN]);
  fake.minor = PAGES_MINOR;
  fake.notes.push(
    { note: 4, version: 1, at: FAKE_AT, by: "you", text: "Bins go out on Tuesday" },
    { note: 3, version: 1, at: FAKE_AT, by: "sylo", text: "You prefer hardware 4." },
    {
      note: 2,
      version: 2,
      at: FAKE_AT,
      by: "sylo",
      text: "You live in Oakland. Cheapest options found: Total Wine has Chamisul at 6.49.",
      about: OAKLAND,
    },
    { note: 1, version: 1, at: FAKE_AT, by: "sylo", text: "Your favourite beer is Guinness.", topic: "Food and drink" },
  );
  fake.pages.push({
    page: "AAAAAAAAAAAAAAAAAAAAAA",
    address: "interest/soju",
    title: "Soju",
    version: 3,
    by: "you",
    at: FAKE_AT,
    size: 11,
    article: "# Soju",
  } as never);
  client = await LabClient.open({ url: fake.url, credentials, timeoutMs: 5000 });
  io = { client, home: dir, env: "local", account: "account-a" };
});

afterEach(async () => {
  client.close();
  await fake.stop();
  rmSync(dir, { recursive: true, force: true });
});

const PLAN = [
  { note: 1, version: 1, text: "Mira's favourite beer is Guinness." },
  { note: 2, version: 2, text: "Mira lives in Oakland." },
  { note: 3, version: 1, drop: true },
  { text: "Mira buys soju in Oakland.", about: OAKLAND },
  { address: "interest/soju", version: 3, drop: true },
];

async function exported(name: string, plan: unknown = PLAN): Promise<string> {
  const out = join(dir, name);
  await exportAll(io, out, ["notes", "pages"]);
  writeFileSync(join(out, REBUILD_FILE), JSON.stringify(plan));
  return out;
}

describe("a reviewed plan", () => {
  it("rewrites a note under its id, keeping who wrote it, its topic and subjects, and drops, adds and removes pages as it says", async () => {
    const plan = await planRebuild(io, await exported("export"));
    expect({ rewrite: plan.rewrite.length, drop: plan.drop.length, add: plan.add.length, pages: plan.dropPages.length }).toEqual({
      rewrite: 2,
      drop: 1,
      add: 1,
      pages: 1,
    });
    expect(await applyRebuild(io, plan)).toEqual({ pagesDropped: 1, pagesGone: 0, rewritten: 2, dropped: 1, added: 1 });
    const kept = (id: number) => fake.notes.find((note) => note.note === id);
    expect(kept(1)).toMatchObject({ by: "sylo", text: "Mira's favourite beer is Guinness.", topic: "Food and drink" });
    expect(kept(2)).toMatchObject({ by: "sylo", text: "Mira lives in Oakland.", about: OAKLAND });
    expect(kept(3)).toBeUndefined();
    expect(fake.notes.find((note) => note.text === "Mira buys soju in Oakland.")).toMatchObject({ by: "you" });
    expect(kept(4)).toMatchObject({ text: "Bins go out on Tuesday" });
    expect(fake.pages).toEqual([]);
  });

  it("counts a page already gone when it comes to remove it, and goes on", async () => {
    const plan = await planRebuild(io, await exported("export"));
    fake.pages.length = 0;
    expect(await applyRebuild(io, plan)).toEqual({ pagesDropped: 0, pagesGone: 1, rewritten: 2, dropped: 1, added: 1 });
  });

  it("waits out a Sylo busy with its minute's changes and sends again, a removal never twice", async () => {
    rebuildPace.busyWaitMs = 10;
    const plan = await planRebuild(io, await exported("export"));
    fake.busyNoteOps = 2;
    expect(await applyRebuild(io, plan)).toEqual({ pagesDropped: 1, pagesGone: 0, rewritten: 2, dropped: 1, added: 1 });
    expect(fake.notes.find((note) => note.note === 1)).toMatchObject({ by: "sylo", text: "Mira's favourite beer is Guinness." });
  });

  it("changes nothing when run again", async () => {
    const folder = await exported("export");
    await applyRebuild(io, await planRebuild(io, folder));
    const again = await planRebuild(io, folder);
    expect({ rewrite: again.rewrite.length, drop: again.drop.length, add: again.add.length, pages: again.dropPages.length, done: again.done }).toEqual({
      rewrite: 0,
      drop: 0,
      add: 0,
      pages: 0,
      done: 5,
    });
  });

  it("gives a rewritten note the subjects the plan names, or none, and is done once they are", async () => {
    const shop = [{ name: "Total Wine", kind: "place" as const }];
    const plan = [
      { note: 2, version: 2, text: "Mira lives in Oakland.", about: OAKLAND },
      { note: 1, version: 1, text: "Mira's favourite beer is Guinness.", about: shop },
      { note: 3, version: 1, text: "Mira prefers Hardware 4 on a Tesla.", about: [] },
    ];
    const two = fake.notes.findIndex((note) => note.note === 2);
    fake.notes[two] = { ...(fake.notes[two] as (typeof fake.notes)[number]), about: [...OAKLAND, ...shop] };
    const folder = await exported("export", plan);
    await applyRebuild(io, await planRebuild(io, folder));
    const kept = (id: number) => fake.notes.find((note) => note.note === id);
    expect(kept(2)?.about).toEqual(OAKLAND);
    expect(kept(1)?.about).toEqual(shop);
    expect(kept(3)?.about ?? []).toEqual([]);
    expect((await planRebuild(io, folder)).done).toBe(3);
  });

  it("leaves a note changed since the plan was read, and counts it", async () => {
    const folder = await exported("export");
    await editNote(io, { note: 1, version: 1 }, { text: "Your favourite beer is stout." });
    const plan = await planRebuild(io, folder);
    expect(plan.rewrite.map((each) => each.note)).toEqual([2]);
    expect(plan.changed).toBe(1);
  });
});

describe("undoing a rebuild", () => {
  it("puts back the notes an earlier export holds: words under the same id, and a dropped note again", async () => {
    const before = await exported("before");
    await applyRebuild(io, await planRebuild(io, before));
    const undo = await planUndo(io, before);
    expect({ rewrite: undo.rewrite.length, add: undo.add.length, drop: undo.drop.length }).toEqual({ rewrite: 2, add: 1, drop: 1 });
    await applyRebuild(io, undo);
    for (const note of JSON.parse(readFileSync(join(before, "notes.json"), "utf8")) as { text: string }[]) {
      expect(fake.notes.some((kept) => kept.text === note.text)).toBe(true);
    }
    expect(fake.notes.find((note) => note.note === 1)).toMatchObject({ by: "sylo", text: "Your favourite beer is Guinness." });
    expect(fake.notes.some((note) => note.text === "Mira buys soju in Oakland.")).toBe(false);
  });
});

describe("a first plan", () => {
  it("says what your Sylo wrote of the person by name, lists what holds more than one fact or an errand's results, and leaves the person's own", async () => {
    const folder = await exported("export", []);
    expect(draftRebuild(io, folder, "Mira")).toEqual({ rewrite: 2, review: 1 });
    const draft = JSON.parse(readFileSync(join(folder, REBUILD_FILE), "utf8")) as { note: number; text: string; review?: string }[];
    expect(draft.find((entry) => entry.note === 1)?.text).toBe("Mira's favourite beer is Guinness.");
    expect(draft.find((entry) => entry.note === 3)?.text).toBe("Mira prefers hardware 4.");
    expect(draft.find((entry) => entry.note === 2)?.review).toBe("more than one fact");
    expect(draft.some((entry) => entry.note === 4)).toBe(false);
  });
});
