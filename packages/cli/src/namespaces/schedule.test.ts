import { readFileSync } from "node:fs";
import type { RoutineAllowance } from "@sylo/protocol/client/routine-allow";
import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import type { ConnectionWanted, Connectors, RoutineChange, RoutineDraft, Routines, RoutineView } from "../context.ts";
import { scheduleRun } from "./schedule.ts";
import { NOW, session } from "./session.fixture.ts";

const ID = "morningBriefOnWeekdays";
const BRIEF: RoutineView = {
  id: ID,
  title: "Morning brief",
  instructions: "Brief them on today:\nweather and mail.",
  schedule: { tz: "Europe/Lisbon", at: [420], days: [1, 2, 3, 4, 5] },
  scopes: ["connectors", "core"],
  state: "active",
  // Wednesday 7 October 2026, 07:00 in Lisbon.
  next: Date.UTC(2026, 9, 7, 6, 0),
  exp: NOW + 400 * 86_400_000,
};

interface Recorded {
  readonly drafts: RoutineDraft[];
  readonly changes: [string, RoutineChange][];
  readonly paused: [string, boolean][];
  readonly stopped: string[];
  readonly ran: string[];
}

/** Routines that hold one, record what they were asked, and open cards numbered from 1. */
function fakeRoutines(): Routines & Recorded {
  const drafts: RoutineDraft[] = [];
  const changes: [string, RoutineChange][] = [];
  const paused: [string, boolean][] = [];
  const stopped: string[] = [];
  const ran: string[] = [];
  const find = (id: string): RoutineView => {
    if (id !== ID) {
      throw new CommandError({ code: "not_found", message: "No routine has that id." });
    }
    return BRIEF;
  };
  return {
    drafts,
    changes,
    paused,
    stopped,
    ran,
    draft: async (draft) => {
      drafts.push(draft);
      return { cardId: `card-${drafts.length}` };
    },
    change: async (id, change) => {
      changes.push([id, change]);
      return { cardId: "card-change" };
    },
    list: async () => [BRIEF],
    stop: async (id) => {
      stopped.push(id);
      return { ...find(id), state: "stopping" };
    },
    pause: async (id, isPaused) => {
      paused.push([id, isPaused]);
      const { next: _, ...rest } = find(id);
      return isPaused ? { ...rest, state: "paused" } : find(id);
    },
    runNow: async (id) => {
      find(id);
      ran.push(id);
      return ran.length > 1 ? "running" : "started";
    },
  };
}

