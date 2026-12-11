// The move back to the cloud as one set of steps: the computer's from its own status, then the cloud's from its steps, read alike by the window that
// leaves and by any other device, and "in the cloud now" only once the cloud's word is whole for this move's own package.
import { describe, expect, it } from "vitest";
import type { HomeLeave } from "../../../core/desktop/home-commands.ts";
import { BACK_WORDS, movingElsewhereLine } from "../../../core/home/copy.ts";
import type { HomeBackSteps } from "../../../core/home/transport.ts";
import {
  BACK_STEPS,
  type CloudSync,
  cloudSaysNothing,
  type MoveBack,
  type MoveBackInput,
  moveBack,
  moveBackLine,
  nextCloudSync,
  pastHead,
} from "./move-back.ts";
import { SAMPLE_MOVES, sampleMoveBack } from "./move-back-sample.ts";

const SINCE = 1_800_000_000_000;
const OWN = "BQUFBQUFBQUFBQUFBQUFBQ";
const OLDER = "BgYGBgYGBgYGBgYGBgYGBg";
const CLOUD = { where: "cloud", state: "online" } as const;
const LEFT: HomeLeave = { step: "left", back: false, since: SINCE, package: OWN };
const COMPUTER = "this Mac";

function steps(stage: HomeBackSteps["stage"], rest: Partial<HomeBackSteps> = {}): HomeBackSteps {
  return { stage, at: SINCE + 60_000, ...(stage === "importing" ? {} : { taken: "move", left: 0, aside: 0 }), ...rest };
}

/** The move as the leaving window reads it past its head, with the cloud's `steps`. */
function window(cloud: HomeBackSteps | undefined, rest: Partial<MoveBackInput> = {}): MoveBack | undefined {
  return moveBack({ leave: LEFT, view: CLOUD, ...(cloud === undefined ? {} : { steps: cloud }), ...rest });
}

describe("the computer's part of a move back, in its own window", () => {
  it("goes keys, pause, upload with what its package sent, then the hand-over", () => {
    expect(moveBack({ asking: true })).toEqual({ now: "keys", done: [], whole: false });
    expect(moveBack({ asking: true, leave: { step: "hold", back: false, since: SINCE } })).toEqual({ now: "pause", done: ["keys"], whole: false });
    const upload = { parts: 3, files: 12, sent: 9_000_000, of: 40, size: 90_000_000 };
    expect(moveBack({ asking: true, leave: { step: "package", back: false, since: SINCE, upload } })).toEqual({
      now: "upload",
      done: ["keys", "pause"],
      upload,
      whole: false,
    });
    expect(moveBack({ asking: true, leave: { step: "commit", back: false, since: SINCE, package: OWN } })).toEqual({
      now: "handover",
      done: ["keys", "pause", "upload"],
      whole: false,
    });
  });

  it("says why a move stopped short before its head, and a press again starts afresh", () => {
    const stopped: HomeLeave = { step: "keys", back: false, since: SINCE, code: "too_big" };
    expect(moveBack({ leave: stopped })).toEqual({ now: "keys", done: [], whole: false, failed: "too_big" });
    expect(moveBack({ leave: stopped, asking: true })).toEqual({ now: "keys", done: [], whole: false });
    expect(moveBack({ refused: "offline" })).toEqual({ now: "keys", done: [], whole: false, failed: "offline" });
    // Nothing pressed, nothing under way: no move.
    expect(moveBack({})).toBeUndefined();
    expect(moveBack({ leave: { step: "keys", back: false } })).toBeUndefined();
  });
});

