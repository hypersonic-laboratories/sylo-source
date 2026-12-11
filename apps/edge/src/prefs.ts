// The person's display preferences (the client protocol, rule 1000): a device's `prefs_set` changes the record, each member present replacing the one kept and
// each left out staying, in the order frames arrive, the last winning; every connection of minor 158 or more is then told the whole record with `prefs`, the
// sender's included (a frame that changes nothing is answered to its sender alone), and a later connection has it in its sync once any device has set one.
//
// A preference is a view's name: content-free, so the record sits in the object's plain storage, readable without keys. Called inside the order frames are
// handled in, so its changes need no order of their own.
import type { PrefsFrame, PrefsSetFrame } from "@sylo/protocol/client/frames";
import {
  type KeptPrefs,
  keptPrefsSchema,
  mergePrefs,
  PREFS_CHROMES_MINOR,
  type PrefsChange,
  prefsMembers,
  remoteJournalOf,
  tasksAtOnceOf,
} from "@sylo/protocol/client/prefs";
import { type Log, logEvent } from "./log.ts";

/** Where the record sits in the object's storage. */
export const PREFS_KEY = "prefs.record";

export interface PrefsDeskHost {
  /** The object's own key-value storage. */
  readonly kept: { readonly get: (key: string) => unknown; readonly put: (key: string, value: KeptPrefs) => void };
  readonly now: () => number;
  /** Sends the record to every connection of minor 158 or more that has had its sync. */
  readonly broadcast: (frame: PrefsFrame) => void;
  readonly log?: Log;
}

/**
 * The change a `prefs_set` frame makes. The retired switch `chromesOnly` (rule 1000) is a member only a build that still has it sends: it is read past and
 * changes nothing.
 */
export function changeOfFrame(frame: PrefsSetFrame): PrefsChange {
  return {
    ...(frame.mepediaGraph === undefined ? {} : { mepediaGraph: frame.mepediaGraph }),
    ...(frame.tasksAtOnce === undefined ? {} : { tasksAtOnce: frame.tasksAtOnce }),
    ...(frame.remoteJournal === undefined ? {} : { remoteJournal: frame.remoteJournal }),
    ...(frame.driveView === undefined ? {} : { driveView: frame.driveView }),
  };
}

function frameOf(kept: KeptPrefs): PrefsFrame {
  return {
    type: "prefs",
    ...(kept.mepediaGraph === undefined ? {} : { mepediaGraph: kept.mepediaGraph }),
    ...(kept.tasksAtOnce === undefined ? {} : { tasksAtOnce: kept.tasksAtOnce }),
    ...(kept.remoteJournal === undefined ? {} : { remoteJournal: kept.remoteJournal }),
    ...(kept.driveView === undefined ? {} : { driveView: kept.driveView }),
    at: kept.at,
  };
}

export class PrefsDesk {
  readonly #host: PrefsDeskHost;
  readonly #log: Log;

  constructor(host: PrefsDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** The record the person has now, or undefined before a device sets one or when what is stored can't be read. */
  record(): KeptPrefs | undefined {
    const parsed = keptPrefsSchema.safeParse(this.#host.kept.get(PREFS_KEY));
    return parsed.success ? parsed.data : undefined;
  }

  /**
   * A device's `prefs_set`: kept, and the whole record told to every connection that takes it. A frame that holds only the retired switch changes nothing, not
   * even `at`, and is answered with the record as it stands to its sender alone by `answer` (no other connection has anything to learn); a record that still
   * holds the switch is rewritten without it by the next real change.
   */
  set(frame: PrefsSetFrame, answer: (record: PrefsFrame) => void): void {
    const change = changeOfFrame(frame);
    const held = this.record();
    const members = prefsMembers(change);
    this.#log("prefs.set", { members });
    if (members === 0) {
      answer(held === undefined ? { type: "prefs", at: 0 } : frameOf(held));
      return;
    }
    const kept: KeptPrefs = { v: 1, ...mergePrefs(held, change), at: this.#host.now() };
    this.#host.kept.put(PREFS_KEY, kept);
    this.#host.broadcast(frameOf(kept));
  }

  /**
   * The record in a sync for a connection of `minor`, as `prefsMinor` takes it; none until a device has set a preference, except to a connection of
   * `PREFS_CHROMES_MINOR` or more, which is always told (an empty record at time 0 before any is set): a build that still has the retired switch reads that as
   * "heard" and answers by itself as the level says.
   */
  syncFrame(minor: number, prefsMinor: number): PrefsFrame | undefined {
    if (minor < prefsMinor) {
      return undefined;
    }
    const kept = this.record();
    if (kept === undefined) {
      return minor >= PREFS_CHROMES_MINOR ? { type: "prefs", at: 0 } : undefined;
    }
    return frameOf(kept);
  }

  /**
   * The most tasks that go at once for this person, and as many may wait for a place (the commands spec, rule 82): their own number, 10 where they never chose
   * one, the same on every plan and every kind of server. Read each time a task starts or one ends, so a change counts from the next start; a lower number
   * never stops a task that is going, it only keeps new ones waiting until fewer go than it says.
   */
  tasksAtOnce(): number {
    return tasksAtOnceOf(this.record());
  }

  /** The person's Remote journal switch (rule 1076): what they set, or undefined before a device has, when nothing of a session is handed over. */
  remoteJournal(): boolean | undefined {
    return remoteJournalOf(this.record());
  }
}
