// The cloud has the Sylo back (client protocol, rule 997; the home spec, rule 67): the window of the computer it left by rule 65 tells that
// computer's agent so, once, with `home_leave` `back`, and the agent deletes the folder it kept. Nothing else ever deletes it, so the word goes
// only where it is this computer's own leave's, whole: `home_status` says the leave here is past its head (`left`), not told yet (`back`), began
// before the cloud's word (`since`) and stored the package the word names (`package`), and the word says nothing is left to put back or set
// aside (`left`, `aside`). A word that took another package or none, that still puts records back, or from a cloud too old to say, keeps the
// copy here; a later word (the cloud tells again as that changes) is looked at afresh. A phone (no host to ask), a desktop that never hosted
// (no leave), and a word left in the cloud's sync from an earlier move back say nothing. While the word is this leave's and the agent hasn't
// reached `left`, or the tell didn't go, it looks again a little later.
import type { HomeBackWord } from "../home/transport.ts";
import type { Home, HomeLeave, HomeStatus, LeaveAnswer, LeaveAsk, TakeInSource } from "./home-commands.ts";

/** How often a word that is due looks again while this computer's agent catches up, or after a tell that didn't go. */
export const BACK_AGAIN_MS = 5_000;

export interface BackSides {
  /** The cloud's word in this device's sync, while it gives one (core/home/transport.ts `HomeView.back`). */
  readonly back: () => HomeBackWord | undefined;
  readonly home: Pick<Home, "status" | "leave">;
  /** This device's key set's name and the account's chain, both public, which `home_leave` takes with any word. */
  readonly who: () => Promise<Awaited<ReturnType<TakeInSource["who"]>>>;
  /** Runs `look` after `ms`, and says how to cancel it; a timer by default. */
  readonly later?: (look: () => void, ms: number) => () => void;
}

/** What one look came to: the word told (or nothing left to tell), nothing to say now, or a look again later. */
type Looked = "done" | "idle" | "again";

/** Whether `back` lets the leave here delete its copy: it names the package this leave stored, and nothing of it is left to put back or set aside. */
export function backIsWhole(back: HomeBackWord, leave: HomeLeave): boolean {
  return leave.package !== undefined && back.package === leave.package && back.left === 0 && back.aside === 0;
}

/**
 * What the agent is told of `back`: the package it names, its counts and whether the cloud took that package's records alone (`partial`), which the
 * agent checks again and keeps its copy for; undefined for a word from a cloud too old to count.
 */
function wordOf(back: HomeBackWord): NonNullable<LeaveAsk["back"]> | undefined {
  const { left, aside } = back;
  if (left === undefined || aside === undefined) {
    return undefined;
  }
  return { ...(back.package === undefined ? {} : { package: back.package }), left, aside, ...(back.partial === true ? { partial: true as const } : {}) };
}

/** What the agent's answer to the word comes to: told, refused by its own check (`not_back`: nothing more until the cloud says something else), or again. */
function lookedOf(answer: LeaveAnswer): Looked {
  if (answer.ok) {
    return "done";
  }
  return answer.code === "refused" ? "idle" : "again";
}

/** What the word asks of this computer, by its status: tell its agent now, or as `Looked` says. */
export function backDue(back: HomeBackWord, status: HomeStatus): Looked | "tell" {
  if (!status.ok) {
    return "again";
  }
  const leave = status.leave;
  // No leave here (a computer that never hosted, or one that has deleted its copy already): nothing to tell.
  if (leave === undefined) {
    return "idle";
  }
  if (leave.back || leave.step === "wipe") {
    return "done";
  }
  // A word from before this leave began is an earlier move's, still told in the cloud's sync; this one's comes in a later sync.
  if (leave.since !== undefined && back.at < leave.since) {
    return "idle";
  }
  // Another package, none, or something still to put back or set aside: the copy here stays, and the cloud's next word is looked at afresh.
  if (!backIsWhole(back, leave)) {
    return "idle";
  }
  if (leave.step === "left") {
    return "tell";
  }
  // Before the head's far side: the agent catches up, unless the leave stopped short.
  return leave.code === undefined ? "again" : "idle";
}

const timeout = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** Tells this computer's agent the cloud has the Sylo back, at most once: `look` at every change of the session's view, `stop` when it goes. */
export function backTeller(sides: BackSides): { readonly look: () => void; readonly stop: () => void } {
  const later = sides.later ?? timeout;
  let told = false;
  let stopped = false;
  let asking = false;
  let cancel: (() => void) | undefined;

  const once = async (): Promise<Looked> => {
    const back = sides.back();
    if (back === undefined) {
      return "idle";
    }
    const due = backDue(back, await sides.home.status());
    const word = wordOf(back);
    if (due !== "tell" || word === undefined) {
      return due === "tell" ? "idle" : due;
    }
    const who = await sides.who();
    if (who === undefined) {
      return "again";
    }
    return lookedOf(await sides.home.leave({ tag: who.tag, heads: who.heads, back: word }));
  };

  const look = (): void => {
    if (told || stopped || asking) {
      return;
    }
    asking = true;
    cancel?.();
    cancel = undefined;
    void once()
      .catch((): Looked => "again")
      .then((looked) => {
        asking = false;
        told = told || looked === "done";
        if (looked === "again" && !stopped) {
          cancel = later(look, BACK_AGAIN_MS);
        }
      });
  };

  return {
    look,
    stop: () => {
      stopped = true;
      cancel?.();
    },
  };
}