describe("the cloud's part of a move back", () => {
  it("is importing once the head is past, before the cloud says anything, and while it tries again", () => {
    expect(window(undefined)).toEqual({ now: "importing", done: ["keys", "pause", "upload", "handover"], whole: false });
    expect(window(steps("importing", { retrying: true }))).toMatchObject({ now: "importing", retrying: true, whole: false });
  });

  it("puts things back with what is left, set aside and asked for, and is done only once the move's own package is back whole", () => {
    expect(window(steps("putting_back", { left: 312 }))).toEqual({
      now: "putting_back",
      done: ["keys", "pause", "upload", "handover", "importing"],
      left: 312,
      aside: 0,
      whole: false,
    });
    expect(window(steps("putting_back", { left: 18, asked: ["files"] }))).toMatchObject({ now: "putting_back", asked: ["files"] });
    // Done with the hold but still bringing things over: still putting back.
    expect(window(steps("done", { left: 4 }))).toMatchObject({ now: "putting_back", left: 4, whole: false });
    expect(window(steps("done"))).toEqual({ now: "done", done: [...BACK_STEPS], left: 0, aside: 0, whole: true });
  });

  it("says where it can't go on by itself and that nothing is lost: set aside, an earlier copy, none", () => {
    expect(window(steps("done", { aside: 3 }))).toMatchObject({ now: "putting_back", stuck: "aside", whole: false });
    expect(window(steps("done", { taken: "other" }))).toMatchObject({ now: "done", stuck: "other", whole: false });
    expect(window(steps("done", { taken: "none" }))).toMatchObject({ now: "done", stuck: "none", whole: false });
    for (const stuck of ["aside", "other", "none"] as const) {
      const line = moveBackLine(window(steps("done", stuck === "aside" ? { aside: 3 } : { taken: stuck })) as MoveBack, COMPUTER);
      expect(line, stuck).toMatch(/nothing is lost/i);
      expect(line, stuck).not.toBe(BACK_WORDS.left);
    }
  });

  it("is in the cloud once a cloud whose copy stayed whole, which tells neither steps nor a word, has synced with nothing to bring back", () => {
    // Before the quiet: unpacking, as for any cloud that has said nothing yet (a held one sends no sync).
    expect(window(undefined)).toMatchObject({ now: "importing", whole: false });
    expect(window(undefined, { quiet: true })).toEqual({ now: "done", done: [...BACK_STEPS], whole: true });
    expect(moveBackLine(window(undefined, { quiet: true }) as MoveBack, COMPUTER)).toBe(BACK_WORDS.left);
    // Quiet says nothing over what the cloud does tell: its steps or its word stand.
    expect(window(steps("putting_back", { left: 4 }), { quiet: true })).toMatchObject({ now: "putting_back", left: 4, whole: false });
    expect(window(undefined, { quiet: true, back: { from: 1, at: SINCE + 1, package: OLDER, left: 0, aside: 0 } })).toMatchObject({ stuck: "other" });
    // A record this computer can't read keeps its copy, quiet or not; and another device with nothing told sees no move.
    expect(moveBack({ leaveUnreadable: true, view: CLOUD, quiet: true })).toMatchObject({ now: "done", stuck: "unreadable", whole: false });
    expect(moveBack({ view: CLOUD, quiet: true })).toBeUndefined();
    // Before the head, quiet is nothing: the computer's own steps stand.
    expect(moveBack({ asking: true, quiet: true, leave: { step: "hold", back: false, since: SINCE } })).toMatchObject({ now: "pause", whole: false });
  });

  it("hears the cloud quiet only on a full sync begun after the chain named it, told neither steps nor a word", () => {
    const looks = (heard: readonly { synced: boolean; held: boolean; where: "cloud" | "home" | undefined }[]): CloudSync | undefined =>
      heard.reduce<CloudSync | undefined>((before, look) => nextCloudSync(before, look), undefined);
    const full = { synced: true, held: false } as const;
    const fresh = looks([
      { ...full, where: "home" },
      { ...full, where: "cloud" },
      { synced: false, held: true, where: "cloud" },
      { ...full, where: "cloud" },
    ]);
    expect(fresh?.fresh).toBe(true);
    expect(cloudSaysNothing({ sync: fresh, steps: undefined, back: undefined })).toBe(true);
    // the computer's own connection, synced before the chain turned and never reconnected: not the cloud's sync, however long it stays
    const stale = looks([
      { ...full, where: "home" },
      { ...full, where: "cloud" },
      { ...full, where: "cloud" },
    ]);
    expect(stale?.fresh).toBe(false);
    expect(cloudSaysNothing({ sync: stale, steps: undefined, back: undefined })).toBe(false);
    // a held cloud answers the sync's barrier but sends only its presence: not a full sync
    expect(
      looks([
        { ...full, where: "home" },
        { synced: false, held: true, where: "cloud" },
        { synced: true, held: true, where: "cloud" },
      ])?.fresh,
    ).toBe(false);
    // a turn again starts over: the sync must come after it
    expect(
      looks([
        { synced: false, held: true, where: "cloud" },
        { ...full, where: "cloud" },
        { ...full, where: "home" },
        { ...full, where: "cloud" },
      ])?.fresh,
    ).toBe(false);
    // seen first already synced in the cloud (the app opened after the turn): its sync is the cloud's
    expect(looks([{ ...full, where: "cloud" }])?.fresh).toBe(true);
    expect(looks([{ ...full, where: undefined }])?.fresh).toBe(false);
    // steps or a word from the cloud are never quiet
    expect(cloudSaysNothing({ sync: fresh, steps: steps("importing"), back: undefined })).toBe(false);
    expect(cloudSaysNothing({ sync: fresh, steps: undefined, back: { at: SINCE + 1, left: 0, aside: 0 } })).toBe(false);
    expect(cloudSaysNothing({ sync: undefined, steps: undefined, back: undefined })).toBe(false);
  });

  it("takes no step told before this leave began: an earlier move's, still in the cloud's sync", () => {
    expect(window(steps("done", { at: SINCE - 1 }))).toMatchObject({ now: "importing", whole: false });
  });

  it("keeps saying the computer keeps its copy where it can't read its own leave record, whatever the cloud says", () => {
    const unreadable = moveBack({ leaveUnreadable: true, view: CLOUD, steps: steps("done") });
    expect(unreadable).toMatchObject({ now: "done", stuck: "unreadable", whole: false });
    expect(moveBackLine(unreadable as MoveBack, COMPUTER)).toBe("This Mac couldn't read where this move stood, so it keeps your Sylo's copy. Nothing is lost.");
    expect(moveBack({ leaveUnreadable: true, view: CLOUD })).toMatchObject({ now: "importing", stuck: "unreadable" });
    // While the chain still names this computer, a record it can't read is no move: the next press starts one afresh.
    expect(moveBack({ leaveUnreadable: true, view: { where: "home", state: "online" } })).toBeUndefined();
  });

  it("from a cloud that tells no steps, is whole in the leaving window only on its own package's word, and elsewhere on any word with nothing left", () => {
    expect(window(undefined, { back: { from: 1, at: SINCE + 1, package: OWN, left: 0, aside: 0 } })).toMatchObject({ now: "done", whole: true });
    expect(window(undefined, { back: { from: 1, at: SINCE + 1, package: OLDER, left: 0, aside: 0 } })).toMatchObject({ stuck: "other", whole: false });
    // Its own package's records alone, beside a Sylo that ran meanwhile: not whole, and the computer keeps its copy.
    expect(window(undefined, { back: { from: 1, at: SINCE + 1, package: OWN, left: 0, aside: 0, partial: true } })).toMatchObject({ whole: false });
    expect(window(undefined, { back: { at: SINCE + 1, left: 0, aside: 0 } })).toMatchObject({ stuck: "none", whole: false });
    // The copy the cloud kept from a move in that made no tail: a time and no package.
    expect(window(undefined, { back: { from: 1, at: SINCE + 1, left: 0, aside: 0 } })).toMatchObject({ stuck: "other", whole: false });
    expect(window(undefined, { back: { from: 1, at: SINCE + 1, package: OWN, left: 2, aside: 1 } })).toMatchObject({ stuck: "aside", whole: false });
    expect(moveBack({ view: CLOUD, back: { from: 1, at: SINCE + 1 } })).toMatchObject({ now: "done", whole: true });
    expect(moveBack({ view: CLOUD, back: { from: 1, at: SINCE + 1, left: 3, aside: 0 } })).toMatchObject({ now: "putting_back", whole: false });
  });
});

