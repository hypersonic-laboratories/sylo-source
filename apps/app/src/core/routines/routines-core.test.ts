import type { ListedRoutine, RoutineCardFrame, RoutinesFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { RoutineCardView, RoutineEvent } from "../chat/store.ts";
import { asOnPhone } from "../platform/test-hermes.ts";
import type { CancelSent, Prepared, RoutineDevice } from "./routine-device.ts";
import { EDIT_ANSWER_MS, type RoutinesChat, RoutinesCore, RUN_LINE_MS, RUN_NOW_ANSWER_MS } from "./routines-core.ts";

const ROUTINE = "morningBriefOnWeekdays";
const ROOT = "r".repeat(43);

function card(cardId: string, routine?: string): RoutineCardFrame {
  return {
    type: "card",
    cardId,
    kind: "routine",
    state: "open",
    ...(routine === undefined ? {} : { routine }),
    schedule: { tz: "Europe/Lisbon", at: [420] },
    scopes: ["core"],
    expires: 1,
  };
}

function listed(state: ListedRoutine["state"], change: Partial<ListedRoutine> = {}): ListedRoutine {
  return {
    routine: ROUTINE,
    schedule: { tz: "Europe/Lisbon", at: [420] },
    scopes: [{ scope: "core", epoch: 1 }],
    root: ROOT,
    intent: ROOT,
    exp: 10,
    state,
    ...change,
  };
}

/** The reading a fake chat's view of `frame` carries: one for each frame, as the real chat names the frame it holds. */
const readings = new WeakMap<RoutineCardFrame, string>();
let readingCount = 0;
function readingOf(frame: RoutineCardFrame): string {
  let known = readings.get(frame);
  if (known === undefined) {
    readingCount += 1;
    known = `reading-${readingCount}`;
    readings.set(frame, known);
  }
  return known;
}

/**
 * A chat whose routine cards and list the test sets, which records what it was asked to send. Like the real one, it sends an intent only
 * for the reading of the card it holds.
 */
function fakeChat(
  options: { readonly takesRoutineRunEnd?: boolean; readonly takesVaultPod?: boolean; readonly podLoginsOn?: boolean; readonly podLoginsMakes?: boolean } = {},
) {
  const sent: string[] = [];
  const asked: string[] = [];
  const changes: string[] = [];
  const listeners = new Set<(event: RoutineEvent) => void>();
  let cards: RoutineCardView[] = [];
  let routines: RoutinesFrame | undefined;
  const chat: RoutinesChat = {
    ...(options.takesRoutineRunEnd === undefined ? {} : { takesRoutineRunEnd: options.takesRoutineRunEnd }),
    ...(options.takesVaultPod === undefined
      ? {}
      : {
          takesVaultPod: options.takesVaultPod,
          podLoginsHeard: { on: options.podLoginsOn ?? options.takesVaultPod, ...(options.podLoginsMakes === true ? { makes: true as const } : {}) },
        }),
    getSnapshot: () => ({ routineCards: cards, routines }),
    signRoutine: (cardId, intent, reading) => {
      const held = cards.find((view) => view.card.cardId === cardId);
      if (held === undefined || held.reading === undefined || held.reading !== reading) {
        return false;
      }
      sent.push(`sign ${cardId} ${intent}`);
      return true;
    },
    declineRoutine: (cardId) => sent.push(`decline ${cardId}`),
    renewRoutine: (routine, intent, id) => sent.push(`renew ${routine} ${intent} ${id}`),
    pauseRoutine: (routine, paused) => sent.push(`pause ${routine} ${paused}`),
    runRoutine: (routine, requestId) => {
      sent.push(`run ${routine}`);
      asked.push(requestId);
    },
    setRoutine: (opId, routine, change) => {
      sent.push(`set ${routine} ${change.replaces} ${change.title ?? "-"} ${change.instructions ?? "-"} ${change.intent ?? "-"}`);
      changes.push(opId);
    },
    onRoutines: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    chat,
    sent,
    /** Your Sylo's answer to the latest change now asked. */
    changed: (answer: { readonly outcome: "done" | "refused" | "offline"; readonly code?: string }) => {
      for (const listener of listeners) {
        listener({ kind: "routine_set", opId: changes.at(-1) ?? "", ...answer });
      }
    },
    /** Your Sylo sends a card to this device and it opens. */
    opened: (frame: RoutineCardFrame) => {
      cards = [...cards, { card: frame, reading: readingOf(frame), answer: { kind: "none" } }];
      for (const listener of listeners) {
        listener({ kind: "routine_card", card: frame });
      }
    },
    show: (...shown: RoutineCardFrame[]) => {
      cards = shown.map((frame) => ({ card: frame, reading: readingOf(frame), answer: { kind: "none" } }));
    },
    /** Your Sylo sent the card again changed while it was open: the chat keeps the first frame, and marks it. */
    change: (cardId: string) => {
      cards = cards.map((view) => (view.card.cardId === cardId ? { card: view.card, isChanged: true, answer: view.answer } : view));
    },
    list: (...list: ListedRoutine[]) => {
      routines = { type: "routines", routines: list };
      for (const listener of listeners) {
        listener({ kind: "routines", routines });
      }
    },
    /** The list again, naming when the key-release Worker's storage began and where its receipts stand, and when your Sylo's own began. */
    listSince: (since: number, seq: number, began?: number) => {
      routines = { type: "routines", routines: [], releases: { since, seq, id: "r".repeat(43) }, ...(began === undefined ? {} : { began }) };
      for (const listener of listeners) {
        listener({ kind: "routines", routines });
      }
    },
    settle: (frame: RoutineCardFrame) => {
      for (const listener of listeners) {
        listener({ kind: "routine_card", card: frame });
      }
    },
    /** Your Sylo's answer to the latest run now asked. */
    ran: (answer: { readonly outcome: "started" | "refused" | "offline"; readonly code?: string }) => {
      for (const listener of listeners) {
        listener({ kind: "routine_run", requestId: asked.at(-1) ?? "", ...answer });
      }
    },
    /** Your Sylo says a run now of `routine` is over (capability `routine_run_end`), whoever asked for it. */
    ended: (routine: string, ended: "done" | "failed" | "stopped" | "too_late", said: boolean) => {
      for (const listener of listeners) {
        listener({ kind: "routine_run_end", routine, ended, said });
      }
    },
  };
}

/** A device that prepares what it's asked, records it, and answers as the test says; `whileSigning` runs while its deposit is being put. */
function fakeDevice(
  options: {
    readonly sign?: Prepared;
    readonly edit?: Prepared;
    readonly renewal?: boolean;
    readonly whileSigning?: () => void;
    readonly loginsEpoch?: boolean;
  } = {},
) {
  const asked: string[] = [];
  /** The `lease` each signing was asked with: whether its intent was to name `logins`. */
  const leases: (boolean | undefined)[] = [];
  const signedFrames: RoutineCardFrame[] = [];
  const device: RoutineDevice = {
    sign: async (frame, lease) => {
      leases.push(lease);
      asked.push(`sign ${frame.cardId}`);
      signedFrames.push(frame);
      options.whileSigning?.();
      return options.sign ?? { ok: true, intent: "aW50ZW50", id: "n".repeat(43), routine: ROUTINE, deposited: true };
    },
    renew: async (shown) => {
      asked.push(`renew ${shown.routine}`);
      return { ok: true, intent: "cmVuZXdhbA", id: "w".repeat(43), routine: shown.routine, deposited: true };
    },
    signApp: async () => ({ ok: false, code: "no_device" }),
    signEdit: async (shown, schedule, lease) => {
      leases.push(lease);
      asked.push(`edit ${shown.routine} ${schedule.at.join(",")}`);
      return options.edit ?? { ok: true, intent: "ZWRpdA", id: "e".repeat(43), routine: shown.routine, deposited: true };
    },
    signTask: async () => ({ ok: false, code: "unused" }),
    needsRenewal: () => options.renewal === true,
    readAllowances: async () => undefined,
    redeposit: async (shown) => {
      asked.push(`redeposit ${shown.intent}`);
      return true;
    },
    cancel: async (target): Promise<CancelSent> => {
      asked.push("routine" in target ? `cancel routine ${target.routine}` : `cancel intent ${target.intent}`);
      return "recorded";
    },
    resendCancels: async (starts) => {
      asked.push(["resend", starts?.releases, starts?.sylo].filter((each) => each !== undefined).join(" "));
    },
    hasSigned: async () => false,
    hasLoginsEpoch: async () => options.loginsEpoch !== false,
  };
  return { device, asked, signedFrames, leases };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the routines core", () => {
  it("has the cancels sent again when the list names another storage start of the key-release Worker's, and not for a newer receipt", async () => {
    const { chat, listSince } = fakeChat();
    const { device, asked } = fakeDevice();
    listSince(1_000, 3);
    const core = new RoutinesCore(chat, device);
    await core.start();
    expect(asked).toEqual(["resend 1000", "resend"]);
    listSince(1_000, 4);
    expect(asked).toHaveLength(2);
    listSince(2_000, 1);
    expect(asked).toEqual(["resend 1000", "resend", "resend 2000"]);
    core.dispose();
  });

  it("has them sent again when the list names another storage start of your Sylo's own", async () => {
    const { chat, listSince } = fakeChat();
    const { device, asked } = fakeDevice();
    listSince(1_000, 3, 0);
    const core = new RoutinesCore(chat, device);
    await core.start();
    expect(asked).toEqual(["resend 1000 0", "resend"]);
    listSince(1_000, 4, 0);
    // A list from a connection that isn't told of it.
    listSince(1_000, 5);
    expect(asked).toHaveLength(2);
    listSince(1_000, 5, 500);
    expect(asked.slice(2)).toEqual(["resend 1000 500"]);
    core.dispose();
  });

  it("signs a card on the person's yes, the deposit made before the intent is sent, and says when this device never signed one", async () => {
    const { chat, sent, show } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    await core.start();
    expect(core.getSnapshot().hasSigned).toBe(false);
    expect(asked).toEqual(["resend"]);
    const shown = card("card-1");
    show(shown);
    await core.sign("card-1", readingOf(shown));
    expect(asked).toEqual(["resend", "sign card-1"]);
    expect(sent).toEqual(["sign card-1 aW50ZW50"]);
    expect(core.getSnapshot()).toMatchObject({ hasSigned: true, signing: new Set() });
    // What it signed, by card: the routine the intent named and the schedule the card showed.
    expect(core.getSnapshot().signed).toEqual(new Map([["card-1", { routine: ROUTINE, schedule: { tz: "Europe/Lisbon", at: [420] } }]]));
    core.decline("card-1");
    expect(sent.at(-1)).toBe("decline card-1");
  });

  it("sends nothing when the device can't sign, and says why for that card", async () => {
    const { chat, sent, show } = fakeChat();
    const core = new RoutinesCore(chat, fakeDevice({ sign: { ok: false, code: "no_current_epoch" } }).device);
    const shown = card("card-1");
    show(shown);
    await core.sign("card-1", readingOf(shown));
    expect(sent).toEqual([]);
    expect(core.getSnapshot().failed.get("card-1")).toBe("no_current_epoch");
    expect(core.getSnapshot().signed.size).toBe(0);
  });

  it("signs only the card the yes was given to: nothing for one that reads otherwise by the press, or that changed while it was open", async () => {
    const { chat, sent, show, change } = fakeChat();
    const { device, asked, signedFrames } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    const shown = card("card-1");
    show(shown);
    // Another card took the id between the last paint and the press: the yes was to the first, so nothing is signed for the second.
    const wider: RoutineCardFrame = { ...card("card-1"), scopes: ["connectors", "core"] };
    show(wider);
    await core.sign("card-1", readingOf(shown));
    await core.sign("card-1", undefined);
    expect(asked).toEqual([]);
    expect(sent).toEqual([]);
    expect(core.getSnapshot().failed.get("card-1")).toBe("card_changed");
    // A yes to the card as it reads now signs that card's own schedule and scopes, and the failure goes.
    await core.sign("card-1", readingOf(wider));
    expect(signedFrames).toEqual([wider]);
    expect(sent).toEqual(["sign card-1 aW50ZW50"]);
    expect(core.getSnapshot().failed.has("card-1")).toBe(false);

    show(card("card-3"));
    change("card-3");
    await core.sign("card-3", undefined);
    expect(asked).toEqual(["sign card-1"]);
    expect(core.getSnapshot().failed.get("card-3")).toBe("card_changed");
  });

  it("doesn't send an intent whose card changed while its deposit was being put, and cancels no root for it", async () => {
    const { chat, sent, show, list, settle, change } = fakeChat();
    const { device, asked, signedFrames } = fakeDevice({ whileSigning: () => change("card-2") });
    const core = new RoutinesCore(chat, device);
    list(listed("active"));
    const shown = card("card-2", ROUTINE);
    show(shown);
    await core.sign("card-2", readingOf(shown));
    // What was signed is the card the person read; it stays on the device.
    expect(signedFrames).toEqual([shown]);
    expect(sent).toEqual([]);
    expect(core.getSnapshot().signing.size).toBe(0);
    expect(core.getSnapshot().failed.get("card-2")).toBe("card_changed");
    settle({ ...shown, state: "signed" });
    await settled();
    expect(asked).toEqual(["sign card-2"]);
  });

  it("cancels the root a change replaces, silently, once the change's card shows it signed", async () => {
    const { chat, show, list, settle } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    list(listed("active"));
    const shown = card("card-2", ROUTINE);
    show(shown);
    await core.sign("card-2", readingOf(shown));
    settle({ ...shown, state: "signed" });
    await settled();
    expect(asked).toEqual(["sign card-2", `cancel intent ${ROOT}`]);
  });

  it("sends the cancel a routine your Sylo lists as stopping asks for, once", async () => {
    const { chat, list } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    list(listed("stopping"));
    list(listed("stopping"));
    await settled();
    expect(asked).toEqual([`cancel routine ${ROUTINE}`]);
    expect(core.getSnapshot().removing.size).toBe(0);
  });

  it("renews a routine whose epochs turned, and makes a missing deposit again, once for each intent", async () => {
    const { chat, sent, list } = fakeChat();
    const { device, asked } = fakeDevice({ renewal: true });
    new RoutinesCore(chat, device);
    list(listed("active", { needs: "deposit" }));
    list(listed("active", { needs: "deposit" }));
    await settled();
    expect(asked).toEqual([`redeposit ${ROOT}`, `renew ${ROUTINE}`]);
    expect(sent).toEqual([`renew ${ROUTINE} cmVuZXdhbA ${"w".repeat(43)}`]);
  });

  it("renews and deposits again the routine of an app's schedule, which is listed flagged and never shown among the person's own", async () => {
    const { chat, sent, list } = fakeChat();
    const { device, asked } = fakeDevice({ renewal: true });
    new RoutinesCore(chat, device);
    list({ ...listed("active", { needs: "deposit" }), app: true });
    await settled();
    expect(asked).toEqual([`redeposit ${ROOT}`, `renew ${ROUTINE}`]);
    expect(sent).toHaveLength(1);
  });

  it("pauses, resumes and stops a routine for good from the device", async () => {
    const { chat, sent } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    core.pause(ROUTINE, true);
    core.pause(ROUTINE, false);
    const removing = core.remove(ROUTINE);
    expect(core.getSnapshot().removing.has(ROUTINE)).toBe(true);
    await removing;
    expect(sent).toEqual([`pause ${ROUTINE} true`, `pause ${ROUTINE} false`]);
    expect(asked).toEqual([`cancel routine ${ROUTINE}`]);
    expect(core.getSnapshot().removing.size).toBe(0);
  });
});

