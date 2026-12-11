// Every word "What Sylo keeps" can show or say (./view), built for every state and held to what the screen may claim: the list is in
// that file's header, and it is the one the pull request that enforces the setting settled.
import { type KeepingSetting, MAX_LEFT_OUT, MAX_LEFT_OUT_BYTES, MAX_LEFT_OUT_TOPIC } from "@sylo/protocol/client/keeping";
import { describe, expect, it } from "vitest";

import type { KeepingChange, KeepingHeld, KeepingState, KeepingStatus, KeepingWhy } from "./source";
import { failedWords, keepingSays, keepingTitle, keepingView, keepsOf, noticeOf, placesOf, previewWords, printWords, topicProblemWords } from "./view";

const NAME = "Sylo";
const SETTING: KeepingSetting = { remember: true, say: true, leaveOut: ["health", "work gossip"] };
const ready = (setting: KeepingSetting = SETTING, more: Partial<KeepingState> = {}): KeepingState => ({ status: "ready", shown: { setting }, ...more });
const STATUSES: readonly KeepingStatus[] = ["loading", "ready", "checking", "offline", "locked", "older", "silent", "unavailable"];
const CHANGES: readonly KeepingChange[] = [
  { kind: "remember", on: false },
  { kind: "remember", on: true },
  { kind: "say", on: false },
  { kind: "say", on: true },
  { kind: "leave", topic: "money" },
  { kind: "allow", topic: "health" },
  { kind: "again" },
];
const WHYS: readonly KeepingWhy[] = [
  "offline",
  "busy",
  "changed",
  "reread",
  "unknown",
  "refused",
  "topic_empty",
  "topic_too_long",
  "topic_characters",
  "topic_twice",
  "too_many",
  "too_long_together",
];
const HELDS: readonly KeepingHeld[] = ["offline", "locked", "slow"];
const EIGHT = Array.from({ length: MAX_LEFT_OUT }, (_, i) => `topic ${i + 1}`);
const LONG = Array.from({ length: MAX_LEFT_OUT_BYTES / MAX_LEFT_OUT_TOPIC }, (_, i) => `${i}`.padEnd(MAX_LEFT_OUT_TOPIC, "x"));

/** Every sentence a view holds, wherever it is drawn or read out. */
function wordsOf(state: KeepingState, draft = "", asked = false): string[] {
  const view = keepingView(state, { name: NAME, draft, asked });
  const leaveOut = view.leaveOut;
  return [
    view.title,
    view.loadingLabel,
    view.notice?.line,
    view.again?.label,
    view.again?.hint,
    view.remember?.title,
    view.remember?.line,
    view.say?.title,
    view.say?.line,
    view.switchesSaid?.words,
    leaveOut?.lede,
    leaveOut?.note,
    leaveOut?.full,
    leaveOut?.add.placeholder,
    leaveOut?.add.label,
    leaveOut?.add.helper,
    leaveOut?.add.problem,
    leaveOut?.add.add,
    leaveOut?.said?.words,
    ...(leaveOut?.topics.flatMap((topic) => [topic.label, topic.hint]) ?? []),
    ...view.print,
    view.disclosure?.line,
    view.disclosure?.link,
    view.disclosure?.hint,
  ].filter((words): words is string => words !== undefined);
}

/** Every state the screen can be in, with every change on its way, held up and failed, and every kind of list. */
function everyState(): KeepingState[] {
  const states: KeepingState[] = [];
  for (const status of STATUSES) {
    states.push({ status });
    if (status === "loading" || status === "older") continue;
    for (const setting of [SETTING, { remember: false, say: false, leaveOut: [] }, { ...SETTING, leaveOut: EIGHT }, { ...SETTING, leaveOut: LONG }]) {
      const shown =
        status === "unavailable"
          ? [
              { setting, anew: "last" as const },
              { setting: { ...setting, remember: false }, anew: "older" as const },
              { setting, anew: "fresh" as const },
            ]
          : [{ setting }];
      for (const each of shown) {
        states.push({ status, shown: each });
        for (const change of CHANGES) {
          states.push({ status, shown: each, doing: { change } });
          for (const held of HELDS) states.push({ status, shown: each, doing: { change, held } });
          for (const why of WHYS) states.push({ status, shown: each, failed: { change, why } });
        }
      }
    }
  }
  return states;
}

/** Every sentence there is to read or hear, in a signed-in build. */
function everySentence(): string[] {
  const said = new Set<string>();
  for (const state of everyState()) {
    for (const draft of ["", "money", "HEALTH", "Dr. Patel", "x".repeat(MAX_LEFT_OUT_TOPIC + 3)]) {
      for (const asked of [false, true]) for (const words of wordsOf(state, draft, asked)) said.add(words);
    }
  }
  for (const change of CHANGES) said.add(keepingSays({ seq: 1, kind: "done", change }));
  said.add(keepingSays({ seq: 1, kind: "moved" }));
  said.add(keepingSays({ seq: 1, kind: "moved", reread: true }));
  return [...said];
}