describe("a move back on another of the person's devices", () => {
  it("sees the computer packing while the relay says it leaves, then the cloud's steps", () => {
    expect(moveBack({ view: { where: "home", state: "leaving" } })).toEqual({ now: "upload", done: ["keys", "pause"], whole: false });
    expect(moveBack({ view: { where: "home", state: "online" } })).toBeUndefined();
    expect(moveBack({ view: CLOUD })).toBeUndefined();
    expect(moveBack({ view: CLOUD, steps: steps("putting_back", { left: 9 }) })).toMatchObject({ now: "putting_back", left: 9 });
    expect(moveBack({ view: CLOUD, steps: steps("done") })).toMatchObject({ now: "done", whole: true });
  });
});

describe("the move back's line", () => {
  it("says the step under way with what it sent or has left, and that your Sylo is in the cloud only once it has it all", () => {
    expect(moveBackLine(moveBack({ asking: true }) as MoveBack, COMPUTER)).toBe("Checking it's you");
    const upload = { parts: 3, files: 12, sent: 120 * 1024 * 1024, of: 40, size: 310 * 1024 * 1024 };
    expect(moveBackLine(moveBack({ asking: true, leave: { step: "package", back: false, upload } }) as MoveBack, COMPUTER)).toBe(
      "Packing and uploading your Sylo · 12 of 40 files · 120 MB of 310 MB",
    );
    expect(
      moveBackLine(
        moveBack({ asking: true, leave: { step: "package", back: false, upload: { parts: 2, files: 0, sent: 64 * 1024 * 1024 } } }) as MoveBack,
        COMPUTER,
      ),
    ).toBe("Packing and uploading your Sylo · 64 MB sent");
    expect(moveBackLine(window(steps("putting_back", { left: 312 })) as MoveBack, COMPUTER)).toBe("Putting your things back · 312 left");
    expect(moveBackLine(window(steps("putting_back", { left: 18, asked: ["files", "connectors"] })) as MoveBack, COMPUTER)).toBe(
      "Putting your things back · Waiting for one of your devices to open your files and connected accounts",
    );
    expect(moveBackLine(window(steps("importing", { retrying: true })) as MoveBack, COMPUTER)).toBe(
      "Unpacking your Sylo in the cloud · Sylo's servers didn't answer. It keeps trying.",
    );
    expect(moveBackLine(window(steps("done")) as MoveBack, COMPUTER)).toBe(BACK_WORDS.left);
  });

  it("says on another device that a move is under way, beside the step", () => {
    const line = moveBackLine(moveBack({ view: CLOUD, steps: steps("putting_back", { left: 9 }) }) as MoveBack, "your computer");
    expect(movingElsewhereLine(line)).toBe("Moving to the cloud · Putting your things back · 9 left");
  });

  it("says in the cloud now in no sample but the whole ones", () => {
    for (const name of SAMPLE_MOVES) {
      const move = sampleMoveBack({ leaving: name }) as MoveBack;
      expect(move, name).toBeDefined();
      expect(moveBackLine(move, COMPUTER) === BACK_WORDS.left, name).toBe(name === "done" || name === "quiet");
      expect(move.whole, name).toBe(name === "done" || name === "quiet");
    }
    expect(sampleMoveBack({ leaving: "elsewhere" })).toBeUndefined();
  });

  it("is past the head from the cloud's first step on", () => {
    expect(BACK_STEPS.map((now) => pastHead({ now, done: [], whole: false }))).toEqual([false, false, false, false, true, true, true]);
  });
});
