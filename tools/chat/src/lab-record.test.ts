// The record rig reads your Sylo's record newest first, keeps only the sign-in lines, and says when entries were lost before it read them.

import { readFileSync } from "node:fs";
import type { DiagnosticsEntry } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import {
  CHECK_RULES,
  checkRuns,
  groupByRun,
  linesOfThread,
  type PageOf,
  parseRecordText,
  type RecordLine,
  readRecord,
  runHeader,
  threadTagOf,
} from "./lab-record.ts";

const AT = 1_800_000_000_000;

function entry(n: number, event = "box.signin", step = `s${n}`): DiagnosticsEntry {
  return { n, at: AT + n * 1_000, event, fields: { step } };
}

/** A record of the entries given (any order), served newest first in pages of `size`, from below `before`. */
function pagesOf(entries: readonly DiagnosticsEntry[], size = 3): PageOf {
  const newestFirst = [...entries].sort((a, b) => b.n - a.n);
  return async (before) => {
    const rest = before === undefined ? newestFirst : newestFirst.filter((each) => each.n < before);
    return { entries: rest.slice(0, size), more: rest.length > size, version: "v1" };
  };
}

const range = (from: number, to: number): DiagnosticsEntry[] => Array.from({ length: to - from + 1 }, (_, i) => entry(from + i));

/** The tag of the thread id `thread-1`, as the edge's `signinThreadTag` writes it (the same vector is in its test). */
const THREAD_VECTOR = "666a06";

describe("reading the record", () => {
  it("keeps only box.signin lines, oldest first, across pages", async () => {
    const entries = [entry(1), entry(2, "box.run"), entry(3), entry(4, "box.run"), entry(5), entry(6), entry(7)];
    const read = await readRecord(pagesOf(entries), {});
    expect(read.lines.map((line) => line.n)).toEqual([1, 3, 5, 6, 7]);
    expect(read.lines.every((line) => line.fields.step !== undefined)).toBe(true);
    expect(read.newest).toBe(7);
    expect(read.version).toBe("v1");
    expect(read.gap).toBe(false);
  });

  it("stops at the entry it was told it had (after), reading nothing older", async () => {
    const read = await readRecord(pagesOf(range(1, 9)), { after: 6 });
    expect(read.lines.map((line) => line.n)).toEqual([7, 8, 9]);
    expect(read.gap).toBe(false);
  });

  it("stops at the time it was told (sinceMs), reading nothing older", async () => {
    const read = await readRecord(pagesOf(range(1, 9)), { sinceMs: AT + 6_000 });
    expect(read.lines.map((line) => line.n)).toEqual([6, 7, 8, 9]);
    expect(read.gap).toBe(false);
  });

  it("reads sign-in lines whose numbers are not consecutive (the other events between them are a class of their own)", async () => {
    const read = await readRecord(pagesOf([...range(1, 3), ...range(5, 8)]), { after: 0 });
    expect(read.lines.map((line) => line.n)).toEqual([1, 2, 3, 5, 6, 7, 8]);
    expect(read.gap).toBe(false);
  });

  it("reads back to the time it was told across 40 pages, and says there is a gap when the pages ran out before it", async () => {
    const entries = range(1, 2600);
    const whole = await readRecord(pagesOf(entries, 64), { sinceMs: AT + 1_000 });
    expect(whole.lines).toHaveLength(2600);
    expect(whole.gap).toBe(false);
    const short = await readRecord(pagesOf(range(1, 4000), 64), { sinceMs: AT });
    expect(short.gap).toBe(true);
  });

  it("says there is a gap when the whole record was read and it held as many sign-in lines as it keeps", async () => {
    const read = await readRecord(pagesOf(range(100, 3099), 64), { sinceMs: AT });
    expect(read.lines).toHaveLength(3000);
    expect(read.gap).toBe(true);
  });

  it("has no gap when the oldest entry read is after + 1", async () => {
    const read = await readRecord(pagesOf(range(5, 8)), { after: 4 });
    expect(read.gap).toBe(false);
  });

  it("reads nothing from an empty record", async () => {
    const read = await readRecord(pagesOf([]), { after: 3 });
    expect(read).toEqual({ lines: [], newest: undefined, version: "v1", gap: false });
  });
});

