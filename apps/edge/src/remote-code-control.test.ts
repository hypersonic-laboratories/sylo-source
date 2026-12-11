// The control of every session in Code, whoever started it (change `lab-code-control`), end to end in workerd on the scripted code host: a session the person started at
// their computer reads as fully as one the Sylo started, is found by search whether or not it is archived, and is archived, renamed, deleted and messaged like Code does.
import { describe, expect, it } from "vitest";
import { withBench } from "./remote-bench.ts";
import { FOLDER } from "./test-remote.ts";

const ID = "0a1b2c3d-0000-4000-8000-0000000000c1";
const OLD = "0a1b2c3d-0000-4000-8000-0000000000c2";
const WORDS = ["you said: Fix the apps tab", "says: I changed the tab bar.", "says: Should I also rename the old Remote strings, or leave them?"];
const sessions = [
  // Its newest raw transcript lines are the program's own bookkeeping, which a host describes in no words.
  { session: ID, folder: FOLDER, first: "Fix the apps tab", state: "waiting" as const, minutes: 14, lines: WORDS, bookkeeping: 5 },
];
const transcripts = [
  {
    session: OLD,
    folder: FOLDER,
    entries: [{ line: 1, role: "claude" as const, at: "2026-10-12 09:30", text: "The zebra migration is blocked on the vault" }],
  },
];

describe("sylo remote: any session of theirs", () => {
  it("status and read give a session the person started their last message, not only its state and a line count", async () => {
    await withBench({ sessions }, async (bench) => {
      bench.verdict = "other";
      // A read (as the model's first look) leaves the cursor at the end of the raw lines, where the next tail starts.
      expect(await bench.exec(`sylo remote read --session ${ID}`)).toContain("Should I also rename the old Remote strings");
      const status = await bench.exec(`sylo remote status --session ${ID}`);
      expect(status).toContain("Should I also rename the old Remote strings, or leave them?");
      expect(status).not.toContain("couldn't be read");
    });
  });

  it("archives, unarchives, renames and deletes a session it did not start, and search still finds an archived one", async () => {
    await withBench({ sessions, transcripts }, async (bench) => {
      bench.verdict = "other";
      await bench.exec("sylo remote list");
      expect(await bench.exec(`sylo remote mark --session ${ID} --set archived`)).toContain(`Archived ${ID}.`);
      expect(await bench.exec("sylo remote list")).toContain(", archived");
      expect(await bench.exec("sylo remote status")).not.toContain(ID);
      expect(await bench.exec('sylo remote search --query "zebra migration"')).toContain(OLD);
      expect(await bench.exec(`sylo remote read --session ${ID}`)).toContain("Should I also rename");
      expect(await bench.exec(`sylo remote mark --session ${ID} --set unarchived`)).toContain(`Unarchived ${ID}.`);
      expect(await bench.exec("sylo remote list")).not.toContain(", archived");
      expect(await bench.exec(`sylo remote mark --session ${ID} --name "Apps tab"`)).toContain(`Renamed ${ID}.`);
      expect(await bench.exec("sylo remote list")).toContain('"Apps tab"');
      expect(await bench.exec(`sylo remote mark --session ${ID} --set deleted`)).toContain("transcript stays");
      expect(await bench.exec("sylo remote list")).not.toContain(ID);
    });
  });

  it("search reaches every session the computer lists, an archived one included, not only planted transcripts", async () => {
    await withBench({ sessions }, async (bench) => {
      bench.verdict = "other";
      await bench.exec("sylo remote list");
      await bench.exec(`sylo remote mark --session ${ID} --set archived`);
      const found = await bench.exec('sylo remote search --query "tab bar"');
      expect(found).toContain("Searched 1 sessions");
      expect(found).toContain(ID);
    });
  });

  it("shows mark on the remote page the model reads", async () => {
    await withBench({ sessions }, async (bench) => {
      expect(await bench.exec("sylo help remote")).toContain("mark [write]");
    });
  });

  it("a read of a long session ends on its newest message", async () => {
    const many = Array.from({ length: 80 }, (_, index) => (index % 2 === 0 ? `you said: step ${index}` : `says: did step ${index}`));
    many.push("says: All done, the newest line.");
    await withBench(
      { sessions: [{ session: ID, folder: FOLDER, first: "Fix the apps tab", state: "waiting" as const, minutes: 14, lines: many }] },
      async (bench) => {
        bench.verdict = "other";
        const read = await bench.exec(`sylo remote read --session ${ID}`);
        expect(read.split("\n").filter((line) => line.includes("newest line"))).toHaveLength(1);
        expect(read.indexOf("newest line")).toBeGreaterThan(read.indexOf("did step 79"));
        expect(await bench.exec(`sylo remote status --session ${ID}`)).toContain("All done, the newest line.");
      },
    );
  });
});