describe("the page for each state", () => {
  it("is its bones while no setting has been read and one is on its way, and never bones in any other state", () => {
    const view = keepingView({ status: "loading" }, { name: NAME });
    expect(view).toMatchObject({ loading: true, loadingLabel: "Reading what Sylo keeps", title: "What Sylo keeps" });
    expect(view.remember).toBeUndefined();
    expect(view.leaveOut).toBeUndefined();
    for (const status of STATUSES.filter((each) => each !== "loading")) {
      expect(keepingView({ status }, { name: NAME }).loading, status).toBe(false);
      expect(keepingView({ status, shown: { setting: SETTING } }, { name: NAME }).loading, status).toBe(false);
    }
  });

  it("shows the setting as your Sylo keeps it, with every control taking a press, and no sentence over it", () => {
    const view = keepingView(ready(), { name: NAME });
    expect(view.notice).toBeUndefined();
    expect(view.again).toBeUndefined();
    expect(view.remember).toEqual({
      title: "Remember new things",
      line: "Sylo remembers facts; you can edit or delete anything.",
      value: true,
      disabled: false,
      busy: false,
    });
    expect(view.say).toEqual({
      title: "Tell me when it remembers",
      line: "Shows a “Remembered” card in chat.",
      value: true,
      disabled: false,
      busy: false,
    });
    expect(view.leaveOut).toEqual({
      lede: "Facts with these words won’t be kept.",
      topics: [
        { topic: "health", label: "health. Remove", hint: "Takes it off the list. New facts may hold it again.", busy: false, disabled: false },
        { topic: "work gossip", label: "work gossip. Remove", hint: "Takes it off the list. New facts may hold it again.", busy: false, disabled: false },
      ],
      add: {
        placeholder: "Add a topic",
        label: "A topic to leave out",
        helper: `A word or a few, up to ${MAX_LEFT_OUT_TOPIC} characters.`,
        ready: false,
        disabled: false,
        busy: false,
        add: "Add",
      },
    });
    // the switches read as the setting does, whichever way it stands
    const off = keepingView(ready({ remember: false, say: false, leaveOut: [] }), { name: NAME });
    expect([off.remember?.value, off.say?.value, off.leaveOut?.topics]).toEqual([false, false, []]);
  });

  it("says why nothing can be changed in every other state, in that state's own words", () => {
    const last = { setting: SETTING };
    const line = (state: Pick<KeepingState, "status" | "shown">) => noticeOf(state, NAME)?.line;
    expect(line({ status: "ready", shown: last })).toBeUndefined();
    expect(line({ status: "loading" })).toBeUndefined();
    expect(line({ status: "checking", shown: last })).toBe("Checking with Sylo… This is the setting as this device last read it.");
    expect(line({ status: "offline" })).toBe(
      "This device isn’t connected to Sylo, so its setting can’t be read or changed just now. It shows here once it is.",
    );
    expect(line({ status: "offline", shown: last })).toBe(
      "This device isn’t connected to Sylo, so nothing can be changed here just now. This is the setting as this device last read it.",
    );
    expect(line({ status: "locked" })).toBe("Sylo is sealed, so this device can’t read or change its setting yet. It shows here once it can.");
    expect(line({ status: "locked", shown: last })).toBe(
      "Sylo is sealed, so nothing can be changed here just now. This is the setting as this device last read it.",
    );
    expect(line({ status: "older" })).toBe(
      "Sylo is running a version that can’t take this yet. Until it can there is no setting to show: Sylo adds facts as it judges, and leaves nothing out.",
    );
    expect(line({ status: "silent" })).toBe("Sylo hasn’t sent this setting yet, so nothing can be changed here just now. It shows here once it comes.");
    expect(line({ status: "silent", shown: last })).toBe(
      "Sylo hasn’t sent this setting yet, so nothing can be changed here just now. This is the setting as this device last read it.",
    );
    expect(line({ status: "unavailable", shown: { setting: SETTING, anew: "last" } })).toBe(
      "Sylo can’t read this setting as it is kept, so it is adding no facts until the setting is set again. “Set it again” writes the setting as this device last read it, shown here. Change what you want afterwards.",
    );
    expect(line({ status: "unavailable", shown: { setting: { remember: false, say: true, leaveOut: [] }, anew: "fresh" } })).toBe(
      "Sylo can’t read this setting as it is kept, so it is adding no facts until the setting is set again. “Set it again” starts it over as shown here, with “Remember new things” off and nothing left out. Turn on what you want afterwards.",
    );
    // an older Sylo has no setting, so the page says nothing of what one does, or of who is sent its topics
    const older = keepingView({ status: "older" }, { name: NAME });
    expect([older.print, older.disclosure]).toEqual([[], undefined]);
    for (const status of STATUSES.filter((each) => each !== "older")) {
      const view = keepingView({ status }, { name: NAME });
      expect(view.print, status).toEqual(printWords(NAME));
      expect(view.disclosure?.link, status).toBe("See who gets them");
    }
    // each state has words of its own: no two read the same
    for (const shown of [undefined, last]) {
      const lines = STATUSES.map((status) => line({ status, ...(shown === undefined ? {} : { shown }) })).filter((each) => each !== undefined);
      expect(lines).toHaveLength(STATUSES.length - 2);
      expect(new Set(lines).size).toBe(lines.length);
    }
    // and your Sylo's own name starts the sentence where it leads it ("Your Sylo is running a version that can’t take this yet.")
    expect(noticeOf({ status: "older" }, "your Sylo")?.line.startsWith("Your Sylo is running a version that can’t take this yet.")).toBe(true);
  });

  it("turns every control off in every state but the one where the setting is your Sylo's now", () => {
    for (const status of STATUSES.filter((each) => each !== "ready" && each !== "loading" && each !== "older")) {
      const view = keepingView(
        { status, shown: { setting: SETTING, ...(status === "unavailable" ? { anew: "last" as const } : {}) } },
        { name: NAME, draft: "money" },
      );
      expect(view.notice?.kind, status).toBe(status);
      expect(view.remember?.disabled, status).toBe(true);
      expect(view.say?.disabled, status).toBe(true);
      expect(view.leaveOut?.add.disabled, status).toBe(true);
      expect(view.leaveOut?.add.ready, status).toBe(false);
      expect(
        view.leaveOut?.topics.every((topic) => topic.disabled),
        status,
      ).toBe(true);
      // and they still read as last read: off is not "unset"
      expect(view.remember?.value, status).toBe(true);
      // setting it again is offered only where your Sylo can't read the setting
      expect(view.again !== undefined, status).toBe(status === "unavailable");
    }
    // with nothing read there is nothing to draw but the sentence
    for (const status of ["offline", "locked", "older", "silent"] as const) {
      const view = keepingView({ status }, { name: NAME });
      expect([view.remember, view.say, view.leaveOut, view.again], status).toEqual([undefined, undefined, undefined, undefined]);
      expect(view.notice?.kind, status).toBe(status);
    }
  });

  it("offers Set it again where your Sylo can't read the setting, and says so while it is on its way", () => {
    const shown = { setting: { remember: false, say: true, leaveOut: [] }, anew: "fresh" as const };
    const view = keepingView({ status: "unavailable", shown }, { name: NAME });
    expect(view.again).toEqual({ label: "Set it again", hint: "Writes the setting shown here over the setting Sylo can’t read", busy: false, disabled: false });
    expect(view.remember).toMatchObject({ value: false, disabled: true });
    const going = keepingView({ status: "unavailable", shown, doing: { change: { kind: "again" } } }, { name: NAME });
    expect(going.again).toMatchObject({ label: "Setting it again…", busy: true, disabled: true });
    const failed = keepingView({ status: "unavailable", shown, failed: { change: { kind: "again" }, why: "busy" } }, { name: NAME });
    expect(failed.switchesSaid).toEqual({ words: "Sylo is busy just now, so it wasn’t set again. Try again in a moment.", failed: true });
    expect(failed.again).toMatchObject({ label: "Set it again", disabled: false });
  });
});

