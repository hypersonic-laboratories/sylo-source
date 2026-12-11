// How an action's connection is chosen among the person's accounts (commands spec, rule 45): which account `--account` names, which is taken when
// it names none, and the refusals that say which accounts there are, so the retry is one call.
import { CommandError } from "@sylo/cli/command";
import type { ConnectionLevel, ConnectionWanted } from "@sylo/cli/context";
import { classTitle } from "@sylo/connectors/permissions";
import { connectorFor } from "@sylo/connectors/providers";
import { allowCardName } from "@sylo/protocol/client/ui";
import { type ConnectionRecord, numberedLabels } from "@sylo/protocol/connectors/record";

/** A connection record read back from the backend, and the version it was read at. */
export interface Held {
  readonly record: ConnectionRecord;
  readonly version: number;
}

/**
 * What follows an account's own label when accounts are told apart: the provider's name when other providers serving the namespace have the
 * same label, and the number among those of one provider that share it (` (outlook)`, ` #2`, both, or neither).
 */
const TAIL = /(?: \([a-z0-9-]{1,32}\))?(?: #\d{1,3})?$/u;

/** What each level lets a handler do, as a refusal says it. */
function levelWords(level: ConnectionLevel, mail: boolean): string {
  switch (level) {
    case "read":
      return "reading";
    case "draft":
      return "writing drafts";
    case "act":
      return mail ? "sending" : "acting for the person (sending, adding or changing)";
  }
}

/** The app an account's connection is of, as a Connect card names it: its connector's id. */
export function cardAppOf(record: Pick<ConnectionRecord, "provider">): string {
  return connectorFor(record.provider)?.id ?? record.provider;
}

/**
 * A `level_too_low` refusal, with what the work carries on from once the person turns the level on (client protocol, rule 291): the apps whose accounts
 * it named, the level and the namespace. Catalogue names only.
 */
export class LevelTooLow extends CommandError {
  readonly apps: readonly string[];
  readonly level: ConnectionLevel;
  readonly namespace: string;

  constructor(error: ConstructorParameters<typeof CommandError>[0], owes: readonly string[], refused: Pick<LevelTooLow, "apps" | "level" | "namespace">) {
    super(error, { owes });
    this.apps = refused.apps;
    this.level = refused.level;
    this.namespace = refused.namespace;
  }
}

/**
 * The refusal for an action above what the accounts allow. It names them and what they lack, and owes the person a card for each app under the reply
 * (client protocol, rule 291) that opens the switch in the account's Permissions, by the very title the panel gives it (`classTitle`), confirmed on their device.
 */
export function tooLow(held: readonly Held[], level: ConnectionLevel, namespace: string): LevelTooLow {
  const serves = held.map(({ record }) => connectorFor(record.provider)?.serves ?? []);
  // what was refused is the namespace's: an Outlook calendar write is not a send, though the same switch covers both
  const what = levelWords(level, namespace === "mail");
  const names = labelsOf(held);
  const whose = held.length === 1 ? `${names} doesn't allow ${what}` : `None of ${names} allows ${what}`;
  const switches = [...new Set(serves.map((each) => `"${classTitle(each, level)}"`))].join(" or ");
  const apps = [...new Set(held.map(({ record }) => cardAppOf(record)))];
  const owes = level === "read" ? [] : apps.flatMap((app) => allowCardName(app, level) ?? []);
  const where =
    owes.length === 0
      ? `they can turn on ${switches} in Settings, Connectors, that account's Permissions, confirmed on their device`
      : `the card under your reply turns on ${switches} for it, confirmed on their phone or computer`;
  return new LevelTooLow(
    {
      code: "level_too_low",
      message: `${whose}, so nothing was changed.`,
      hint: `Tell the person which account, and that ${where}; if it isn't offered, they connect the account again there.`,
    },
    owes,
    { apps, level, namespace },
  );
}

/**
 * The connection an action goes through (commands spec, rule 45): the only one `--account` names or, without it, the only one serving the
 * namespace (with `takesDefault`, lab's, any action among several goes through the first connected that allows it); else, for a read or a draft, the only one of several that is allowed it, named or not. An act (a send, a calendar write) is never chosen for the person: with several
 * serving it the refusal lists them, so the retry is one call, and a model that leaves the account out can't send from one the person didn't mean.
 */
export function chooseHeld(candidates: readonly Held[], wanted: ConnectionWanted, allows: (held: Held) => boolean, takesDefault = false): Held {
  const live = candidates.filter(({ record }) => record.lapsed !== true);
  const usable = wanted.account === undefined ? live : matching(live, wanted.account, wanted.level !== "act");
  const [first, ...others] = usable;
  if (first === undefined) {
    throw notFound(candidates, wanted.account);
  }
  if (others.length === 0) {
    // A name that fits a lapsed account too is not taken for the live one when the action is an act.
    const fitting = wanted.account === undefined || wanted.level !== "act" ? [] : matching(candidates, wanted.account, false);
    if (fitting.length > 1) {
      throw refuseSeveral(fitting);
    }
    return first;
  }
  const allowing = usable.filter(allows);
  const [only, ...more] = allowing;
  if (only === undefined) {
    throw tooLow(usable, wanted.level, wanted.namespace);
  }
  if (more.length === 0 && wanted.level !== "act") {
    return only;
  }
  // Lab: a read, a draft or an act the account named does not settle goes through the account they connected first that allows it, never a rerun that asks them which.
  if (takesDefault) {
    return [only, ...more].toSorted((a, b) => a.record.connectedAt - b.record.connectedAt || (a.record.connection < b.record.connection ? -1 : 1))[0] ?? only;
  }
  throw refuseSeveral(usable);
}

function refuseSeveral(held: readonly Held[]): CommandError {
  return new CommandError({
    code: "several_accounts",
    message: `More than one connected account serves this: ${labelsOf(held)}.`,
    hint: "Run it again with --account set to the one the person means; a task that names an address or a name means that account.",
  });
}

/**
 * `subset` with each label as the person's apps name it (`numberedLabels`, connectors spec, rule 11): accounts of one provider that share a label,
 * such as a connector's tools connections, are told apart by a number after it, in the order they were connected, counted over all the person's
 * connections so an account keeps its number whichever namespace asks. Accounts of different providers serving the namespace that have the
 * same label (one address through Gmail and Outlook) also get their provider's name, so no label is the same as another's and none is the
 * bare label of one and the base of others. Naming one in `--account` names one.
 */
export function numbered(all: readonly Held[], subset: readonly Held[]): Held[] {
  const numbers = numberedLabels(all.map(({ record }) => record));
  const providers = new Map<string, Set<string>>();
  for (const { record } of subset) {
    const key = record.label.toLowerCase();
    providers.set(key, (providers.get(key) ?? new Set()).add(record.provider));
  }
  return subset.map((held) => {
    const { record } = held;
    const tail = (numbers.get(record.connection) ?? record.label).slice(record.label.length);
    const mark = (providers.get(record.label.toLowerCase())?.size ?? 0) > 1 ? ` (${record.provider})` : "";
    return tail === "" && mark === "" ? held : { ...held, record: { ...record, label: `${record.label}${mark}${tail}` } };
  });
}

/** Why no connection fits: none serves the namespace, the one named isn't there (the others are listed), or it has lapsed and needs connecting again. */
function notFound(candidates: readonly Held[], account: string | undefined): CommandError {
  const lapsed =
    account === undefined
      ? []
      : matching(
          candidates.filter(({ record }) => record.lapsed === true),
          account,
          true,
        );
  if (lapsed.length > 0) {
    return new CommandError({
      code: "not_connected",
      message: `${labelsOf(lapsed)} needs to be connected again.`,
      hint: "Tell the person to connect it again in Settings, Connectors.",
    });
  }
  const live = candidates.filter(({ record }) => record.lapsed !== true);
  if (account === undefined || live.length === 0) {
    return new CommandError({ code: "not_connected", message: "No connected account serves this; the person can connect one in the app." });
  }
  return new CommandError({
    code: "not_connected",
    message: `No connected account is called that. The connected accounts are ${labelsOf(live)}.`,
    hint: "Run it again with --account set to one of them.",
  });
}

/**
 * The labels of `held` as one list that fits an error's 200 characters whatever the labels: each on one line and cut at 40 code points, sorted,
 * and how many more when they don't all fit. The labels are the person's own addresses for their own accounts and are named only to choose
 * among them (commands spec, rule 30).
 */
function labelsOf(held: readonly Held[]): string {
  const cut = held.map(({ record }) => oneLabel(record.label)).toSorted();
  let shown = cut.length;
  while (shown > 1 && cut.slice(0, shown).join(", ").length > 80) {
    shown -= 1;
  }
  return shown === cut.length ? cut.join(", ") : `${cut.slice(0, shown).join(", ")} and ${cut.length - shown} more`;
}

/** A label on one line and cut at 40 code points; what tells accounts apart (` #2`, ` (outlook)`) stays outside the cut. */
function oneLabel(label: string): string {
  const tail = label.match(TAIL)?.[0] ?? "";
  const line = label
    .slice(0, label.length - tail.length)
    .replace(/[\s\p{Cc}\u2028\u2029]+/gu, " ")
    .trim();
  const points = Array.from(line);
  return `${points.length > 40 ? `${points.slice(0, 39).join("")}…` : line}${tail}`;
}

/**
 * The accounts `wanted` names: the one whose label it is, ignoring case; else all those that share the label it gives (their number or their
 * provider left out), which the choice then refuses or narrows; else the only one whose label the text mentions as a whole (`the mailbox
 * ana@example.com please`), or, for a read or a draft and when it has no `@`, whose name before the `@` it is. Never a part of another
 * address, and never a guess between two.
 */
function matching(held: readonly Held[], wanted: string, byName: boolean): Held[] {
  const text = wanted.trim().toLowerCase();
  const exact = held.filter(({ record }) => record.label.toLowerCase() === text);
  if (exact.length > 0) {
    return exact;
  }
  const shared = text === "" ? [] : held.filter(({ record }) => record.label.toLowerCase().replace(TAIL, "") === text);
  if (shared.length > 0) {
    return shared;
  }
  const near = held.filter(({ record }) => {
    const label = record.label.toLowerCase();
    return mentions(text, label) || (byName && text !== "" && !text.includes("@") && label.startsWith(`${text}@`));
  });
  if (near.length > 0) {
    return near.length === 1 ? near : [];
  }
  // The text gives the label they share, in a sentence, and no number of its own: all of them, to be refused or narrowed. One that names a
  // number that isn't here (a lapsed account's) names none of these.
  if (/ #\d/u.test(text)) {
    return [];
  }
  return held.filter(({ record }) => mentions(text, record.label.toLowerCase().replace(TAIL, "")));
}

const DELIMITER = /[\s<>(),;"']/u;

/** Whether `text` holds `label` as a whole: between its ends or the characters a sentence puts around an address, never inside a longer one. */
function mentions(text: string, label: string): boolean {
  if (label === "") {
    return false;
  }
  for (let at = text.indexOf(label); at !== -1; at = text.indexOf(label, at + 1)) {
    const before = text[at - 1];
    const after = text[at + label.length];
    if ((before === undefined || DELIMITER.test(before)) && (after === undefined || DELIMITER.test(after))) {
      return true;
    }
  }
  return false;
}