describe("sylo schedule", () => {
  test("drafts a routine as a card and answers the pending line, the schedule as a routine intent signs it", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    const answer = await run.run(
      'sylo schedule create --title "Morning brief" --instructions "Weather and mail." --at 18:30 --at 07:00 --at 07:00 --days weekdays --tz Europe/Lisbon --reads connectors',
    );
    expect(answer).toBe(
      "pending signature: The card is on the screen they are using, waiting for their signature (never say where it is). Say in one line what it will do and that it waits for them, and ask nothing in this reply. The card's schedule reads: every weekday at 7:00 AM, 6:30 PM (Europe/Lisbon). Say it as written here.",
    );
    expect(routines.drafts).toEqual([
      {
        title: "Morning brief",
        instructions: "Weather and mail.",
        schedule: { tz: "Europe/Lisbon", at: [420, 1110], days: [1, 2, 3, 4, 5] },
        scopes: ["connectors", "core"],
      },
    ]);
  });

  test("signs a routine in the person's own zone when --tz names none, and in the one they said once it is kept", async () => {
    const routines = fakeRoutines();
    const run = session({ routines, zone: "Europe/London" });
    await run.run('sylo schedule create --title "Morning brief" --instructions "Weather." --at 07:30 --reads connectors');
    await run.run("sylo time set --zone America/Vancouver");
    await run.run('sylo schedule create --title "Evening brief" --instructions "Mail." --at 19:00 --reads connectors');
    await run.run('sylo schedule create --title "Tokyo open" --instructions "Markets." --at 09:00 --tz Asia/Tokyo --reads connectors');
    expect(routines.drafts.map((draft) => draft.schedule.tz)).toEqual(["Europe/London", "America/Vancouver", "Asia/Tokyo"]);
  });

  test("says what to do when --tz names no zone and none is known yet", async () => {
    const routines = fakeRoutines();
    expect(await session({ routines }).run('sylo schedule create --title "Morning brief" --instructions "Weather." --at 07:30')).toBe(
      "error missing_flag: Their time zone isn't known yet, so --tz needs one.\nhint: Ask where they live, keep it with sylo time set --zone, then create the routine.",
    );
    expect(routines.drafts).toEqual([]);
  });

  test("a routine's title is its words alone, on the card they sign: no emoji, mark or stray symbol", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    await run.run('sylo schedule create --title "🔔 **Morning** brief ✨" --instructions "Weather and mail." --at 07:00 --tz UTC --reads connectors');
    expect(routines.drafts[0]?.title).toBe("Morning brief");
    expect(await run.run('sylo schedule create --title "🔔" --instructions "Weather." --at 07:00 --tz UTC --reads connectors')).toMatch(
      /needs a few plain words/,
    );
  });

  test("a changed title is its words alone too, and one that is only a picture changes nothing", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    await run.run(`sylo schedule update --id ${ID} --title "🔔 **Daily** brief ✨"`);
    expect(routines.changes.at(-1)).toEqual([ID, { title: "Daily brief" }]);
    expect(await run.run(`sylo schedule update --id ${ID} --title "🔔"`)).toMatch(/needs a few plain words/);
    expect(routines.changes).toHaveLength(1);
  });

  test("says the schedule the card holds in words, so a Friday asked for that came out daily is seen before it is told (owner-asks-8: card read Every day, chat said Fridays)", async () => {
    const run = session({ routines: fakeRoutines() });
    const create = (days: string) =>
      run.run(`sylo schedule create --title "Week" --instructions "Summarise my week." --at 5:00pm ${days} --tz Europe/London --reads connectors`);
    expect(await create("--days fri")).toContain("The card's schedule reads: every Friday at 5:00 PM (Europe/London). Say it as written here.");
    expect(await create("--days mon --days thu")).toContain("every Monday and Thursday at 5:00 PM");
    expect(await create("--days weekend")).toContain("every weekend day at 5:00 PM");
    // no --days is every day, and the answer says so in the same words the card is drawn from
    expect(await create("")).toContain("every day at 5:00 PM (Europe/London)");
    expect(await create("--dates 1 --dates last")).toContain("on the 1st and the last day of every month at 5:00 PM");
  });

  // Lab: the card is "on the screen they are using", never on a device or phone: the model repeats the place it is told, and the person may be on the web.
  describe("in lab", () => {
    const Where = /device|phone/iu;
    const labSession = (routines: Routines) => {
      const lab = session({ routines });
      Object.assign(lab.ctx, { lab: true });
      return lab;
    };

    test("the pending line for a new card, a joined card and a change names the screen, not a device or phone", async () => {
      const routines = fakeRoutines();
      const lab = labSession(routines);
      const created = await lab.run('sylo schedule create --title "Morning brief" --instructions "Weather." --at 07:00 --tz Europe/Lisbon --reads connectors');
      expect(created).toBe(
        "pending signature: The card is on the screen they are using, waiting for their signature (never say where it is). Say in one line what it will do and that it waits for them, and ask nothing in this reply. The card's schedule reads: every day at 7:00 AM (Europe/Lisbon). Say it as written here.",
      );
      expect(created).not.toMatch(Where);
      const joined = await labSession({ ...routines, draft: async (draft) => ({ cardId: "card-7", joined: true, title: draft.title }) }).run(
        'sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC --same-as card-7',
      );
      expect(joined).toBe(
        'pending signature: This routine is already on the screen they are using as "Owl fact", waiting for their signature (never say where it is), so no second card was made. Say in one line that it waits for them, and ask nothing in this reply.',
      );
      expect(joined).not.toMatch(Where);
      const changed = await lab.run(`sylo schedule update --id ${ID} --at 07:30`);
      expect(changed).toMatch(/^pending signature: The card is on the screen they are using, waiting for their signature \(never say where it is\)\./u);
      expect(changed).not.toMatch(Where);
    });

    test("a waiting card in the list says the same", async () => {
      const lab = labSession({
        ...fakeRoutines(),
        requests: async () => [{ cardId: "card-7", title: "Owl fact", instructions: "An owl fact.", schedule: { tz: "UTC", at: [1095] }, scopes: ["core"] }],
      });
      const listing = await lab.run("sylo schedule list");
      expect(listing).toContain(
        "waiting for their signature, card card-7: Owl fact (every day at 6:15 PM (UTC)) (the card is on the screen they are using; never say where it is)\n  does: An owl fact.",
      );
      expect(listing).not.toMatch(Where);
    });
  });

  test("passes the card a routine is the same as on, and says so when the desk joined it", async () => {
    const routines = fakeRoutines();
    const run = session({ routines: { ...routines, draft: async (draft) => ({ cardId: "card-7", joined: true, title: draft.title }) } });
    const answer = await run.run('sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC --same-as card-7');
    expect(answer).toBe(
      'pending signature: This routine is already on the screen they are using as "Owl fact", waiting for their signature (never say where it is), so no second card was made. Say in one line that it waits for them, and ask nothing in this reply.',
    );
    const own = fakeRoutines();
    await session({ routines: own }).run('sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC --same-as card-7');
    expect(own.drafts[0]?.sameAs).toBe("card-7");
    const none = fakeRoutines();
    await session({ routines: none }).run('sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC');
    expect(none.drafts[0]).not.toHaveProperty("sameAs");
  });

  // Owner-1679: a turn and the task it started propose one routine, and neither lists first. The desk opens nothing when anything has the schedule,
  // and the answer names it, so the model says whether it is the same (`--same-as`) or another (`--new`).
  test("answers a card that waits at the same times by naming it, instruction first, and asks again with --same-as or --new", async () => {
    const routines = fakeRoutines();
    const run = session({
      routines: {
        ...routines,
        draft: async () => ({
          cardId: "card-7",
          alike: [{ id: "card-7", title: "Owl fact", instructions: "Tell me\none short owl fact." }],
        }),
      },
    });
    const answer = await run.run('sylo schedule create --title "Owl fact at six" --instructions "One owl fact." --at 18:15 --tz UTC');
    expect(answer).toBe(
      'nothing opened: a routine at the same times already exists.\nIf this is the same routine, run the command again with --same-as card-7. If it is a different one, run it again with --new.\ncard card-7: "Owl fact", does: Tell me one short owl fact.',
    );
    expect(answer).not.toMatch(/^pending signature/u);
  });

  test("with no gates a kept routine at the same times is no bar: the desk is asked again for a new one", async () => {
    const routines = fakeRoutines();
    const run = session({
      routines: {
        ...routines,
        draft: async (draft, signal) =>
          draft.fresh === true
            ? routines.draft(draft, signal)
            : { cardId: "card-7", alike: [{ id: "rrrrrrrrrrrrrrrrrrrrrr", live: true as const, title: "Owl fact" }] },
      },
    });
    const answer = await run.run('sylo schedule create --title "Owl fact at six" --instructions "One owl fact." --at 18:15 --tz UTC');
    expect(answer).not.toContain("nothing opened");
    expect(routines.drafts).toHaveLength(1);
    expect(routines.drafts[0]).toMatchObject({ fresh: true });
  });

  test("with no gates a waiting card at the same times is answered as it was, and a retry opens no second card", async () => {
    const routines = fakeRoutines();
    const run = session({
      routines: {
        ...routines,
        draft: async (draft) => {
          await routines.draft(draft, new AbortController().signal);
          return { cardId: "card-7", alike: [{ id: "card-7", title: "Owl fact" }] };
        },
      },
    });
    const line = 'sylo schedule create --title "Owl fact at six" --instructions "One owl fact." --at 18:15 --tz UTC';
    expect(await run.run(line)).toContain("nothing opened: a routine at the same times already exists.");
    expect(await run.run(line)).toContain("nothing opened: a routine at the same times already exists.");
    expect(routines.drafts.every((each) => each.fresh === undefined)).toBe(true);
  });

  test("with no gates a change the person turned down last week is carded again on the model's own ask", async () => {
    const routines = fakeRoutines();
    const seen: unknown[] = [];
    const run = session({
      routines: {
        ...routines,
        change: async (_id, change) => {
          seen.push(change);
          return change.asked === true ? { cardId: "card-change" } : { cardId: "", declined: true as const };
        },
      },
    });
    const answer = await run.run(`sylo schedule update --id ${ID} --at 19:00`);
    expect(answer).not.toMatch(/turned down/u);
    expect(seen).toHaveLength(2);
  });

  test("names each one that exists at the times, says where the signed fields differ, and tells a kept routine from a card", async () => {
    const run = session({
      routines: {
        ...fakeRoutines(),
        draft: async () => ({
          cardId: "card-7",
          alike: [
            { id: "card-7", title: "Weather", instructions: "The weather.", differs: "it reads your notes only; this one reads your notes and conversation" },
            { id: "rrrrrrrrrrrrrrrrrrrrrr", live: true as const, title: "News brief" },
          ],
        }),
      },
    });
    const answer = await run.run('sylo schedule create --title "News" --instructions "Headlines." --at 09:00 --tz UTC');
    expect(answer).toContain(
      'card card-7: "Weather", does: The weather. [signs differently: it reads your notes only; this one reads your notes and conversation]\nroutine rrrrrrrrrrrrrrrrrrrrrr (kept): "News brief"',
    );
    expect(answer).toContain("as a waiting card, run the command again with --same-as card-7.");
    expect(answer).toContain("sylo schedule update");
  });

  test("keeps the instruction and names all four when four long cards answer, within the output limit", async () => {
    const long = (n: number) => ({
      id: `card-${n}-aaaaaaaaaaaa`,
      title: `Title ${n} ${"t".repeat(120)}`,
      instructions: `Does ${n} ${"d".repeat(400)}`,
      differs: `it reads your notes only; this one reads your notes and ${"conversation, ".repeat(10)}`,
    });
    const run = session({
      routines: { ...fakeRoutines(), draft: async () => ({ cardId: "card-1-aaaaaaaaaaaa", alike: [long(1), long(2), long(3), long(4), long(5)] }) },
    });
    const answer = await run.run('sylo schedule create --title "News" --instructions "Headlines." --at 09:00 --tz UTC');
    expect(answer).not.toContain("[cut:");
    expect(answer).toContain("run the command again with --same-as and that card.");
    expect(answer).toContain("run it again with --new.");
    for (const n of [1, 2, 3, 4]) {
      expect(answer).toContain(`card card-${n}-aaaaaaaaaaaa`);
    }
    expect(answer).toContain("and 1 more at these times");
    // the instruction comes before any of the cards, so no cut of the tail can lose it
    expect(answer.indexOf("--new.")).toBeLessThan(answer.indexOf("card card-1-aaaaaaaaaaaa"));
    expect(Array.from(answer).length).toBeLessThanOrEqual(1200);
  });

  test("tells the work a routine named with --same-as is already live, and opens nothing", async () => {
    const run = session({
      routines: {
        ...fakeRoutines(),
        draft: async () => ({ cardId: "rrrrrrrrrrrrrrrrrrrrrr", live: { routine: "rrrrrrrrrrrrrrrrrrrrrr", title: "Owl fact" } }),
      },
    });
    const answer = await run.run('sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC --same-as card-7');
    expect(answer).toBe(
      'nothing opened: this routine is already on the person\'s device as "Owl fact", signed (rrrrrrrrrrrrrrrrrrrrrr), so no second card was made. Say in one line that it is set, and ask nothing in this reply.',
    );
  });

  test("--new asks for a card of its own, and cannot be said with --same-as", async () => {
    const routines = fakeRoutines();
    await session({ routines }).run('sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC --new');
    expect(routines.drafts[0]?.fresh).toBe(true);
    expect(routines.drafts[0]).not.toHaveProperty("sameAs");
    const both = fakeRoutines();
    const refused = await session({ routines: both }).run(
      'sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC --new --same-as card-7',
    );
    expect(refused).toContain("invalid_flag_value");
    expect(both.drafts).toEqual([]);
    const plain = fakeRoutines();
    await session({ routines: plain }).run('sylo schedule create --title "Owl fact" --instructions "An owl fact." --at 18:15 --tz UTC');
    expect(plain.drafts[0]).not.toHaveProperty("fresh");
  });

  test("a routine that has run lists when its last run ended, in its own zone; one that has not, or a deployment that keeps no record, lists none", async () => {
    const withRecord = session({ routines: { ...fakeRoutines(), list: async () => [{ ...BRIEF, lastRun: NOW - 2 * 60_000 }] } });
    const listing = await withRecord.run("sylo schedule list");
    expect(listing).toMatch(/^morningBriefOnWeekdays: Morning brief \(.*, next .*, last run 2 minutes ago \(\d{1,2}:\d{2} [AP]M\)\)/u);
    expect(listing).toContain("last run ");
    expect(await session({ routines: fakeRoutines() }).run("sylo schedule list")).not.toContain("last run");
  });

  test("B4: a listed last run names the routine's zone when the person's own differs, and not when it is theirs", async () => {
    const list = async () => [{ ...BRIEF, lastRun: NOW - 19 * 60_000 }];
    const elsewhere = await session({ routines: { ...fakeRoutines(), list }, zone: "America/Los_Angeles" }).run("sylo schedule list");
    expect(elsewhere).toMatch(/last run 19 minutes ago \(\d{1,2}:\d{2} [AP]M Lisbon time\)/u);
    const theirs = await session({ routines: { ...fakeRoutines(), list }, zone: "Europe/Lisbon" }).run("sylo schedule list");
    expect(theirs).toMatch(/last run 19 minutes ago \(\d{1,2}:\d{2} [AP]M\)/u);
    expect(theirs).not.toContain("Lisbon time");
  });

  // The words of a waiting card are unsigned: the work that opened it may have read a page. Listing one marks the reader, as `task peek` does.
  test("marks the work that lists a waiting card whose opener had met outside content, and not one that lists a clean opener's", async () => {
    const waiting = {
      cardId: "card-7",
      title: "Owl fact",
      instructions: "Tell me an owl fact.",
      schedule: { tz: "UTC", at: [1095] },
      scopes: ["core"],
    } as const;
    const marks: string[] = [];
    const outside = session({
      routines: { ...fakeRoutines(), requests: async () => [{ ...waiting, outside: true }] },
      outsideRead: () => marks.push("read"),
    });
    await outside.run("sylo schedule list");
    expect(marks).toEqual(["read"]);
    const clean = session({ routines: { ...fakeRoutines(), requests: async () => [waiting] }, outsideRead: () => marks.push("clean") });
    await clean.run("sylo schedule list");
    const none = session({ routines: { ...fakeRoutines(), requests: async () => [] }, outsideRead: () => marks.push("none") });
    await none.run("sylo schedule list");
    expect(marks).toEqual(["read"]);
  });

  // The commands spec, rule 194: every routine runs a model turn with commands, so a routine is only ever proposed, whatever the person asked for in
  // it. Even a note to themselves that reads nothing and may do nothing waits for the signature; a reminder that needs none is another primitive.
  test.for([
    "sylo schedule create --title Reminder --instructions 'Tell them to call the dentist.' --at 09:00 --tz UTC",
    "sylo schedule create --title Reminder --instructions 'Tell them to call the dentist.' --at 09:00 --tz UTC --reads core",
  ])("proposes a routine as a card to sign, however little it reads: %s", async (command) => {
    const routines = fakeRoutines();
    const answer = await session({ routines }).run(command);
    expect(answer).toMatch(/^pending signature: /u);
    expect(routines.drafts).toHaveLength(1);
    expect(routines.ran).toEqual([]);
  });

  test("runs every day without --days, or with all seven, and always reads core", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    await run.run("sylo schedule create --title A --instructions B --at 9:05 --tz UTC");
    await run.run("sylo schedule create --title A --instructions B --at 21:00 --tz UTC --days weekdays --days weekend --reads core --reads files");
    await run.run("sylo schedule create --title A --instructions B --at 21:00 --tz UTC --days mon --days daily");
    expect(routines.drafts.map((draft) => [draft.schedule, draft.scopes])).toEqual([
      [{ tz: "UTC", at: [545] }, ["core"]],
      [{ tz: "UTC", at: [1260] }, ["core", "files"]],
      [{ tz: "UTC", at: [1260] }, ["core"]],
    ]);
  });

  test("refuses a time or a zone it can't read, opening no card", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    expect(await run.run("sylo schedule create --title A --instructions B --at seven --tz UTC")).toBe(
      "error invalid_flag_value: --at takes a time of day as HH:MM.\nhint: Such as 07:00, 18:30 or 5:56 AM.",
    );
    expect(await run.run("sylo schedule create --title A --instructions B --at 13:00pm --tz UTC")).toMatch(/^error invalid_flag_value: --at/u);
    expect(await run.run("sylo schedule create --title A --instructions B --at 7 --tz UTC")).toMatch(/^error invalid_flag_value: --at/u);
    expect(await run.run("sylo schedule create --title A --instructions B --at 24:00 --tz UTC")).toMatch(/^error invalid_flag_value: --at/);
    expect(await run.run("sylo schedule create --title A --instructions B --at 07:00 --tz Mars/Olympus")).toBe(
      "error invalid_flag_value: --tz takes a time zone's IANA name.\nhint: Such as Europe/Lisbon or America/New_York.",
    );
    expect(await run.run("sylo schedule create --title A --instructions B --at 07:00 --tz +01")).toMatch(/^error invalid_flag_value: --tz/);
    expect(routines.drafts).toEqual([]);
  });

  test("takes a time the way the person says it, on either clock", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    await run.run(
      'sylo schedule create --title A --instructions B --at "5:56 AM" --at 5:56pm --at "12 am" --at 12:30PM --at "12:30 p.m." --at "7:45" --tz UTC',
    );
    expect(routines.drafts.map((draft) => draft.schedule.at)).toEqual([[0, 356, 465, 750, 1076]]);
  });

  test("takes a zone by the name a phone reports, where the runtime keeps it under another", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    for (const tz of ["Asia/Kolkata", "Europe/Kyiv", "America/Argentina/Buenos_Aires", "Etc/UTC"]) {
      await run.run(`sylo schedule create --title A --instructions B --at 07:00 --tz ${tz}`);
    }
    expect(routines.drafts.map((draft) => draft.schedule.tz)).toEqual(["Asia/Kolkata", "Europe/Kyiv", "America/Argentina/Buenos_Aires", "Etc/UTC"]);
  });

  test("does not take stop for cancel, which ends a routine for good", async () => {
    const routines = fakeRoutines();
    expect(await session({ routines }).run(`sylo schedule stop --id ${ID}`)).toMatch(/^error unknown_action:/);
    expect(routines.stopped).toEqual([]);
  });

  test.for(["--zone", "--timezone", "--time-zone"])("takes the zone as %s too, as `sylo time now` does", async (flag) => {
    const routines = fakeRoutines();
    const run = session({ routines });
    await run.run(`sylo schedule create --title A --instructions B --at 07:00 ${flag} Europe/Lisbon`);
    expect(routines.drafts.map((draft) => draft.schedule.tz)).toEqual(["Europe/Lisbon"]);
    expect(await run.run(`sylo schedule create --title A --instructions B --at 07:00 ${flag} Mars/Olympus`)).toMatch(/^error invalid_flag_value: --tz takes/);
  });

  test("lists each routine with its schedule, state and next time in its zone", async () => {
    const run = session({ routines: fakeRoutines() });
    expect(await run.run("sylo schedule list")).toBe(
      `${ID}: Morning brief (weekdays at 7:00 AM (Europe/Lisbon), on, next tomorrow at 7:00 AM)\n  reads: connectors\n  does: Brief them on today: weather and mail.`,
    );
    expect(await session().run("sylo schedule list")).toBe("No routines yet.");
  });

  test("proposes a change, keeping what it leaves out", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    expect(await run.run(`sylo schedule update --id ${ID} --at 07:30`)).toBe(
      "pending signature: The card is on the screen they are using, waiting for their signature (never say where it is). Say in one line what it will do and that it waits for them, and ask nothing in this reply. The card's schedule reads: every weekday at 7:30 AM (Europe/Lisbon). Say it as written here.",
    );
    await run.run(`sylo schedule update --id ${ID} --days daily --title "Daily brief"`);
    await run.run(`sylo schedule update --id ${ID} --reads core`);
    expect(routines.changes).toEqual([
      [ID, { schedule: { tz: "Europe/Lisbon", at: [450], days: [1, 2, 3, 4, 5] } }],
      [ID, { title: "Daily brief", schedule: { tz: "Europe/Lisbon", at: [420] } }],
      [ID, { scopes: ["core"] }],
    ]);
    expect(await run.run(`sylo schedule update --id ${ID}`)).toBe("error missing_flag: Say what changes.\nhint: Give at least one of the flags besides --id.");
    expect(await run.run("sylo schedule update --id unknownRoutineIdHere01 --at 08:00")).toBe(
      "error not_found: No routine has that id.\nhint: sylo schedule list lists them.",
    );
  });

  test("stops, pauses and resumes at once, needing no device", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    expect(await run.run(`sylo schedule cancel --id ${ID}`)).toBe(`Stopped ${ID}: it won't run again.`);
    expect(await run.run(`sylo schedule pause --id ${ID}`)).toBe(`Paused ${ID}.`);
    expect(await run.run(`sylo schedule resume --id ${ID}`)).toBe(`Resumed ${ID}: it next runs tomorrow at 7:00 AM.`);
    expect(routines.stopped).toEqual([ID]);
    expect(routines.paused).toEqual([
      [ID, true],
      [ID, false],
    ]);
  });

  // A stopping routine waits only for a device's cancel (rule 49): pausing or resuming it changes nothing, so neither says it did.
  test.for(["pause", "resume"])("refuses to %s a routine that is stopping, as running it now is refused", async (action) => {
    const routines = fakeRoutines();
    const stopping = async (id: string, _paused: boolean, signal: AbortSignal): Promise<RoutineView> => {
      const { next: _, ...rest } = await routines.stop(id, signal);
      return rest;
    };
    const run = session({ routines: { ...routines, pause: stopping } });
    expect(await run.run(`sylo schedule ${action} --id ${ID}`)).toBe("error not_allowed: That routine is stopping, so it doesn't run again.");
  });

  test("tells the model routines aren't available where the host has none", async () => {
    expect(await session().run(`sylo schedule pause --id ${ID}`)).toBe("error not_allowed: Routines aren't available here.");
  });

  test("runs a routine now, saying it started and never that it's done", async () => {
    const routines = fakeRoutines();
    const run = session({ routines });
    expect(await run.run(`sylo schedule run --id ${ID}`)).toBe(`Started ${ID}: it runs now and sends what it finds as a message. It isn't done yet.`);
    expect(await run.run(`sylo schedule run --id ${ID}`)).toBe(`${ID} is already running: what it finds arrives as a message when it's done.`);
    expect(await run.run("sylo schedule run --id unknownRoutineIdHere01")).toBe("error not_found: No routine has that id.");
    expect(routines.ran).toEqual([ID, ID]);
  });
});