describe("what Set it again writes, said before it is pressed", () => {
  const CANT = "Sylo can’t read this setting as it is kept, so it is adding no facts until the setting is set again.";
  const line = (shown: NonNullable<KeepingState["shown"]>): string | undefined => keepingView({ status: "unavailable", shown }, { name: NAME }).notice?.line;

  it("has a sentence for each of the three things it can write, and each says what the controls under it show", () => {
    // the record broke at the version this device read: the reading, exactly
    expect(line({ setting: SETTING, anew: "last" })).toBe(
      `${CANT} “Set it again” writes the setting as this device last read it, shown here. Change what you want afterwards.`,
    );
    // it broke at another version: something may have happened that this device didn't see, so remembering is written off
    const older = `${CANT} It may have been changed on another device since this device last read it, so “Set it again” writes the topics and “Tell me when it remembers” as last read here, with “Remember new things” off, as shown. Turn on what you want afterwards.`;
    expect(line({ setting: { ...SETTING, remember: false }, anew: "older" })).toBe(older);
    // nothing read here: started over
    expect(line({ setting: { remember: false, say: true, leaveOut: [] }, anew: "fresh" })).toBe(
      `${CANT} “Set it again” starts it over as shown here, with “Remember new things” off and nothing left out. Turn on what you want afterwards.`,
    );
    // three sentences, and where the controls sit says so when one gives way to another
    const three = new Set(
      (["last", "older", "fresh"] as const).map((anew) => placesOf(keepingView({ status: "unavailable", shown: { setting: SETTING, anew } }, { name: NAME }))),
    );
    expect(three.size).toBe(3);
  });

  it("never says remembering is written on unless it is the reading itself, and the switch under the sentence agrees", () => {
    for (const anew of ["older", "fresh"] as const) {
      const view = keepingView({ status: "unavailable", shown: { setting: { ...SETTING, remember: false }, anew } }, { name: NAME });
      expect(view.notice?.line).toContain("with “Remember new things” off");
      expect(view.remember?.value).toBe(false);
    }
    const last = keepingView({ status: "unavailable", shown: { setting: SETTING, anew: "last" } }, { name: NAME });
    expect(last.notice?.line).not.toContain("“Remember new things” off");
    expect(last.remember?.value).toBe(true);
  });
});

