/**
 * The Unlock Log screen's own words: everything it says that the log's core doesn't say for it.
 *
 * Who opened what, when, for what, why an entry is suspect, how each check came out and why a read failed are the core's sentences
 * (core/unlock-log/words.ts: `entryWords`, `checkParts`, `failureWords`, `LOG_WORDS`), shown whole and unedited. What is here is the rest:
 * the names of an entry's fields, counts, what a control does, and how a time is said.
 */
import { plural, t } from "@lingui/core/macro";

/** Getters, so each line reads the language when a screen draws it, never at import. */
export const COPY = {
  /** The heading over the checks. */
  get checks() {
    return t`This device's checks`;
  },
  /** A day's heading for today and the day before. */
  get today() {
    return t`Today`;
  },
  get yesterday() {
    return t`Yesterday`;
  },
  /** The checks, opened and closed. */
  get checksHintClosed() {
    return t`Shows what was checked, in full`;
  },
  get checksHintOpen() {
    return t`Hides the detail`;
  },
  /** An entry, opened and closed. */
  get entryHintClosed() {
    return t`Shows the whole entry`;
  },
  get entryHintOpen() {
    return t`Hides the detail`;
  },
  /** Entries that arrived while the list was being read wait behind this. */
  get showNew() {
    return t`Show`;
  },
  get showNewHint() {
    return t`Adds them at the top of the list`;
  },
  get onlySuspect() {
    return t`Show only these`;
  },
  get onlySuspectHint() {
    return t`Hides every other entry until you show them all again`;
  },
  get showAll() {
    return t`Show all`;
  },
  get showAllHint() {
    return t`Shows every entry again`;
  },
  get refreshHint() {
    return t`Reads your log again now`;
  },
  /** Setting a fork's key aside on this device: what a press does, that it is for good, and that it didn't take. */
  get setAsideHint() {
    return t`Changes only this device, and reads your log again`;
  },
  get setAsideForGood() {
    return t`This can't be undone.`;
  },
  get setAsideFailed() {
    return t`They weren't set aside. Try again.`;
  },
  get olderHint() {
    return t`Adds the next entries to the end of the list`;
  },
  /** A long list of an entry's items, folded until asked for. */
  get foldHint() {
    return t`Shows every line`;
  },
  /** A field's note: the writer is the backend's own label for who sent the entry. */
  get asLabelled() {
    return t`As the backend labelled it`;
  },
  /** A field's note: a receipt's time is the key-release service's. */
  get serviceClock() {
    return t`By the key-release service's clock`;
  },
};

/** The names of an entry's and the checks' fields, in the detail one press away. */
export const FIELD = {
  get entry() {
    return t`Entry`;
  },
  get logged() {
    return t`Logged`;
  },
  get sentBy() {
    return t`Sent by`;
  },
  get signedBy() {
    return t`Signed by`;
  },
  get device() {
    return t`Device id`;
  },
  get kind() {
    return t`Kind`;
  },
  get valid() {
    return t`Valid`;
  },
  get keys() {
    return t`Key versions`;
  },
  get routine() {
    return t`Routine id`;
  },
  get permission() {
    return t`Permission id`;
  },
  get items() {
    return t`Items`;
  },
  get receipt() {
    return t`Receipt`;
  },
  get receiptId() {
    return t`Receipt id`;
  },
  get due() {
    return t`Run due`;
  },
  get released() {
    return t`Released`;
  },
  get refused() {
    return t`Refused as`;
  },
  get event() {
    return t`Event`;
  },
  get lastRead() {
    return t`Last read`;
  },
  get checkedTo() {
    return t`Checked to`;
  },
  /** A fork's two hashes for the one entry. */
  get heldHash() {
    return t`Hash held here`;
  },
  get servedHash() {
    return t`Hash in your log`;
  },
  get recordSince() {
    return t`Record since`;
  },
  get latestRelease() {
    return t`Latest release`;
  },
  get notInLog() {
    return t`Not in your log`;
  },
  get restart() {
    return t`Started again`;
  },
  get recordBefore() {
    return t`Record before`;
  },
  get matchedBefore() {
    return t`Matched before`;
  },
};

/** Who sent an entry, by the backend's label for it (backend API spec, rule 65); a label this version doesn't know is shown as it is. */
export function writerWords(writer: string): string {
  switch (writer) {
    case "app":
      return t`A device`;
    case "service":
      return t`Your Sylo`;
    case "backend":
      return t`The backend`;
    default:
      return writer;
  }
}

export const entriesOf = (count: number): string => plural(count, { one: "# entry", other: "# entries" });

/** "Number 12": an entry's place in the log, or a receipt's in the key-release service's record. */
export const numberOf = (seq: number): string => t`Number ${seq}`;

export const newEntries = (count: number): string => plural(count, { one: "# new entry", other: "# new entries" });

export const lastRead = (when: string): string => t`Last read ${when}`;

export const showAllLines = (count: number): string => t`Show all ${count}`;

/** A record or a file a `read` or `write` entry names, as its fields. */
export const recordLine = (scope: string, kind: string, id: string, version: number): string => t`${scope} · ${kind} · ${id} · version ${version}`;
export const fileLine = (scope: string, blob: string): string => t`${scope} · file ${blob}`;
export const keyLine = (scope: string, epoch: number): string => `${scope}: ${epoch}`;
export const validFrom = (when: string): string => t`From ${when}`;
export const validUntil = (when: string): string => t`Until ${when}`;
export const releasesOf = (seqs: readonly number[]): string => {
  const list = seqs.join(", ");
  return seqs.length === 1 ? t`Release ${list}` : t`Releases ${list}`;
};
