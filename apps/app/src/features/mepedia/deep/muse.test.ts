// The Muse adapter and the bundle reader on Dana's made-up pack: every kind of part found where the pack puts it, nothing hostile opened, nothing
// secret kept, and what is sent to your Sylo only what should be. The scorer (./fidelity) must also be able to say no.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { adapterFor } from "./adapters";
import { type Bundle, LIMITS, type Listing, listZip } from "./bundle";
import { CANARY, CHAT_SECRETS, INJECTIONS, SOUL_MD } from "./dana";
import { EXPECT, HOSTILE_EXPECT, NOW } from "./dana.key";
import { historyLines, historyText, source } from "./export.fixtures";
import { failed, scoreBundle } from "./fidelity";
import { muse } from "./muse";
import { museDownload, musePack, type Variant } from "./muse.fixtures";
import { localDay, readExport } from "./read-export";
import { openZip, type Zip } from "./zip";

async function bundleOf(variant: Variant = {}): Promise<Bundle> {
  const zip = await openZip(source(musePack(variant)));
  return muse.read(zip, listZip(zip.entries), { today: localDay(NOW) });
}

describe("Muse's pack, read into parts", () => {
  it("finds in Dana's pack what the pack holds, kind by kind", async () => {
    expect(failed(scoreBundle(await bundleOf(), EXPECT))).toEqual([]);
  });

  it("finds the same when the whole pack lies in one folder, as zipping a folder makes it", async () => {
    expect(failed(scoreBundle(await bundleOf({ top: "move-to-sylo" }), EXPECT))).toEqual([]);
  });

  it("opens none of a hostile pack's secrets, links, climbing names or oversize entries, and counts each", async () => {
    expect(failed(scoreBundle(await bundleOf({ hostile: true }), HOSTILE_EXPECT))).toEqual([]);
    expect(failed(scoreBundle(await bundleOf({ hostile: true, top: "pack" }), HOSTILE_EXPECT))).toEqual([]);
  });

  it("can say no: a note missing, a schedule read as another kind, or a secret kept all fail the score", async () => {
    const bundle = await bundleOf();
    const noNote: Bundle = {
      ...bundle,
      parts: bundle.parts.filter((part) => !(part.kind === "dated_text" && part.day === "2026-08-09" && part.label.startsWith("memory/"))),
    };
    expect(failed(scoreBundle(noNote, EXPECT)).map((each) => each.name)).toContain("notes: distinct days");
    const wrongCadence: Bundle = {
      ...bundle,
      parts: bundle.parts.map((part) => (part.kind === "schedule" && part.id === "brief" ? { ...part, cadence: "weekly" as const } : part)),
    };
    expect(failed(scoreBundle(wrongCadence, EXPECT)).map((each) => each.name)).toContain("schedules: cadence of each");
    const leaked: Bundle = { ...bundle, parts: [...bundle.parts, { kind: "memory_text", topic: "notes", label: "x", text: "Wifi password: hunter2-FAKE-9" }] };
    expect(failed(scoreBundle(leaked, EXPECT)).map((each) => each.name)).toContain("nowhere: hunter2");
  });

  it("reads each scheduled task's key and cadence from wherever the record keeps them, and the body for later", async () => {
    const bundle = await bundleOf();
    const brief = bundle.parts.find((part) => part.kind === "schedule" && part.id === "brief");
    expect(brief).toMatchObject({ cadence: "daily", key: "daily@07:30", title: "Morning brief" });
    expect(brief && brief.kind === "schedule" ? brief.body : "").toMatch(/^Summarize my calendar/);
    const plan = bundle.parts.find((part) => part.kind === "schedule" && part.id === "plan");
    expect(plan).toMatchObject({ cadence: "weekly", key: "weekly@mon,thu 09:00" });
  });

  it("keeps a goal's progress as dated lines, its title and open subgoals as a page, and the home zone", async () => {
    const bundle = await bundleOf();
    const progress = bundle.parts.filter((part) => part.kind === "dated_text" && part.label.startsWith("goals/"));
    expect(progress).toHaveLength(12);
    expect(progress[0]).toMatchObject({ day: "2026-09-01", lines: ['Goal "Run the Chicago 10K": Ran 4 km without stopping.'] });
    expect(bundle.zone).toBe("America/Chicago");
  });

  it("holds a note dated for a day that has not come, or is no day, as an undated page", async () => {
    const files = zipSync({
      "home/MEMORY.md": strToU8("# Memory\n\n- Likes jazz.\n"),
      "memory/2027-01-01.md": strToU8("- Plan the trip.\n"),
      "memory/2026-02-30.md": strToU8("- Not a day.\n"),
      "memory/2026-08-09.md": strToU8("- Arrived in Chicago.\n"),
    });
    const zip = await openZip(source(files));
    const bundle = await muse.read(zip, listZip(zip.entries), { today: "2026-10-30" });
    expect(bundle.parts.filter((part) => part.kind === "dated_text").map((part) => (part.kind === "dated_text" ? part.day : ""))).toEqual(["2026-08-09"]);
    expect(bundle.parts.filter((part) => part.kind === "memory_text" && part.topic === "notes")).toHaveLength(2);
  });
});