describe("a setting your Sylo can't read, as it is drawn", () => {
  it("marks each switch as what setting it again writes: a switch there shows no state of your Sylo's, and says so itself", () => {
    const WRITES = "This is what “Set it again” writes, not what Sylo keeps now.";
    for (const anew of ["last", "older", "fresh"] as const) {
      for (const setting of [SETTING, { remember: false, say: false, leaveOut: [] }]) {
        const view = keepingView({ status: "unavailable", shown: { setting, anew } }, { name: NAME });
        // the switch's line is its hint to a screen reader: heard with "on", it says whose "on" that is
        expect(view.remember).toMatchObject({ line: WRITES, value: setting.remember, disabled: true });
        expect(view.say).toMatchObject({ line: WRITES, value: setting.say, disabled: true });
        // and a topic there is no topic your Sylo leaves out now: its chip offers nothing, and says what it is
        for (const topic of view.leaveOut?.topics ?? []) {
          expect(topic).toMatchObject({ disabled: true, label: `${topic.topic}. On the list “Set it again” writes`, hint: "" });
        }
        expect(view.leaveOut?.lede).toBe(
          setting.leaveOut.length === 0
            ? "“Set it again” writes no topics here. Until then Sylo adds no facts at all."
            : "The topics “Set it again” writes. Until then Sylo adds no facts at all.",
        );
      }
    }
    // while it is being set again, too
    const going = keepingView({ status: "unavailable", shown: { setting: SETTING, anew: "last" }, doing: { change: { kind: "again" } } }, { name: NAME });
    expect(going.remember?.line).toBe(WRITES);
    // and in no other state: there a switch reads as your Sylo keeps it, or as this device last read it, under a sentence that says so
    for (const status of STATUSES) {
      if (status === "unavailable" || status === "loading" || status === "older") continue;
      const view = keepingView({ status, shown: { setting: SETTING } }, { name: NAME });
      expect(view.remember?.line, status).toBe("Sylo remembers facts; you can edit or delete anything.");
      expect(view.leaveOut?.topics[0]).toMatchObject({ label: "health. Remove" });
      expect(view.leaveOut?.lede, status).toContain("won’t be kept");
    }
  });
});

describe("a change on its way", () => {
  it("is said on the control that was pressed, which still reads as your Sylo last answered, and nothing else takes a press", () => {
    const off = keepingView(ready(SETTING, { doing: { change: { kind: "remember", on: false } } }), { name: NAME, draft: "money" });
    expect(off.remember).toMatchObject({ line: "Turning off…", value: true, busy: true, disabled: true });
    expect(off.say).toMatchObject({ busy: false, disabled: true });
    expect(off.leaveOut?.add).toMatchObject({ disabled: true, ready: false, busy: false, add: "Add" });
    expect(off.leaveOut?.topics.every((topic) => topic.disabled && !topic.busy)).toBe(true);
    const on = keepingView(ready({ ...SETTING, say: false }, { doing: { change: { kind: "say", on: true } } }), { name: NAME });
    expect(on.say).toMatchObject({ line: "Turning on…", value: false, busy: true });
    expect(on.remember).toMatchObject({ busy: false, disabled: true });
    const adding = keepingView(ready(SETTING, { doing: { change: { kind: "leave", topic: "money" } } }), { name: NAME, draft: "money" });
    expect(adding.leaveOut?.add).toMatchObject({ add: "Adding…", busy: true, disabled: true, ready: false });
    expect(adding.leaveOut?.topics.map((topic) => topic.topic)).toEqual(["health", "work gossip"]);
    const removing = keepingView(ready(SETTING, { doing: { change: { kind: "allow", topic: "health" } } }), { name: NAME });
    expect(removing.leaveOut?.topics).toMatchObject([
      { topic: "health", label: "health. Removing…", busy: true, disabled: true },
      { topic: "work gossip", label: "work gossip. Remove", busy: false, disabled: true },
    ]);
  });

  it("says why it hasn't landed yet, where it was asked", () => {
    const held = (change: KeepingChange, why: KeepingHeld) => keepingView(ready(SETTING, { doing: { change, held: why } }), { name: NAME });
    expect(held({ kind: "remember", on: false }, "offline").switchesSaid).toEqual({
      words: "Not connected. This is kept here and sent when this device is back.",
      failed: false,
    });
    expect(held({ kind: "say", on: false }, "locked").switchesSaid).toEqual({
      words: "Sylo is sealed and can’t take this yet. It goes through once it can.",
      failed: false,
    });
    expect(held({ kind: "leave", topic: "money" }, "slow").leaveOut?.said).toEqual({ words: "Still waiting for Sylo to answer…", failed: false });
    expect(held({ kind: "leave", topic: "money" }, "slow").switchesSaid).toBeUndefined();
    expect(held({ kind: "remember", on: false }, "slow").leaveOut?.said).toBeUndefined();
    // on its way with nothing holding it up, the control's own words are enough
    const going = keepingView(ready(SETTING, { doing: { change: { kind: "remember", on: false } } }), { name: NAME });
    expect([going.switchesSaid, going.leaveOut?.said]).toEqual([undefined, undefined]);
  });
});

