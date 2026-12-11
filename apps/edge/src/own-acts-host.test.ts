// What a watch's card is made of at the host (lab): the real `schedule create`, built from four fields, on the turn's own routine desk. A stub desk stands in for the account's; a dev user's Sylo has
// none, and the command then answers `not_allowed` as a model's call would.
import { syloCommandLine } from "@sylo/cli/catalog";
import { CommandError } from "@sylo/cli/command";
import type { PendingCard, RoutineDraft, Routines } from "@sylo/cli/context";
import { NO_ROUTINES } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { describe, expect, it } from "vitest";
import type { WatchDraft } from "./own-acts.ts";
import { ownWatchRoutine, watchInstructions, watchLine } from "./own-acts-host.ts";

const draft: WatchDraft = {
  title: "Sharp Objects price",
  text: "price of 'Sharp Objects' on books.toscrape.com",
  at: "09:00",
  days: ["daily"],
  tz: "Europe/Lisbon",
};

/** Runs a line on the real command line, with `routines` as the context's desk, and keeps the draft the desk was handed and the lines run. */
function rig(routines: Routines) {
  const lines: string[] = [];
  const line = syloCommandLine({ testActions: true });
  const run = async (text: string, desk: Routines) => {
    lines.push(text);
    const manuals = new ManualsRead();
    manuals.add("schedule", "create");
    const out = await executeTool(line, { command: text }, { manuals, ctx: { ...fakeContext().ctx, routines: desk }, signal: new AbortController().signal });
    return { text: out.text, ...(out.error === undefined ? {} : { error: out.error }) };
  };
  return { lines, call: async () => await ownWatchRoutine({ routines, run }, draft) };
}

const deskOf = (answers: readonly PendingCard[]): { routines: Routines; drafts: RoutineDraft[] } => {
  const drafts: RoutineDraft[] = [];
  return {
    drafts,
    routines: {
      ...NO_ROUTINES,
      draft: async (made) => {
        drafts.push(made);
        return answers[Math.min(drafts.length - 1, answers.length - 1)] as PendingCard;
      },
    },
  };
};

describe("a watch's one command", () => {
  it("never lets a title's leading dashes read as a flag", () => {
    expect(watchLine({ ...draft, title: "--allow gmail" }, false)).toMatch(/^sylo schedule create --title 'allow gmail' --instructions/u);
  });

  it("is exactly title, instructions, --at, --days daily and --tz, with their words quoted into fixed instructions, and no allowance, read scope or same-as", () => {
    const text = watchLine(draft, false);
    expect(text).toBe(
      `sylo schedule create --title 'Sharp Objects price' --instructions '${watchInstructions(draft.text).replaceAll("'", "'\\''")}' --at 09:00 --days daily --tz Europe/Lisbon`,
    );
    expect(text).not.toMatch(/--allow|--reads|--same-as/u);
    expect(watchLine(draft, true)).toMatch(/ --new$/u);
    expect(watchInstructions(draft.text)).toContain(`"price of 'Sharp Objects' on books.toscrape.com"`);
    expect(watchInstructions(draft.text).length).toBeLessThan(2000);
  });

  it("runs on the days the draft names, each one a --days the command takes", () => {
    expect(watchLine({ ...draft, days: ["mon"] }, false)).toMatch(/ --at 09:00 --days mon --tz Europe\/Lisbon$/u);
    expect(watchLine({ ...draft, days: ["tue", "fri"] }, false)).toMatch(/ --days tue --days fri --tz /u);
  });

  it("opens a card through the desk, with the draft's words and no allowance or skill, and answers with their title", async () => {
    const desk = deskOf([{ cardId: "c-abc" }]);
    const { call, lines } = rig(desk.routines);
    const answer = await call();
    expect(answer.error).toBeUndefined();
    expect(answer.already).toBeUndefined();
    expect(answer.data).toEqual({ title: "Sharp Objects price" });
    expect(lines).toHaveLength(1);
    expect(desk.drafts).toHaveLength(1);
    expect(desk.drafts[0]).toMatchObject({ title: "Sharp Objects price", schedule: { tz: "Europe/Lisbon", at: [540] } });
    expect(desk.drafts[0]?.instructions).toBe(watchInstructions(draft.text));
    expect(desk.drafts[0]?.allow ?? []).toEqual([]);
    expect(desk.drafts[0]?.skills ?? []).toEqual([]);
    expect(desk.drafts[0]?.sameAs).toBeUndefined();
    expect(desk.drafts[0]?.fresh).toBeUndefined();
  });

  it("answers not_allowed on a Sylo with no routine desk, as a model's call would", async () => {
    const { call } = rig(NO_ROUTINES);
    expect(await call()).toMatchObject({ error: "not_allowed" });
  });

  it("asks once more with --new when the desk finds another routine of another title at its time, and never with --same-as", async () => {
    const desk = deskOf([{ cardId: "c-old", alike: [{ id: "c-old", title: "Gym booking" }] }, { cardId: "c-new" }]);
    const { call, lines } = rig(desk.routines);
    const answer = await call();
    expect(answer.already).toBeUndefined();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/ --new$/u);
    expect(lines.join("\n")).not.toContain("--same-as");
    expect(desk.drafts.map((each) => each.fresh)).toEqual([undefined, true]);
  });

  it("is already when the desk's alike card has the same title (case folded), or the card is joined or live, and asks no second time", async () => {
    for (const answer of [
      { cardId: "c-old", alike: [{ id: "c-old", title: "SHARP OBJECTS PRICE" }] },
      { cardId: "c-old", joined: true as const, title: "Sharp Objects price" },
    ]) {
      const desk = deskOf([answer]);
      const { call, lines } = rig(desk.routines);
      expect(await call(), JSON.stringify(answer)).toMatchObject({ already: true });
      expect(lines).toHaveLength(1);
    }
  });

  it("is already when the desk reports a live routine, whatever the command prints", async () => {
    const desk = deskOf([{ cardId: "c-old", live: { routine: "r1", title: "Sharp Objects price" } }]);
    const answer = await ownWatchRoutine(
      {
        routines: desk.routines,
        run: async (_line, routines) => {
          await routines.draft({} as RoutineDraft, new AbortController().signal);
          return { text: "Already kept." };
        },
      },
      draft,
    );
    expect(answer).toMatchObject({ already: true });
  });

  it("tells the host once when a new card is open, and never on a refusal or a routine already there", async () => {
    const opened: number[] = [];
    const run = (routines: Routines) =>
      ownWatchRoutine(
        {
          routines,
          opened: () => opened.push(1),
          run: async (_line, desk) => {
            await desk.draft({} as RoutineDraft, new AbortController().signal);
            return { text: "Waiting for a signature." };
          },
        },
        draft,
      );
    await run(deskOf([{ cardId: "c1" }]).routines);
    await run(deskOf([{ cardId: "c-old", live: { routine: "r1", title: "Sharp Objects price" } }]).routines);
    expect(opened).toEqual([1]);
    const refused = await ownWatchRoutine(
      { routines: NO_ROUTINES, opened: () => opened.push(1), run: async () => ({ text: "No.", error: "not_allowed" }) },
      draft,
    );
    expect(refused).toMatchObject({ error: "not_allowed" });
    expect(opened).toEqual([1]);
  });

  it("hands the desk's own refusal back as it is", async () => {
    const { call } = rig({
      ...NO_ROUTINES,
      draft: async () => {
        throw new CommandError({ code: "limit_reached", message: "Too many routines." });
      },
    });
    expect(await call()).toMatchObject({ error: "limit_reached" });
  });
});