describe("a run now from this device", () => {
  it("asks your Sylo once, and says what came of it: started, or refused with its code", async () => {
    const { chat, sent, ran } = fakeChat();
    const core = new RoutinesCore(chat, fakeDevice().device);
    const started = core.runNow(ROUTINE);
    expect(core.getSnapshot().starting).toEqual(new Set([ROUTINE]));
    // A second press while the first waits sends nothing more.
    expect(await core.runNow(ROUTINE)).toEqual({ outcome: "refused", code: "running" });
    expect(sent).toEqual([`run ${ROUTINE}`]);
    ran({ outcome: "started" });
    expect(await started).toEqual({ outcome: "started" });
    expect(core.getSnapshot().starting.size).toBe(0);
    expect(core.getSnapshot().ranNow).toEqual(new Map([[ROUTINE, { outcome: "started" }]]));
    const refused = core.runNow(ROUTINE);
    ran({ outcome: "refused", code: "locked" });
    expect(await refused).toEqual({ outcome: "refused", code: "locked" });
  });

  // A run that finds nothing writes nothing to Chat, so the end notice is the only place the page can learn how it came out.
  it("waits for the end of a run it started on a connection that says it, keys the end by routine, and takes the line away after ten minutes", async () => {
    vi.useFakeTimers();
    try {
      const Other = "AAECAwQFBgcICQoLDA0ODx";
      const { chat, ran, ended } = fakeChat({ takesRoutineRunEnd: true });
      const core = new RoutinesCore(chat, fakeDevice().device);
      const started = core.runNow(ROUTINE);
      ran({ outcome: "started" });
      await started;
      expect(core.getSnapshot().waitingForEnd).toEqual(new Set([ROUTINE]));
      // another routine's end is another routine's: this one is still running
      ended(Other, "done", true);
      expect(core.getSnapshot().waitingForEnd).toEqual(new Set([ROUTINE]));
      expect(core.getSnapshot().ended).toEqual(new Map([[Other, { ended: "done", said: true }]]));
      ended(ROUTINE, "done", false);
      expect(core.getSnapshot().waitingForEnd.size).toBe(0);
      expect(core.getSnapshot().ended.get(ROUTINE)).toEqual({ ended: "done", said: false });
      // what the run came to is forgotten after RUN_LINE_MS, for each routine from its own last word
      vi.advanceTimersByTime(RUN_LINE_MS - 1);
      expect(core.getSnapshot().ended.has(ROUTINE)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(core.getSnapshot().ended.has(ROUTINE)).toBe(false);
      expect(core.getSnapshot().ranNow.has(ROUTINE)).toBe(false);
      // a new run starts a new line: the last end is not this one's
      ended(ROUTINE, "failed", false);
      const again = core.runNow(ROUTINE);
      expect(core.getSnapshot().ended.has(ROUTINE)).toBe(false);
      ran({ outcome: "started" });
      await again;
      expect(core.getSnapshot().waitingForEnd).toEqual(new Set([ROUTINE]));
      // a lost end notice cannot keep the button busy for good
      vi.advanceTimersByTime(RUN_LINE_MS);
      expect(core.getSnapshot().waitingForEnd.size).toBe(0);
      core.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for an end on a connection that will not say one: the run stays started", async () => {
    for (const takesRoutineRunEnd of [false, undefined]) {
      const { chat, ran } = fakeChat(takesRoutineRunEnd === undefined ? {} : { takesRoutineRunEnd });
      const core = new RoutinesCore(chat, fakeDevice().device);
      const started = core.runNow(ROUTINE);
      ran({ outcome: "started" });
      await started;
      expect(core.getSnapshot().waitingForEnd.size).toBe(0);
      core.dispose();
    }
  });

  it("asks your Sylo on a phone, whose engine has no Web Crypto", async () => {
    asOnPhone();
    try {
      const { chat, sent, ran } = fakeChat();
      const started = new RoutinesCore(chat, fakeDevice().device).runNow(ROUTINE);
      expect(sent).toEqual([`run ${ROUTINE}`]);
      ran({ outcome: "started" });
      expect(await started).toEqual({ outcome: "started" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is offline when your Sylo can't be asked or doesn't answer in time", async () => {
    vi.useFakeTimers();
    try {
      const { chat, ran } = fakeChat();
      const core = new RoutinesCore(chat, fakeDevice().device);
      const lost = core.runNow(ROUTINE);
      ran({ outcome: "offline" });
      expect(await lost).toEqual({ outcome: "offline" });
      const unanswered = core.runNow(ROUTINE);
      vi.advanceTimersByTime(RUN_NOW_ANSWER_MS);
      expect(await unanswered).toEqual({ outcome: "offline" });
      const { runRoutine: _sends, ...silent } = chat;
      expect(await new RoutinesCore(silent, fakeDevice().device).runNow(ROUTINE)).toEqual({ outcome: "offline" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a card that only looks", () => {
  /** A card for a routine that can only look: the four scopes, no allowances or skills, and `look` as your Sylo marks it. */
  const lookCard = (cardId: string, change: Partial<RoutineCardFrame> = {}): RoutineCardFrame => ({
    ...card(cardId),
    schedule: { tz: "Europe/Lisbon", at: [450] },
    scopes: ["connectors", "conversation", "core", "profile"],
    title: "Morning plan",
    look: true,
    ...change,
  });

  it("is signed at once when your Sylo opens it, with no yes from the person, and the intent is sent", async () => {
    const { chat, sent, opened } = fakeChat();
    const { device, asked, signedFrames } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    await core.start();
    opened(lookCard("card-l"));
    await settled();
    await settled();
    expect(asked).toEqual(["resend", "sign card-l"]);
    expect(sent).toEqual(["sign card-l aW50ZW50"]);
    expect(signedFrames[0]?.look).toBe(true);
    // marked as signed by this device alone, so nothing asks the person for anything because of it
    expect(core.getSnapshot().signed.get("card-l")).toMatchObject({ routine: ROUTINE, silent: true });
  });

  it("is signed when it was already waiting as the core starts", async () => {
    const { chat, sent, show } = fakeChat();
    const core = new RoutinesCore(chat, fakeDevice().device);
    show(lookCard("card-l"));
    await core.start();
    await settled();
    expect(sent).toEqual(["sign card-l aW50ZW50"]);
  });

  it("is signed once, however many times your Sylo sends it again", async () => {
    const { chat, sent, opened, settle } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    await core.start();
    opened(lookCard("card-l"));
    await settled();
    await settled();
    opened(lookCard("card-l"));
    await core.start();
    await settled();
    settle(lookCard("card-l"));
    await settled();
    expect(asked.filter((each) => each.startsWith("sign"))).toEqual(["sign card-l"]);
    expect(sent.filter((each) => each.startsWith("sign"))).toHaveLength(1);
  });

  it("is signed with the routine's own id when it changes one, and the root it replaces is cancelled once it shows signed", async () => {
    const { chat, list, opened, settle } = fakeChat();
    const { device, asked, signedFrames } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    await core.start();
    list(listed("active"));
    const change = lookCard("card-l", { routine: ROUTINE });
    opened(change);
    await settled();
    await settled();
    expect(signedFrames[0]?.routine).toBe(ROUTINE);
    settle({ ...change, state: "signed" });
    await settled();
    expect(asked).toEqual(["resend", "sign card-l", `cancel intent ${ROOT}`]);
  });

  it("is declined and never signed when it reads as a routine that could act: an allowance, a skill, or a scope past the four", async () => {
    const bad: Partial<RoutineCardFrame>[] = [
      { allow: "{}" },
      { skills: [{ name: "plan", hash: "a".repeat(64) }] },
      { scopes: ["connectors", "conversation", "core", "files", "profile"] },
      { scopes: ["core", "vault"] as unknown as RoutineCardFrame["scopes"] },
      { scopes: ["core", "routine"] as unknown as RoutineCardFrame["scopes"] },
    ];
    for (const change of bad) {
      const { chat, sent, opened } = fakeChat();
      const { device, asked } = fakeDevice();
      const core = new RoutinesCore(chat, device);
      await core.start();
      opened(lookCard("card-l", change));
      await settled();
      await settled();
      expect(asked, JSON.stringify(change)).toEqual(["resend"]);
      expect(sent, JSON.stringify(change)).toEqual(["decline card-l"]);
    }
  });

  it("is not signed when it changed while it was open", async () => {
    const { chat, sent, opened, change } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    await core.start();
    opened(lookCard("card-l"));
    change("card-l");
    await settled();
    expect(asked).toEqual(["resend"]);
    expect(sent).toEqual([]);
  });

  it("stays open and says why on that card when this device can't sign it, and is not asked again in this run", async () => {
    const { chat, sent, opened } = fakeChat();
    const { device, asked } = fakeDevice({ sign: { ok: false, code: "no_device" } });
    const core = new RoutinesCore(chat, device);
    await core.start();
    opened(lookCard("card-l"));
    await settled();
    await settled();
    expect(sent).toEqual([]);
    expect(core.getSnapshot().failed.get("card-l")).toBe("no_device");
    opened(lookCard("card-l"));
    await settled();
    expect(asked.filter((each) => each.startsWith("sign"))).toHaveLength(1);
  });

  it("is the only card signed without the person: a card without `look` waits for the yes", async () => {
    const { chat, sent, opened } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    await core.start();
    const { look: _marked, ...unmarked } = lookCard("card-1");
    opened(unmarked);
    opened(card("card-2"));
    await settled();
    expect(asked).toEqual(["resend"]);
    expect(sent).toEqual([]);
  });
});

describe("changing a routine from this device", () => {
  const NewRoot = "n".repeat(43);

  it("signs the schedule the person set and sends it with the root the page started from and the changed words, and cancels nothing on the answer", async () => {
    const { chat, sent, list, changed } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    list(listed("active"));
    const result = core.edit(ROUTINE, { replaces: ROOT, title: "Morning", schedule: { tz: "Europe/Lisbon", at: [450] } });
    await settled();
    expect(sent).toEqual([`set morningBriefOnWeekdays ${ROOT} Morning - ZWRpdA`]);
    changed({ outcome: "done" });
    expect(await result).toEqual({ outcome: "done" });
    expect(asked).toEqual(["edit morningBriefOnWeekdays 450"]);
  });

  it("cancels the replaced root when a list shows the new one, once, for the person's change from a page and for a signed card alike", async () => {
    const { chat, list } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    list(listed("active", { root: NewRoot, intent: NewRoot, replaced: [ROOT] }));
    list(listed("active", { root: NewRoot, intent: NewRoot, replaced: [ROOT] }));
    await settled();
    expect(asked).toEqual([`cancel intent ${ROOT}`]);
    // once your Sylo has the cancel it lists none
    list(listed("active", { root: NewRoot, intent: NewRoot }));
    await settled();
    expect(asked).toEqual([`cancel intent ${ROOT}`]);
    expect(core.getSnapshot().failed.size).toBe(0);
  });

  it("still cancels the replaced root when the answer never reached this device: the connection dropped after your Sylo kept the change", async () => {
    vi.useFakeTimers();
    try {
      const { chat, list } = fakeChat();
      const { device, asked } = fakeDevice();
      const core = new RoutinesCore(chat, device);
      list(listed("active"));
      const result = core.edit(ROUTINE, { replaces: ROOT, schedule: { tz: "Europe/Lisbon", at: [450] } });
      await vi.advanceTimersByTimeAsync(EDIT_ANSWER_MS + 1);
      expect(await result).toEqual({ outcome: "offline" });
      expect(asked).toEqual(["edit morningBriefOnWeekdays 450"]);
      // the next session lists the routine under the new root, and the old one still awaiting its cancel
      list(listed("active", { root: NewRoot, intent: NewRoot, replaced: [ROOT], schedule: { tz: "Europe/Lisbon", at: [450] } }));
      await vi.advanceTimersByTimeAsync(1);
      expect(asked).toEqual(["edit morningBriefOnWeekdays 450", `cancel intent ${ROOT}`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never cancels a root a listed routine names as its own, and not one of a routine being deleted", async () => {
    const { chat, list } = fakeChat();
    const { device, asked } = fakeDevice();
    new RoutinesCore(chat, device);
    list(listed("active", { replaced: [ROOT, NewRoot] }), listed("active", { routine: "other", root: NewRoot, intent: NewRoot }));
    await settled();
    expect(asked).toEqual([]);
    list(listed("stopping", { replaced: ["s".repeat(43)] }));
    await settled();
    expect(asked).toEqual([`cancel routine ${ROUTINE}`]);
  });

  it("signs nothing for a change of words alone: no intent, no deposit, no check of the person", async () => {
    const { chat, sent, list, changed } = fakeChat();
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device);
    list(listed("active"));
    const result = core.edit(ROUTINE, { replaces: ROOT, instructions: "Do it" });
    await settled();
    changed({ outcome: "refused", code: "stale" });
    expect(await result).toEqual({ outcome: "refused", code: "stale" });
    expect(sent).toEqual([`set morningBriefOnWeekdays ${ROOT} - Do it -`]);
    expect(asked).toEqual([]);
  });

  it("sends nothing when the routine isn't listed or the device signs nothing, and says why", async () => {
    const first = fakeChat();
    const core = new RoutinesCore(first.chat, fakeDevice().device);
    expect(await core.edit(ROUTINE, { replaces: ROOT, title: "x" })).toEqual({ outcome: "unsigned", code: "unknown_routine" });
    const second = fakeChat();
    second.list(listed("active"));
    const refusing = new RoutinesCore(second.chat, fakeDevice({ edit: { ok: false, code: "skills" } }).device);
    expect(await refusing.edit(ROUTINE, { replaces: ROOT, schedule: { tz: "Europe/Lisbon", at: [450] } })).toEqual({ outcome: "unsigned", code: "skills" });
    expect(first.sent).toEqual([]);
    expect(second.sent).toEqual([]);
  });

  it("counts a change nobody answered as offline", async () => {
    vi.useFakeTimers();
    try {
      const { chat, list } = fakeChat();
      const core = new RoutinesCore(chat, fakeDevice().device);
      list(listed("active"));
      const result = core.edit(ROUTINE, { replaces: ROOT, title: "x" });
      await vi.advanceTimersByTimeAsync(EDIT_ANSWER_MS + 1);
      expect(await result).toEqual({ outcome: "offline" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("naming `logins` in a routine's intent (client protocol, rule 113)", () => {
  const own = async () => true;
  const none = async () => false;
  const profileCard = (cardId: string): RoutineCardFrame => ({ ...card(cardId), scopes: ["core", "profile"] });
  const profile = (change: Partial<ListedRoutine> = {}): ListedRoutine =>
    listed("active", {
      scopes: [
        { scope: "core", epoch: 1 },
        { scope: "profile", epoch: 1 },
      ],
      ...change,
    });

  it("asks the device to name it for a card, and for an edit, only where the connection keeps the copies, the person has an On its own login and the chain lists its epoch", async () => {
    const cases: [
      string,
      { takesVaultPod?: boolean; podLoginsOn?: boolean; podLoginsMakes?: boolean },
      (() => Promise<boolean>) | undefined,
      { loginsEpoch?: boolean },
      boolean,
    ][] = [
      ["own login on vault_pod", { takesVaultPod: true }, own, {}, true],
      ["no own login", { takesVaultPod: true }, none, {}, false],
      ["no Vault on this device (a store build, a companion)", { takesVaultPod: true }, undefined, {}, false],
      ["a connection without vault_pod", { takesVaultPod: false }, own, {}, false],
      ["a Sylo that keeps no copies (on: false)", { takesVaultPod: true, podLoginsOn: false }, own, {}, false],
      ["a connection that never said", {}, own, {}, false],
      ["no logins epoch yet", { takesVaultPod: true }, own, { loginsEpoch: false }, false],
      ["a Sylo that makes logins, with no login of the person's own", { takesVaultPod: true, podLoginsMakes: true }, none, {}, false],
      ["a Sylo that does not make, with no login of the person's own", { takesVaultPod: true }, none, {}, false],
      ["a Sylo that makes logins, on a device with no Vault", { takesVaultPod: true, podLoginsMakes: true }, undefined, {}, false],
    ];
    for (const [why, speech, ownLogin, epoch, expected] of cases) {
      const { chat, show, list, changed } = fakeChat(speech);
      const { device, leases } = fakeDevice(epoch);
      const core = new RoutinesCore(chat, device, ownLogin);
      const shown = profileCard("card-1");
      show(shown);
      await core.sign("card-1", readingOf(shown));
      list(profile({ logins: true }));
      const result = core.edit(ROUTINE, { replaces: ROOT, schedule: { tz: "Europe/Lisbon", at: [450] } });
      await settled();
      changed({ outcome: "done" });
      await result;
      expect({ why, leases }).toEqual({ why, leases: [expected, expected] });
    }
  });

  it("signs a routine again, as an edit does, when it reads profile, its intent names no logins and the person has an On its own login", async () => {
    const { chat, sent, list, changed } = fakeChat({ takesVaultPod: true });
    const { device, asked, leases } = fakeDevice();
    const core = new RoutinesCore(chat, device, own);
    list(profile());
    await settled();
    expect(asked).toEqual(["edit morningBriefOnWeekdays 420"]);
    expect(leases).toEqual([true]);
    expect(sent).toEqual([`set morningBriefOnWeekdays ${ROOT} - - ZWRpdA`]);
    changed({ outcome: "done" });
    // The list sent again, with the intent it had, asks nothing twice.
    list(profile());
    await settled();
    expect(asked).toEqual(["edit morningBriefOnWeekdays 420"]);
    core.dispose();
  });

  it("signs nothing again for a routine that has logins, or reads no profile, only looks, is stopping, or when there is no own login, no vault_pod or no epoch", async () => {
    const quiet: [
      string,
      ListedRoutine,
      { takesVaultPod?: boolean; podLoginsOn?: boolean },
      (() => Promise<boolean>) | undefined,
      { loginsEpoch?: boolean },
    ][] = [
      ["has logins", profile({ logins: true }), { takesVaultPod: true }, own, {}],
      ["reads no profile", listed("active"), { takesVaultPod: true }, own, {}],
      ["only looks", profile({ look: true }), { takesVaultPod: true }, own, {}],
      ["stopping", profile({ state: "stopping" }), { takesVaultPod: true }, own, {}],
      ["no own login", profile(), { takesVaultPod: true }, none, {}],
      ["no Vault here", profile(), { takesVaultPod: true }, undefined, {}],
      ["no vault_pod", profile(), { takesVaultPod: false }, own, {}],
      ["a Sylo that keeps no copies (on: false)", profile(), { takesVaultPod: true, podLoginsOn: false }, own, {}],
      ["no epoch", profile(), { takesVaultPod: true }, own, { loginsEpoch: false }],
    ];
    for (const [why, one, speech, ownLogin, epoch] of quiet) {
      const { chat, sent, list } = fakeChat(speech);
      const { device, asked } = fakeDevice(epoch);
      const core = new RoutinesCore(chat, device, ownLogin);
      list(one);
      await settled();
      expect({ why, edits: asked.filter((line) => line.startsWith("edit")), sent: sent.filter((line) => line.startsWith("set")) }).toEqual({
        why,
        edits: [],
        sent: [],
      });
      core.dispose();
    }
  });

  it("never takes `logins` away: with the own login gone, a routine that names it is left as it is, and one without it is asked again at the next list", async () => {
    let held = false;
    const { chat, list } = fakeChat({ takesVaultPod: true });
    const { device, asked } = fakeDevice();
    const core = new RoutinesCore(chat, device, async () => held);
    list(profile());
    await settled();
    expect(asked).toEqual([]);
    list(profile({ logins: true }));
    await settled();
    expect(asked).toEqual([]);
    held = true;
    list(profile());
    await settled();
    expect(asked).toEqual(["edit morningBriefOnWeekdays 420"]);
    core.dispose();
  });
});