describe("a change that wasn't made", () => {
  it("says why, in whole sentences, for each thing that can be asked", () => {
    const said = (change: KeepingChange, why: KeepingWhy) => failedWords({ change, why }, NAME);
    const off: KeepingChange = { kind: "remember", on: false };
    const add: KeepingChange = { kind: "leave", topic: " Money " };
    const remove: KeepingChange = { kind: "allow", topic: "health" };
    expect(said(off, "offline")).toBe("Not connected, so this wasn’t changed.");
    expect(said(add, "offline")).toBe("Not connected, so “Money” wasn’t added.");
    expect(said(remove, "offline")).toBe("Not connected, so “health” wasn’t removed.");
    expect(said({ kind: "again" }, "offline")).toBe("Not connected, so it wasn’t set again.");
    expect(said(off, "busy")).toBe("Sylo is busy just now, so this wasn’t changed. Try again in a moment.");
    expect(said(remove, "busy")).toBe("Sylo is busy just now, so “health” wasn’t removed. Try again in a moment.");
    expect(said(off, "changed")).toBe("The setting was changed on another device first, so this wasn’t changed. It reads as shown now.");
    expect(said(add, "changed")).toBe(
      "The setting was changed on another device first, so “Money” wasn’t added. It reads as shown now: add it again if you still want it.",
    );
    expect(said(remove, "changed")).toBe("The setting was changed on another device first, so “health” wasn’t removed. It reads as shown now.");
    // read again from another storage of your Sylo's, as the notes' own sentence says of a list: never "changed on another device"
    expect(said(off, "reread")).toBe("The setting was read again from Sylo, so this wasn’t changed.");
    expect(said(add, "reread")).toBe("The setting was read again from Sylo, so “Money” wasn’t added. Add it again if you still want it.");
    expect(said(remove, "reread")).toBe("The setting was read again from Sylo, so “health” wasn’t removed.");
    expect(said({ kind: "again" }, "reread")).toBe("The setting was read again from Sylo, so it wasn’t set again.");
    expect(said(off, "unknown")).toBe("Couldn’t confirm whether Sylo made this change. The setting shows here as Sylo sends it.");
    expect(said(off, "refused")).toBe("Sylo didn’t make this change.");
  });

  it("shows it under the controls it was asked from, and leaves every control taking a press", () => {
    const switches = keepingView(ready(SETTING, { failed: { change: { kind: "say", on: false }, why: "busy" } }), { name: NAME });
    expect(switches.switchesSaid).toEqual({ words: "Sylo is busy just now, so this wasn’t changed. Try again in a moment.", failed: true });
    expect(switches.leaveOut?.said).toBeUndefined();
    expect([switches.remember?.disabled, switches.say?.disabled, switches.leaveOut?.add.disabled]).toEqual([false, false, false]);
    const list = keepingView(ready(SETTING, { failed: { change: { kind: "allow", topic: "health" }, why: "changed" } }), { name: NAME });
    expect(list.leaveOut?.said?.failed).toBe(true);
    expect(list.switchesSaid).toBeUndefined();
  });

  it("keeps what was typed addable after a refusal, so the same topic can be asked for again", () => {
    const view = keepingView(ready(SETTING, { failed: { change: { kind: "leave", topic: "money" }, why: "changed" } }), { name: NAME, draft: "money" });
    expect(view.leaveOut?.add).toMatchObject({ ready: true, disabled: false, add: "Add" });
    expect(view.leaveOut?.said?.words).toContain("“money” wasn’t added");
  });
});