describe("a run's lines together", () => {
  const at = (minutes: number): string => new Date(AT + minutes * 60_000).toISOString();
  const line = (n: number, run: string, step: string, minutes: number): RecordLine => ({ n, at: at(minutes), fields: { step, run } });

  it("groups by run=, keeps the order the runs began, and shows one run on request", () => {
    const lines = [line(1, "aaaa1111", "start", 0), line(2, "bbbb2222", "start", 1), line(3, "aaaa1111", "signed_in", 2), line(4, "none", "orphaned", 3)];
    expect(groupByRun(lines).map((run) => [run.tag, run.lines.map((each) => each.n)])).toEqual([
      ["aaaa1111", [1, 3]],
      ["bbbb2222", [2]],
      ["none", [4]],
    ]);
    expect(groupByRun(lines, "bbbb2222").map((run) => run.tag)).toEqual(["bbbb2222"]);
  });

  it("flags a run whose last line stood past the attempt's clock without the sign-in ending", () => {
    const stuck = groupByRun([line(1, "aaaa1111", "start", 0), line(2, "aaaa1111", "read_page", 1)])[0];
    const done = groupByRun([line(1, "bbbb2222", "start", 0), line(2, "bbbb2222", "signed_in", 1)])[0];
    if (stuck === undefined || done === undefined) {
      throw new Error("no run");
    }
    expect(runHeader(stuck, AT + 20 * 60_000)).toMatch(/last read_page STALL$/);
    expect(runHeader(stuck, AT + 3 * 60_000)).toMatch(/last read_page$/);
    expect(runHeader(done, AT + 20 * 60_000)).toMatch(/last signed_in$/);
    // a run that signed in at one site and began another, and stood there
    const second = groupByRun([
      line(1, "cccc3333", "start", 0),
      line(2, "cccc3333", "signed_in", 1),
      line(3, "cccc3333", "start", 2),
      line(4, "cccc3333", "read_page", 3),
    ])[0];
    if (second === undefined) {
      throw new Error("no run");
    }
    expect(runHeader(second, AT + 20 * 60_000)).toMatch(/last read_page STALL$/);
  });
});