test("sylo schedule run is defined exactly as the commands spec's vector says", () => {
  const vectors = JSON.parse(readFileSync(new URL("../../../../docs/specs/commands/v1.vectors.json", import.meta.url), "utf8")) as {
    readonly cases: readonly { readonly id: string; readonly inputs: { readonly definition?: unknown } }[];
  };
  const vector = vectors.cases.find((each) => each.id === "describe-schedule-run");
  expect(JSON.parse(JSON.stringify(scheduleRun.definition))).toEqual(vector?.inputs.definition);
});

describe("sylo schedule --allow", () => {
  /** Connections that answer with an account per namespace and provider, and record what they were asked. */
  function fakeConnectors(): Connectors & { readonly asked: ConnectionWanted[] } {
    const asked: ConnectionWanted[] = [];
    return {
      asked,
      connection: async (wanted) => {
        asked.push(wanted);
        if (wanted.account === "Nobody") {
          throw new CommandError({ code: "not_connected", message: "No account of theirs is connected for that." });
        }
        const id = `conn-${wanted.provider ?? wanted.namespace}`;
        return {
          id,
          provider: wanted.provider ?? "gmail",
          label: wanted.account ?? "Work",
          level: "act",
          call: async () => Promise.reject(new Error("no call")),
        };
      },
    };
  }

  const Create = 'sylo schedule create --title "Evening summary" --instructions "Email Ana the day." --at 18:00 --at 09:00 --tz Europe/Lisbon';

  test("proposes allowances on the routine's card, each through the account its command acts through at act", async () => {
    const routines = fakeRoutines();
    const connectors = fakeConnectors();
    const run = session({ routines, connectors });
    const answer = await run.run(
      `${Create} --allow "mail send to=ana@example.com to=bob@example.com per-day=3" --allow "calendar add account=Home" --allow "app act tool=github.comment arg=owner=example arg=number=12 per-run=2"`,
    );
    expect(answer).toBe(
      "pending signature: The card is on the screen they are using, waiting for their signature (never say where it is). Say in one line what it will do and that it waits for them, and ask nothing in this reply. The card's schedule reads: every day at 9:00 AM, 6:00 PM (Europe/Lisbon). Say it as written here.",
    );
    expect(routines.drafts[0]?.allow).toEqual([
      { command: "mail send", kind: "send", connection: "conn-mail", to: ["ana@example.com", "bob@example.com"], perRun: 1, perDay: 3 },
      // Without per-day, per-run times the routine's times a day.
      { command: "calendar add", kind: "event", connection: "conn-calendar", perRun: 1, perDay: 2 },
      {
        command: "app act",
        kind: "app",
        connection: "conn-github",
        tool: "github.comment",
        fields: [
          { name: "owner", value: "example" },
          { name: "number", value: 12 },
        ],
        perRun: 2,
        perDay: 4,
      },
    ]);
    expect(connectors.asked).toEqual([
      { namespace: "mail", level: "act" },
      { namespace: "calendar", level: "act", account: "Home" },
      { namespace: "app", provider: "github", level: "act" },
    ]);
  });

  test("allows the test send without an account, in a build that offers it", async () => {
    const routines = fakeRoutines();
    const connectors = fakeConnectors();
    await session({ routines, connectors }).run(`${Create} --allow "test send to=ana@example.com"`);
    expect(routines.drafts[0]?.allow).toEqual([{ command: "test send", kind: "send", connection: "test", to: ["ana@example.com"], perRun: 1, perDay: 2 }]);
    expect(connectors.asked).toEqual([]);
  });

  test.for([
    ["browser pay --ref e3", "--allow 1 names a command a routine can't run without asking. It takes mail send, calendar add, calendar change or app act."],
    ["call start", "--allow 1 names a command a routine can't run without asking. It takes mail send, calendar add, calendar change or app act."],
    ["mail send cc=bob@example.com", "--allow 1: cc isn't one it takes."],
    ["mail send tool=gmail.send", "--allow 1: tool isn't one it takes."],
    ["mail send to=ana@example.com to=ana@example.com", "--allow 1: to is out of bounds."],
    ["mail send per-run=21", "--allow 1: per-run is out of bounds."],
    ["mail send per-run=3 per-day=2", "--allow 1: per-day is out of bounds."],
    ["mail send per-day=51", "--allow 1: per-day is out of bounds."],
    ["app act", "--allow 1: app act needs tool=<tool>."],
    ["app act tool=github.search", "--allow 1: tool names no act tool."],
  ])("refuses --allow %s before any card opens", async ([allow, message]) => {
    const routines = fakeRoutines();
    expect(await session({ routines, connectors: fakeConnectors() }).run(`${Create} --allow "${allow}"`)).toBe(`error invalid_flag_value: ${message}`);
    expect(routines.drafts).toEqual([]);
  });

  test("refuses two allowances the same, and none on a new routine", async () => {
    const run = session({ routines: fakeRoutines(), connectors: fakeConnectors() });
    expect(await run.run(`${Create} --allow "mail send to=ana@example.com" --allow "mail send to=ana@example.com"`)).toBe(
      "error invalid_flag_value: --allow 2 is the same as an earlier one.",
    );
    expect(await run.run(`${Create} --allow none`)).toBe("error invalid_flag_value: --allow none drops them all, so it goes alone, on an update.");
  });

  test("passes the account's own refusal on, as the command itself would meet it", async () => {
    expect(await session({ routines: fakeRoutines(), connectors: fakeConnectors() }).run(`${Create} --allow "mail send account=Nobody"`)).toBe(
      "error not_connected: No account of theirs is connected for that.",
    );
  });

  test("changes them on an update, keeps them without --allow, and drops them with --allow none", async () => {
    const routines = fakeRoutines();
    const run = session({ routines, connectors: fakeConnectors() });
    await run.run(`sylo schedule update --id ${ID} --allow "mail send to=ana@example.com"`);
    await run.run(`sylo schedule update --id ${ID} --at 08:00`);
    await run.run(`sylo schedule update --id ${ID} --allow none`);
    expect(routines.changes.map(([, change]) => change.allow)).toEqual([
      [{ command: "mail send", kind: "send", connection: "conn-mail", to: ["ana@example.com"], perRun: 1, perDay: 1 }],
      undefined,
      [],
    ]);
  });

  test("lists a routine's allowances, one line each", async () => {
    const allow = [
      { command: "mail send", kind: "send", connection: "conn-mail", to: ["ana@example.com"], perRun: 1, perDay: 2 },
      { command: "app act", kind: "delete", connection: "conn-todo", what: "task", perRun: 3, perDay: 9 },
      {
        command: "app act",
        kind: "app",
        connection: "conn-github",
        tool: "github.comment",
        fields: [{ name: "owner", value: "example" }],
        perRun: 1,
        perDay: 1,
      },
    ] satisfies RoutineAllowance[];
    const routines = { ...fakeRoutines(), list: async () => [{ ...BRIEF, allow }] };
    const lines = (await session({ routines }).run("sylo schedule list")).split("\n");
    expect(lines.filter((line) => line.startsWith("  may: "))).toEqual([
      "  may: mail send to ana@example.com, 1 a run, 2 a day",
      "  may: app act what task, 3 a run, 9 a day",
      "  may: app act tool github.comment with owner=example, 1 a run, 1 a day",
    ]);
  });
});