describe("a topic being typed", () => {
  const add = (draft: string, asked = false, setting: KeepingSetting = SETTING) => keepingView(ready(setting), { name: NAME, draft, asked }).leaveOut?.add;

  it("can be added once there is one that can be kept, and an empty field is told so only when Add is pressed", () => {
    expect(add("")).toMatchObject({ ready: false, disabled: false });
    expect(add("")?.problem).toBeUndefined();
    expect(add("   ")?.problem).toBeUndefined();
    expect(add("", true)?.problem).toBe("Write a topic first.");
    expect(add("money")).toMatchObject({ ready: true, disabled: false });
    expect(add("money")?.problem).toBeUndefined();
  });

  it("says what is wrong with it as it is typed, in plain words", () => {
    expect(add("x".repeat(MAX_LEFT_OUT_TOPIC + 1))).toMatchObject({
      problem: `That’s 1 character too long. A topic holds ${MAX_LEFT_OUT_TOPIC} at most.`,
      ready: false,
    });
    expect(add("x".repeat(MAX_LEFT_OUT_TOPIC + 9))?.problem).toBe(`That’s 9 characters too long. A topic holds ${MAX_LEFT_OUT_TOPIC} at most.`);
    // counted as a person counts, and as it would be kept: spaces at the ends and doubled between words don't count
    expect(add(`  ${"x".repeat(MAX_LEFT_OUT_TOPIC - 2)}   y  `)?.problem).toBeUndefined();
    expect(add("😀".repeat(2))?.problem).toBe(
      "A topic can’t be kept as written here. Use plain letters and numbers, starting with one, with only spaces, hyphens and apostrophes between them.",
    );
    expect(add("Dr. Patel")).toMatchObject({ ready: false });
    expect(add("Health")?.problem).toBe("“Health” is already on the list.");
    // said as it is typed, before anything was asked: it says nothing of an adding that wasn't tried
    expect(topicProblemWords("too_long_together", "a longer topic")).toBe("The list has no room for a topic this long. Shorten it, or remove a topic first.");
    // one character can't be shortened: a letter of three bytes may find no room where a plain one would
    expect(topicProblemWords("too_long_together", " 健 ")).toBe("The list has no room for “健”. Remove a topic first.");
    expect(topicProblemWords("too_many", "money")).toBe("The list is full, so “money” wasn’t added. Remove a topic to add another.");
  });

  it("says the list is full in place of the field, whether it is full by its count or by its length, and names no number of topics", () => {
    for (const leaveOut of [EIGHT, LONG]) {
      const view = keepingView(ready({ ...SETTING, leaveOut }), { name: NAME, draft: "money", asked: true });
      expect(view.leaveOut?.full).toBe("The list is full. Remove a topic to add another.");
      expect(view.leaveOut?.add).toMatchObject({ disabled: true, ready: false });
      expect(view.leaveOut?.add.problem).toBeUndefined();
      // every topic can still be taken off
      expect(view.leaveOut?.topics.every((topic) => !topic.disabled)).toBe(true);
    }
    expect(keepingView(ready(), { name: NAME }).leaveOut?.full).toBeUndefined();
    // a list with room for a short topic and none for a long one says so of the topic, not of the list
    const tight = [...LONG.slice(1), "x".repeat(MAX_LEFT_OUT_TOPIC - 4)];
    expect(add("abc", false, { ...SETTING, leaveOut: tight })).toMatchObject({ ready: true });
    expect(add("abcdefgh", false, { ...SETTING, leaveOut: tight })?.problem).toBe(
      "The list has no room for a topic this long. Shorten it, or remove a topic first.",
    );
    // a list a plain letter still fits is not full, though a letter of three bytes has no room: said of the letter, with nothing to shorten
    const brim = [...LONG.slice(1), "x".repeat(MAX_LEFT_OUT_TOPIC - 2)];
    expect(keepingView(ready({ ...SETTING, leaveOut: brim }), { name: NAME }).leaveOut?.full).toBeUndefined();
    expect(add("a", false, { ...SETTING, leaveOut: brim })).toMatchObject({ ready: true });
    expect(add("健", false, { ...SETTING, leaveOut: brim })).toMatchObject({ ready: false, problem: "The list has no room for “健”. Remove a topic first." });
  });

  it("is said once: a refusal of what is still typed doesn't repeat under the field", () => {
    const view = keepingView(ready(SETTING, { failed: { change: { kind: "leave", topic: "Health" }, why: "topic_twice" } }), { name: NAME, draft: "Health" });
    expect(view.leaveOut?.add.problem).toBe("“Health” is already on the list.");
    expect(view.leaveOut?.said).toBeUndefined();
  });
});

describe("what is said aloud", () => {
  it("says each change as it lands, and one that arrives from another device", () => {
    expect(keepingSays({ seq: 1, kind: "done", change: { kind: "remember", on: false } })).toBe("“Remember new things” is off.");
    expect(keepingSays({ seq: 1, kind: "done", change: { kind: "remember", on: true } })).toBe("“Remember new things” is on.");
    expect(keepingSays({ seq: 1, kind: "done", change: { kind: "say", on: false } })).toBe("“Tell me when it remembers” is off.");
    expect(keepingSays({ seq: 1, kind: "done", change: { kind: "say", on: true } })).toBe("“Tell me when it remembers” is on.");
    expect(keepingSays({ seq: 1, kind: "done", change: { kind: "leave", topic: " my  ex " } })).toBe("“my ex” is left out from now on.");
    expect(keepingSays({ seq: 1, kind: "done", change: { kind: "allow", topic: "health" } })).toBe("“health” is no longer left out.");
    expect(keepingSays({ seq: 1, kind: "done", change: { kind: "again" } })).toBe("The setting is set again, as shown.");
    expect(keepingSays({ seq: 2, kind: "moved" })).toBe("This setting was changed on another device. It reads as shown now.");
    // read again by your Sylo: no device is said to have changed it
    expect(keepingSays({ seq: 3, kind: "moved", reread: true })).toBe("This setting was read again. It reads as shown now.");
  });
});