describe("the record's replay bar (`lab record --check`)", () => {
  const fixture = (name: string): string => readFileSync(new URL(`./fixtures/sso-r4/${name}.txt`, import.meta.url), "utf8");
  const flagged = (...names: string[]): Map<string, string[]> => {
    const flags = checkRuns(groupByRun(parseRecordText(names.map(fixture).join("\n"))));
    const by = new Map<string, string[]>();
    for (const flag of flags) {
      by.set(flag.tag, [...(by.get(flag.tag) ?? []), flag.rule]);
    }
    return by;
  };

  it("flags every run of the first and second recorded trial that failed, each for what it did (G0b)", () => {
    const by = flagged("pass1-AwWb2Qzr", "pass2-UR93fjx0", "pass2-t0v4aopr", "pass2-IOt4d0yh", "pass2-BHlTdURS");
    for (const tag of ["AwWb2Qzr", "UR93fjx0", "t0v4aopr", "BHlTdURS"]) {
      // (these runs ended done with no signed-in answer too: `done_unverified` joined the replay bar after them)
      expect(by.get(tag), tag).toEqual(["end_unverified", "done_unverified"]);
    }
    // the false `signed_in` and the mail that gave no link, and the run's end with no verify
    // (and two sign-in mails inside ten minutes with none used between: the retry the rule `mail_resent` names)
    expect(by.get("IOt4d0yh")).toEqual(["signed_in_unverified", "signed_in_unverified", "mail_none", "mail_resent", "end_unverified"]);
  });

  it("flags nothing in a clean run that verified the site on a fresh load before it said signed in", () => {
    expect(flagged("clean-google").size).toBe(0);
  });

  it("G-A4 flags every run of the r4 records that was rejected, each for what it did, and nothing in a clean run that names the site and ends told signed in", () => {
    const by = flagged("r4-run1", "r4-run2", "r4-run3", "r4-run4", "r4-run5", "r4-run6", "r4-extra1", "r4-extra2");
    const rules = (tag: string): string[] => [...new Set(by.get(tag) ?? [])];
    // run 1: Perplexity with Google went by the site's identifier field and the person's own email, with no way stage
    expect(rules("t-9DJLK2")).toEqual(expect.arrayContaining(["no_site_errand", "via_lost"]));
    // runs 2, 4, 5 and extra 2: a question about a site their words named
    for (const tag of ["qDuOOByk", "AU4WPV4I", "yAYCWrrZ", "eFRK032V"]) {
      expect(rules(tag), tag).toContain("site_refused");
    }
    // run 3: a call with no site, a run that ended done with nothing told
    expect(rules("2ACKn4Fp")).toEqual(expect.arrayContaining(["no_site_errand", "done_unverified"]));
    // run 6 and extra 1: no site, and a run ended done with no signed-in answer
    for (const tag of ["JQK5_lZT", "pSjgrWga"]) {
      expect(rules(tag), tag).toEqual(expect.arrayContaining(["no_site_errand", "done_unverified"]));
    }
    expect(by.size).toBe(8);
    expect(flagged("r4-clean-vault").size).toBe(0);
  });

  it("G-A4 does not flag a run that ended stopped as done_unverified, nor a done run told already, and flags `via_lost` only for the order the round-1 run wrote", () => {
    const run = (steps: Record<string, string | number>[]) =>
      groupByRun(steps.map((fields, i) => ({ n: i + 1, at: "2026-11-12T10:00:00.000Z", fields: { run: "r1", ...fields } })));
    expect(
      checkRuns(
        run([
          { step: "start" },
          { step: "verify", at: "start", result: "signed_out" },
          { step: "told", outcome: "stopped" },
          { step: "run_end", result: "stopped" },
        ]),
      ),
    ).toEqual([]);
    expect(
      checkRuns(
        run([
          { step: "start" },
          { step: "verify", at: "start", result: "signed_in" },
          { step: "told", outcome: "already" },
          { step: "run_end", result: "done" },
        ]),
      ),
    ).toEqual([]);
    const lost = [
      { step: "start" },
      { step: "errand", via: "none", site_bound: "none", stage: "provider" },
      { step: "page", kind: "site_fields" },
      { step: "fill_identifier" },
      { step: "holders", full: 1 },
    ];
    expect(checkRuns(run([...lost, { step: "own_email" }])).map((flag) => flag.rule)).toEqual(["no_site_errand", "via_lost"]);
    expect(checkRuns(run([...lost, { step: "link_sent" }])).map((flag) => flag.rule)).toEqual(["no_site_errand", "via_lost"]);
    // a provider's page read first, or no own email or link after the Vault ask: not lost
    const sawProvider = [lost[0], lost[1], { step: "page", kind: "chooser" }, lost[2], lost[3], lost[4], { step: "own_email" }];
    expect(checkRuns(run(sawProvider as never)).map((flag) => flag.rule)).toEqual(["no_site_errand"]);
    expect(checkRuns(run(lost)).map((flag) => flag.rule)).toEqual(["no_site_errand"]);
  });

  it("flags the Vault asked in an errand that named a provider before a provider's page was read, and not after an identifier page", () => {
    const run = (steps: Record<string, string | number>[]) =>
      groupByRun(steps.map((fields, i) => ({ n: i + 1, at: "2026-11-12T10:00:00.000Z", fields: { run: "r1", ...fields } })));
    const early = run([{ step: "start" }, { step: "errand", via: "google" }, { step: "holders", full: 1 }]);
    expect(checkRuns(early).map((flag) => flag.rule)).toEqual(["holders_before_page"]);
    const after = run([{ step: "start" }, { step: "errand", via: "google" }, { step: "page", kind: "identifier" }, { step: "holders", full: 1 }]);
    expect(checkRuns(after)).toEqual([]);
    const plain = run([{ step: "start" }, { step: "errand", via: "none" }, { step: "holders", full: 1 }]);
    expect(checkRuns(plain)).toEqual([]);
  });

  it("flags a told `already` with no verified check and a value the record wrote as `other`, and names only its fixed rules", () => {
    const lines: RecordLine[] = [
      { n: 1, at: "2026-11-12T10:00:00.000Z", fields: { step: "start", run: "r1" } },
      { n: 2, at: "2026-11-12T10:00:01.000Z", fields: { step: "errand", run: "r1", via: "other" } },
      { n: 3, at: "2026-11-12T10:00:02.000Z", fields: { step: "told", run: "r1", outcome: "already" } },
    ];
    expect(checkRuns(groupByRun(lines)).map((flag) => flag.rule)).toEqual(["other_word", "signed_in_unverified"]);
    expect(CHECK_RULES).toEqual([
      "holders_before_page",
      "signed_in_unverified",
      "end_unverified",
      "mail_none",
      "other_word",
      "site_refused",
      "no_site_errand",
      "done_unverified",
      "via_lost",
      "vault_at_provider",
      "mail_resent",
      "link_refused",
      "unfillable_loop",
      "false_offer",
    ]);
  });

  it("flags a bare errand (site_bound=none) in any errand line of a run, the first or a retry after an errand that named the site", () => {
    const run = (steps: Record<string, string | number>[]) =>
      groupByRun(steps.map((fields, i) => ({ n: i + 1, at: "2026-11-12T10:00:00.000Z", fields: { run: "r1", ...fields } })));
    const bare = { step: "errand", via: "none", site_bound: "none", stage: "provider" };
    // a bare errand after an errand that named the site (the same run's later call, the retry of runs 1 and 5) is flagged too
    const later = run([{ step: "start" }, { step: "errand", via: "none", site_bound: "brand", stage: "verify_start" }, bare]);
    expect(checkRuns(later).map((flag) => flag.rule)).toEqual(["no_site_errand"]);
    expect(checkRuns(run([{ step: "start" }, bare, bare])).map((flag) => flag.rule)).toEqual(["no_site_errand", "no_site_errand"]);
    // an errand that named its site by any door is none of it
    expect(checkRuns(run([{ step: "start" }, { step: "errand", via: "none", site_bound: "brand", stage: "verify_start", door: "fill" }]))).toEqual([]);
    // (the word of the rounds before R5 reads the same)
    expect(checkRuns(run([{ step: "start" }, { ...bare, site_bound: "no" }])).map((flag) => flag.rule)).toEqual(["site_refused", "no_site_errand"]);
  });

  it("G6 `site_refused` flags a refusal or a question about the site in every case, whatever the errand's other fields say, and nothing that bound the site", () => {
    const run = (steps: Record<string, string | number>[]) =>
      groupByRun(steps.map((fields, i) => ({ n: i + 1, at: "2026-11-12T10:00:00.000Z", fields: { run: "r1", ...fields } })));
    for (const siteBound of ["asked", "refused", "no"]) {
      for (const named of [undefined, "typed", "brand", "not_own_brief"]) {
        const lines = run([
          { step: "start" },
          { step: "errand", via: "none", site_bound: siteBound, stage: "verify_start", ...(named === undefined ? {} : { named }) },
        ]);
        expect(
          checkRuns(lines).map((flag) => flag.rule),
          `${siteBound} ${named}`,
        ).toEqual(["site_refused"]);
      }
    }
    // the default mode's own line of where an attempt works refuses nothing
    expect(checkRuns(run([{ step: "start" }, { step: "errand", via: "unknown", site_bound: "no", stage: "attempt" }]))).toEqual([]);
    for (const siteBound of ["typed", "brand", "hint"]) {
      expect(
        checkRuns(
          run([{ step: "start" }, { step: "errand", via: "none", site_bound: siteBound, stage: "verify_start" }, { step: "page", kind: "site_entry" }]),
        ),
      ).toEqual([]);
    }
  });

  it("G6 flags a stop in the same second as the run's first errand line with no page read between, and not a stop after a page or a second later", () => {
    const at = (second: number): string => `2026-11-12T10:00:0${second}.000Z`;
    const build = (told: number, page: boolean) =>
      groupByRun(
        [
          { step: "start", at: 0 },
          { step: "errand", via: "none", site_bound: "brand", stage: "verify_start", at: 0 },
          ...(page ? [{ step: "page", kind: "site_entry", at: 0 }] : []),
          { step: "told", outcome: "stopped", at: told },
        ].map(({ at: second, ...fields }, i) => ({ n: i + 1, at: at(second), fields: { run: "r1", ...fields } })),
      );
    expect(checkRuns(build(0, false)).map((flag) => flag.rule)).toEqual(["site_refused"]);
    expect(checkRuns(build(1, false)).map((flag) => flag.rule)).toEqual(["site_refused"]);
    expect(checkRuns(build(3, false))).toEqual([]);
    expect(checkRuns(build(0, true))).toEqual([]);
  });

  it("G6 flags each of the six recorded runs that the site was refused in, and none of the typed run that went on to sign in", () => {
    const r5 = (name: string): string => readFileSync(new URL(`./fixtures/sso-r5/${name}.txt`, import.meta.url), "utf8");
    for (const [name, tag] of [
      ["r2b-run1", "nQNw7uAw"],
      ["r2b-run2", "obv9occM"],
      ["r2b-run3", "j1Z6wf0m"],
      ["r2b-run4", "SRdP7DVy"],
      ["r2b-run5", "IAPeSl3P"],
      ["r2b-run6", "iMmrNfvY"],
    ] as const) {
      const flags = checkRuns(groupByRun(parseRecordText(r5(name)))).filter((flag) => flag.tag === tag);
      expect(
        flags.map((flag) => flag.rule),
        name,
      ).toContain("site_refused");
    }
    expect(checkRuns(groupByRun(parseRecordText(r5("r2b-extra1")))).filter((flag) => flag.tag === "IO2toNG-")).toEqual([]);
  });

  it("does not flag a page of the kind `other`, which is a page kind, and still flags another field written as `other`", () => {
    const page: RecordLine[] = [
      { n: 1, at: "2026-11-12T10:00:00.000Z", fields: { step: "start", run: "r1" } },
      { n: 2, at: "2026-11-12T10:00:01.000Z", fields: { step: "page", run: "r1", kind: "other" } },
    ];
    expect(checkRuns(groupByRun(page))).toEqual([]);
  });

  it("reads a saved printout back as the lines it was printed from, an entry saved twice once, headers skipped", () => {
    const lines = parseRecordText(
      "# edge abc newest 5 gap false\n# run r1 lines 2\n7 2026-11-12T10:00:00.000Z box.signin step=start run=r1 n=3\n7 2026-11-12T10:00:00.000Z box.signin step=start run=r1 n=3\n\n",
    );
    expect(lines).toEqual([{ n: 7, at: "2026-11-12T10:00:00.000Z", fields: { step: "start", run: "r1", n: 3 } }]);
  });

  // G9: a recorded trial's own records, run tags kept, nothing else of them changed.
  describe("the sso-r5b records (G9)", () => {
    const pass = (name: string): RecordLine[] => parseRecordText(readFileSync(new URL(`./fixtures/sso-r5b/${name}.txt`, import.meta.url), "utf8"));
    const rulesOf = (name: string, tag: string): string[] => [
      ...new Set(
        checkRuns(groupByRun(pass(name)))
          .filter((flag) => flag.tag === tag)
          .map((flag) => flag.rule),
      ),
    ];

    it("flags the unbound retry of run 1, in any errand line and not only the first (no_site_errand)", () => {
      expect(rulesOf("run1", "PETnDrvy")).toContain("no_site_errand");
    });

    it("flags the refused link and the second mail of the Substack run 3 (link_refused, mail_resent)", () => {
      expect(rulesOf("run3", "6F3-UsBI")).toEqual(expect.arrayContaining(["link_refused", "mail_resent"]));
    });

    it("flags the Vault answered on Google's page in run 5 (vault_at_provider)", () => {
      expect(rulesOf("run5", "Ggd-q6fl")).toContain("vault_at_provider");
    });

    it("flags the refused offer with no page marked unusable in run 6 (unfillable_loop)", () => {
      expect(rulesOf("run6", "pLfQQzUP")).toContain("unfillable_loop");
    });

    it("flags the way question on the signed-in page of the Letterboxd extra (false_offer)", () => {
      expect(rulesOf("extra2", "Xirlx1Hq")).toContain("false_offer");
    });

    it("flags nothing of the new rules in the typed Perplexity extra that went on to sign in", () => {
      const fresh = ["vault_at_provider", "mail_resent", "link_refused", "unfillable_loop", "false_offer", "no_site_errand"];
      expect(rulesOf("extra1", "BEUEQ7L3").filter((rule) => fresh.includes(rule))).toEqual([]);
    });

    it("names every rule it checks", () => {
      expect(CHECK_RULES).toEqual(expect.arrayContaining(["vault_at_provider", "mail_resent", "link_refused", "unfillable_loop", "false_offer"]));
    });

    const at = (second: number): string => new Date(Date.UTC(2026, 10, 12, 10, 0, second)).toISOString();
    const run = (...steps: Record<string, string | number>[]): RecordLine[] =>
      steps.map((fields, i) => ({ n: i + 1, at: at(Number(fields.at ?? i)), fields: { run: "r1", ...fields } }));
    const rules = (lines: RecordLine[]): string[] => checkRuns(groupByRun(lines)).map((flag) => flag.rule);

    it("a retry that waited on the mail already sent (link_sent again=no) is not a second mail, and a mail used in between is not either", () => {
      expect(rules(run({ step: "link_sent" }, { step: "link_sent", again: "no" }))).not.toContain("mail_resent");
      expect(rules(run({ step: "link_sent" }, { step: "filled" }, { step: "link_sent" }))).not.toContain("mail_resent");
      expect(rules(run({ step: "link_sent", at: 0 }, { step: "link_sent", at: 11 * 60 }))).not.toContain("mail_resent");
      expect(rules(run({ step: "link_sent", at: 0 }, { step: "link_sent", at: 60 }))).toContain("mail_resent");
    });

    it("a holder or a fill is flagged only while the run's last page is a provider's, and a page of the site clears it", () => {
      expect(rules(run({ step: "page", kind: "chooser" }, { step: "holder", state: "answering" }))).toContain("vault_at_provider");
      expect(rules(run({ step: "page", kind: "identifier" }, { step: "filled" }))).toContain("vault_at_provider");
      expect(rules(run({ step: "page", kind: "identifier" }, { step: "page", kind: "site_fields" }, { step: "filled" }))).not.toContain("vault_at_provider");
    });

    it("an offer the box refused is read as not a form once a page says usable=no: the same run's needs_step is no loop", () => {
      expect(rules(run({ step: "not_offered", why: "wrong_kind" }, { step: "needs_step" }))).toContain("unfillable_loop");
      expect(rules(run({ step: "not_offered", why: "wrong_kind" }, { step: "page", kind: "site_fields", usable: "no" }, { step: "needs_step" }))).not.toContain(
        "unfillable_loop",
      );
    });

    it("the way question is no false offer on a page that shows a way in", () => {
      expect(rules(run({ step: "page", kind: "site_entry" }, { step: "way", pick: "asked" }))).not.toContain("false_offer");
      expect(rules(run({ step: "page", kind: "site_other" }, { step: "way", pick: "asked" }))).toContain("false_offer");
    });

    it("reads one chat thread's runs by the id of the thread, the record holding only a salted hash of it", () => {
      const tag = threadTagOf("thread-1");
      expect(tag).toMatch(/^[0-9a-f]{6}$/u);
      // (the edge writes the same tag: this vector is its test's too)
      expect(threadTagOf("thread-1")).toBe(THREAD_VECTOR);
      const lines: RecordLine[] = [
        { n: 1, at: at(0), fields: { step: "hold_run", run: "ra", state: "working", thread: tag } },
        { n: 2, at: at(1), fields: { step: "start", run: "ra" } },
        { n: 3, at: at(2), fields: { step: "hold_run", run: "rb", state: "working", thread: threadTagOf("thread-2") } },
        { n: 4, at: at(3), fields: { step: "start", run: "rb" } },
      ];
      expect(groupByRun(linesOfThread(lines, "thread-1")).map((each) => each.tag)).toEqual(["ra"]);
      expect(groupByRun(linesOfThread(lines, "no-such-thread")).map((each) => each.tag)).toEqual([]);
    });
  });
});