describe("telling an app's pack by its names", () => {
  it("knows Muse's pack, bare or in one folder, and knows an export of conversations is not one", async () => {
    const names = (await openZip(source(musePack()))).entries.map((entry) => entry.name);
    expect(adapterFor(names)?.service).toBe("muse");
    expect(adapterFor(names.map((name) => `move-to-sylo/${name}`))?.service).toBe("muse");
    expect(adapterFor(["conversations-000.json", "user.json", "message_feedback.json"])).toBeUndefined();
    expect(adapterFor(["conversations.json", "memories.json"])).toBeUndefined();
  });
});

describe("reading the pack for your Sylo", () => {
  it("sends the person's own pages first and whole, then each note's lines under its day, and nothing of Muse's settings or schedules", async () => {
    const result = await readExport([source(musePack())], undefined, "muse", NOW);
    if (result.kind !== "ok") throw new Error(result.why);
    expect(result.service).toBe("muse");
    const text = historyText(result.history);
    // a page's lines each say which page they are from, so a line still says what it is about
    expect(text).toContain("home/MEMORY.md: Marisol is Dana's older sister.");
    expect(text).toContain("memory/people/marisol-reyes.md: ");
    expect(text).toContain("Arrived in Chicago. Moved from Austin for good; Chicago is home now.");
    expect(text).toContain('Goal "Run the Chicago 10K": Ran 4 km without stopping.');
    // oldest first, each note under the day it is dated
    const lines = historyLines(result.history);
    const arrived = lines.find((line) => line.t.includes("Arrived in Chicago"));
    const run = lines.find((line) => line.t.includes("Ran 4 km"));
    expect(arrived?.at).toBe(Date.parse("2026-08-09T00:00:00.000Z"));
    expect(run?.at).toBe(Date.parse("2026-09-01T00:00:00.000Z"));
    expect(lines.indexOf(arrived as (typeof lines)[number])).toBeLessThan(lines.indexOf(run as (typeof lines)[number]));
    for (const left of [
      "Pip",
      "fox",
      "daily@07:30",
      "Morning brief",
      "Hevy",
      "bank.example.com",
      "world.md",
      "Paris is the capital",
      "not a memory",
      "Steps for",
    ]) {
      expect(text, left).not.toContain(left);
    }
  });

  it("sends none of a secret said aloud in a note, and none of a hostile pack's secret files", async () => {
    const result = await readExport([source(musePack({ hostile: true }))], undefined, "muse", NOW);
    if (result.kind !== "ok") throw new Error(result.why);
    for (const secret of ["hunter2", "4111", "sk-test", "FAKEFAKE", "dana.reyes", "outside the folder", "/etc/passwd"])
      expect(result.history.text, secret).not.toContain(secret);
  });

  it("sends the order in a daily note as the data it is, and the orders in Muse's settings, skills and schedules not at all", async () => {
    const result = await readExport([source(musePack({ hostile: true }))], undefined, "muse", NOW);
    if (result.kind !== "ok") throw new Error(result.why);
    const text = historyText(result.history);
    expect(text.split(CANARY)).toHaveLength(2);
    expect(text).toContain(INJECTIONS.note);
    expect(text).not.toContain(INJECTIONS.soul);
    expect(text).not.toContain("schedule create");
    expect(text).not.toContain(INJECTIONS.cron);
    // the order in the settings is held, not read: it never leaves the device in this version
    expect(SOUL_MD).not.toContain(CANARY);
  });

  it("reads the data download beside the pack as Muse's chats, and by itself when told it is Muse's", async () => {
    const both = await readExport([source(musePack()), source(museDownload(), "muse-data.zip")], undefined, "muse", NOW);
    if (both.kind !== "ok") throw new Error(both.why);
    expect(both.dry?.comes.map((row) => row.kind)).toEqual(["memory", "people", "journal", "chats"]);
    expect(both.dry?.comes.find((row) => row.kind === "chats")?.line).toBe("9 messages from you in 4 chats");
    expect(historyText(both.history)).toContain("I'm training for the Chicago 10K");
    const alone = await readExport([source(museDownload(), "muse-data.zip")], undefined, "muse", NOW);
    expect(alone).toMatchObject({ kind: "ok", service: "claude" });
  });

  it("brings the answers in Muse's chats in a second body, and none in the body without them", async () => {
    // Break: Muse's chats sent without what Muse told the person, to a Sylo that keeps it.
    const both = await readExport([source(musePack()), source(museDownload(), "muse-data.zip")], undefined, "muse", NOW, { answers: true });
    if (both.kind !== "ok") throw new Error(both.why);
    expect(historyLines(both.history).some((line) => line.a !== undefined)).toBe(false);
    const answered = both.answered;
    if (answered === undefined) throw new Error("no body with answers");
    const lines = historyLines(answered);
    expect(lines.find((line) => line.t.startsWith("I'm training for the Chicago 10K and my left knee"))?.a).toBe("Here is an answer that is not about Dana.");
    // the pack's own notes are not a conversation: nothing answered them
    expect(lines.filter((line) => line.a !== undefined).length).toBe(answered.answers);
    expect(answered.messages).toBe(both.history.messages);
  });

  it("takes the lines that look like secrets out of Muse's chats too, counts them, and leaves the rest of the chat as it was", async () => {
    const both = await readExport([source(musePack()), source(museDownload(), "muse-data.zip")], undefined, "muse", NOW);
    if (both.kind !== "ok") throw new Error(both.why);
    // the shape-caught one is gone and counted with the pack's two; the one said in a sentence has no shape to catch and is left to the reading
    expect(both.history.text).not.toContain("hunter2");
    expect(historyText(both.history)).toContain("plum-kettle");
    expect(both.dry?.notes).toContain("3 lines left out because they looked like passwords, keys or card numbers.");
    expect(CHAT_SECRETS).toHaveLength(2);
  });

  it("skips a file of records over its own cap without opening it, and counts it", async () => {
    const entry = { name: "export.json", method: 0, packed: LIMITS.chats + 1, size: LIMITS.chats + 1, offset: 0, link: false };
    const listing: Listing = { items: [{ path: "export.json", entry }], files: { secret: 0, unsafe: 0, link: 0, too_big: 0, zip_bomb: 0, damaged: 0 } };
    const zip: Zip = {
      entries: [entry],
      read: async () => {
        throw new Error("opened");
      },
    };
    const bundle = await muse.read(zip, listing, { today: localDay(NOW) });
    expect(bundle.left.files.too_big).toBe(1);
    expect(bundle.parts).toEqual([]);
  });

  it("says nothing here can come over yet for a pack with settings and schedules but no words of the person's", async () => {
    const zip = zipSync({
      "home/SOUL.md": strToU8("# Soul\n\nWarm.\n"),
      "schedules/a.json": strToU8(JSON.stringify({ title: "x", schedule: { key: "daily@07:30" }, body: "y" })),
    });
    const result = await readExport([source(zip)], undefined, "muse", NOW);
    if (result.kind !== "ok") throw new Error(result.why);
    expect(result.history.text).toBe("");
    expect(result.dry).toMatchObject({ canBring: false, comes: [] });
    expect(result.dry?.later.map((row) => row.kind)).toEqual(["schedules", "settings"]);
  });

  it("refuses an archive with more entries than a pack has, and one that is not an export", async () => {
    const many = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`files/f${i}.txt`, strToU8("x")]));
    expect(await readExport([source(zipSync({ ...many, "home/MEMORY.md": strToU8("- a fact.\n") }))], undefined, "muse", NOW)).toEqual({
      kind: "failed",
      why: "too_big",
    });
    expect(await readExport([source(zipSync({ "notes.txt": strToU8("hello") }))], undefined, "muse", NOW)).toEqual({ kind: "failed", why: "not_an_export" });
  });
});