describe("where the controls sit", () => {
  const places = (state: KeepingState, draft = "", asked = false): string => placesOf(keepingView(state, { name: NAME, draft, asked }));

  it("moves when a sentence comes, goes or changes over the controls or between the switches and the list", () => {
    const still = places(ready());
    // a change to a switch that wasn't made is said under the switches, which pushes the list, its chips and its field down
    for (const why of ["busy", "changed", "unknown", "refused", "offline"] as const) {
      expect(places(ready(SETTING, { failed: { change: { kind: "remember", on: false }, why } })), why).not.toBe(still);
      expect(places(ready(SETTING, { failed: { change: { kind: "again" }, why } })), why).not.toBe(still);
    }
    // one refusal after another, in other words
    expect(places(ready(SETTING, { failed: { change: { kind: "say", on: false }, why: "busy" } }))).not.toBe(
      places(ready(SETTING, { failed: { change: { kind: "say", on: false }, why: "changed" } })),
    );
    // why a change on its way waits, as it comes and as it goes
    expect(places(ready(SETTING, { doing: { change: { kind: "say", on: false }, held: "slow" } }))).not.toBe(still);
    // the sentence over the controls: each state's own, and the two for a setting that can't be read
    const seen = new Set(STATUSES.filter((status) => status !== "loading").map((status) => places({ status, shown: { setting: SETTING } })));
    expect(seen.size).toBe(STATUSES.length - 1);
    expect(places({ status: "unavailable", shown: { setting: SETTING, anew: "last" } })).not.toBe(
      places({ status: "unavailable", shown: { setting: SETTING, anew: "fresh" } }),
    );
  });

  it("stays as it was for what is written under the list's field, which moves no control: what is typed, and what became of a topic", () => {
    const still = places(ready());
    expect(places(ready(), "money")).toBe(still);
    expect(places(ready(), "Dr. Patel")).toBe(still);
    expect(places(ready(), "", true)).toBe(still);
    expect(places(ready(SETTING, { failed: { change: { kind: "leave", topic: "money" }, why: "busy" } }), "money")).toBe(still);
    expect(places(ready(SETTING, { failed: { change: { kind: "allow", topic: "health" }, why: "changed" } }))).toBe(still);
    // a change on its way with nothing holding it up says so on its own control, which keeps its height
    expect(places(ready(SETTING, { doing: { change: { kind: "remember", on: false } } }))).toBe(still);
    expect(places(ready(SETTING, { doing: { change: { kind: "allow", topic: "health" } } }))).toBe(still);
  });

  it("holds no word of a topic", () => {
    for (const state of everyState()) {
      const at = places(state, "my salary");
      for (const topic of [...(state.shown?.setting.leaveOut ?? []), "my salary", "money"]) expect(at).not.toContain(topic);
    }
  });
});

describe("whether your Sylo adds facts, for Mepedia's own sentence", () => {
  it("goes by the setting shown, and never says on where it adds nothing", () => {
    expect(keepsOf(ready())).toBe("on");
    expect(keepsOf(ready({ ...SETTING, remember: false }))).toBe("off");
    // as last read for the moment a connection is being checked
    expect(keepsOf({ status: "checking", shown: { setting: { ...SETTING, remember: false } } })).toBe("off");
    expect(keepsOf({ status: "checking", shown: { setting: SETTING } })).toBe("on");
    expect(keepsOf({ status: "checking" })).toBe("unknown");
    // and not at all while this device can't ask: the setting last read may have been changed on another device since, and the
    // sentence over the list has no way to say "as last read"
    for (const status of ["offline", "locked", "silent"] as const) {
      expect(keepsOf({ status, shown: { setting: { ...SETTING, remember: false } } }), status).toBe("unknown");
      expect(keepsOf({ status, shown: { setting: SETTING } }), status).toBe("unknown");
      expect(keepsOf({ status }), status).toBe("unknown");
    }
    expect(keepsOf({ status: "loading" })).toBe("unknown");
    // a setting your Sylo can't read: it adds nothing, whatever this device last read
    expect(keepsOf({ status: "unavailable", shown: { setting: SETTING, anew: "last" } })).toBe("unreadable");
    // an older Sylo has no setting, and a source with none neither: both add notes as they always did
    expect(keepsOf({ status: "older" })).toBe("on");
    expect(keepsOf(undefined)).toBe("on");
  });
});

describe("the sample-data build's sample choices", () => {
  it("keep the words the page was designed with, and say nothing of devices or of who is sent what", () => {
    const view = keepingView(ready({ remember: true, say: true, leaveOut: ["my health"] }), { name: NAME, preview: true });
    expect(view.remember?.line).toBe("Sylo remembers facts; you can edit or delete anything.");
    expect(view.say?.line).toBe("Shows a “Remembered” card in chat.");
    expect(view.leaveOut).toMatchObject({
      lede: "Topics Sylo should never keep, like “my health” or “work gossip”.",
      note: "Not from Chat, not from an import.",
    });
    expect(view.print).toEqual(["In this preview, Sylo keeps something new only when you ask: start a message in Chat with “Remember that”."]);
    expect(view.print).toEqual(previewWords(NAME));
    expect(view.disclosure).toBeUndefined();
    // a signed-in build never reads them
    const live = wordsOf(ready()).join(" ");
    expect(live).not.toMatch(/In this preview|should never keep|Not from Chat/);
  });
});

describe("what the words claim", () => {
  const sentences = everySentence();

  it("covers every state, and makes a good many sentences", () => {
    expect(everyState().length).toBeGreaterThan(1000);
    expect(sentences.length).toBeGreaterThan(60);
  });

  it("says what the setting does, in the words that are true of it", () => {
    expect(printWords(NAME)).toEqual(["Matches words, not meaning. Facts you write yourself are kept."]);
    expect(keepingView(ready(), { name: NAME }).disclosure).toEqual({
      line: "These topics are sent to the model Sylo uses.",
      link: "See who gets them",
      hint: "Opens the list of who receives what you write",
    });
    expect(keepingTitle("your Sylo")).toBe("What your Sylo keeps");
  });

  it("never says your Sylo forgets, stops reading or stops using what it already noted about a topic", () => {
    for (const each of sentences) {
      expect(each, each).not.toMatch(/stops? (?:reading|using|knowing)|no longer (?:reads?|uses?|knows?|has|keeps?)|won’t (?:read|use|know|see)/i);
      expect(each, each).not.toMatch(
        /(?:will|has|have|is|are|gets?) (?:forg(?:et|ot|otten)|removed|deleted|erased|cleared)|forgets? (?:what|everything|anything|all)/i,
      );
    }
  });

  it("never says your Sylo understands or avoids a subject: it matches written words", () => {
    for (const each of sentences) {
      expect(each, each).not.toMatch(
        /understand|avoid|steer|subjects?\b|anything about|about (?:a|the|that|this|your|any) topic|related|meaning of|never (?:keep|learn|know|note)/i,
      );
    }
    expect(sentences.some((each) => each.includes("Matches words, not meaning"))).toBe(true);
  });

  it("never says the setting can't revert, or that it holds for good", () => {
    for (const each of sentences) {
      expect(each, each).not.toMatch(
        /\balways\b|for good|forever|permanent|guarantee|never (?:change|revert|reset|come)|can(?:’|')?t (?:revert|be undone|change back)|once and for all/i,
      );
    }
  });

  it("never says nothing is sent anywhere, and says who is sent the topics", () => {
    for (const each of sentences) {
      expect(each, each).not.toMatch(
        /stays? on (?:this|your) device|never leaves?|not sent|never sent|nothing is sent|only you|private|no one else|nobody else/i,
      );
    }
    expect(sentences.some((each) => /topics are sent to the model/.test(each))).toBe(true);
  });

  it("never gives the number of topics the list has room for: it fills by its length too", () => {
    for (const each of sentences) {
      expect(each, each).not.toMatch(
        new RegExp(`\\b(?:${MAX_LEFT_OUT}|eight) (?:topics|at most)|at most (?:${MAX_LEFT_OUT}|eight)\\b|\\b${MAX_LEFT_OUT_BYTES}\\b|\\bbytes?\\b`, "i"),
      );
    }
    expect(sentences.some((each) => each === "The list is full. Remove a topic to add another.")).toBe(true);
  });

  it("never says remembering off changes nothing, or that saying so is your Sylo's to enforce", () => {
    for (const each of sentences) {
      expect(each, each).not.toMatch(/changes nothing|nothing changes|touches nothing|leaves your notes (?:alone|as they are)/i);
      expect(each, each).not.toMatch(/Sylo (?:hides|won’t show|stops showing)/i);
    }
    expect(sentences.some((each) => each === "Memory is off.")).toBe(true);
  });

  it("writes every sentence whole: none ends without a stop, and none holds a word of the wire", () => {
    for (const each of sentences) {
      expect(each, each).not.toMatch(/undefined|null|NaN|\[object|keeping_set|topic_|too_many|too_long|no_keys|_/);
    }
    for (const state of everyState()) {
      const view = keepingView(state, { name: NAME, draft: "money" });
      for (const line of [view.notice?.line, view.switchesSaid?.words, view.leaveOut?.said?.words, view.leaveOut?.add.problem, ...view.print]) {
        if (line !== undefined) expect(line, line).toMatch(/[.…]$/);
      }
    }
  });
});
