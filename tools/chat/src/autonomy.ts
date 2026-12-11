// The autonomy level and the confirm card, from the terminal (client protocol, rules 222 to 233): the level shown as your Sylo sends it and
// set from the version shown here, and a confirm card answered yes or no. Enough to drive every frame without the app.
import type { AutonomyLevel, ConfirmCardFrame } from "@sylo/protocol/client/frames";
import type { AutonomySetResult, AutonomyView, ChatSession, Step } from "@sylo/protocol/client/session";

/** The level a typed line names, or undefined for anything else. */
export function typedLevel(word: string | undefined): AutonomyLevel | undefined {
  return word === "conservative" || word === "proactive" || word === "transcendence" ? word : undefined;
}

/**
 * The change to `level`, under an id of its own, from the version and under the marker shown (rule 225), or why this terminal can't make
 * it. Over a level your Sylo can't read, the change writes it anew at the version named.
 */
export function autonomyStep(session: ChatSession, level: AutonomyLevel): Step | string {
  const view = session.autonomy;
  if (view.state === "offline" || view.state === "waiting") {
    return "the level hasn't come from your Sylo yet: /autonomy shows it once it has";
  }
  if (view.state === "unsupported" || view.version === undefined || view.store === undefined) {
    return "this Sylo is an older one, where the autonomy level isn't available";
  }
  return session.setAutonomy(crypto.randomUUID(), level, view.version, view.store);
}

const STATES: { readonly [State in Exclude<AutonomyView["state"], "set">]: string } = {
  offline: "not connected, so the level isn't shown",
  unsupported: "this Sylo is an older one, where the autonomy level isn't available",
  waiting: "the level hasn't come yet: your Sylo sends it once it is awake",
  unavailable: "your Sylo can't read the level it keeps, so it asks first, as under conservative: /autonomy <level> writes it anew",
};

const ACTS: { readonly [Acts in NonNullable<AutonomyView["acts"]>]: string } = {
  conservative: "asks you before each change it makes to what it keeps, and before it starts work",
  proactive: "changes what it keeps without asking; sends, purchases and the like still need your approval",
  transcendence: "places the phone calls your envelope covers without asking; anything else still needs your approval",
};

/** The level as your Sylo last sent it, with what it acts at, in plain lines; never a level when none was read. */
export function autonomyLines(view: AutonomyView): string[] {
  if (view.state !== "set" || view.level === undefined || view.acts === undefined) {
    return [`· ${STATES[view.state === "set" ? "waiting" : view.state]}`];
  }
  const coming = view.level === "transcendence" && view.acts !== "transcendence" ? " (until an envelope is set your Sylo acts as under proactive)" : "";
  return [
    `· autonomy (version ${view.version ?? 0}${view.at === undefined ? ", never set" : ""}, store ${view.store ?? "none"}): ${view.level}${coming}`,
    `   your Sylo ${ACTS[view.acts]}`,
    ...(view.ops.size === 0 ? [] : ["   a change is on its way"]),
  ];
}

const AUTONOMY_REFUSALS: Readonly<Record<string, string>> = {
  no_keys: "your Sylo is asleep and holds no keys yet; it goes again once it wakes",
  busy: "too many changes in a minute: try again shortly",
  stale: "your Sylo's store started over since the level was shown: /autonomy shows it as it is now",
  changed: "the level changed on another device meanwhile: /autonomy shows it as it is now",
};

/** What became of a change of the level this terminal made. */
export function autonomyResultLines(result: AutonomySetResult): string[] {
  switch (result.outcome) {
    case "done":
      return ["· done: the level is as you asked, on every device; /autonomy shows it"];
    case "refused":
      return [`! not done: ${AUTONOMY_REFUSALS[result.code ?? ""] ?? `your Sylo refused it (${result.code})`}`];
    case "offline":
      return ["! not sent: not connected to a Sylo that takes the autonomy level"];
    case "unknown":
      return ["! your Sylo never answered that change: /autonomy shows the level once it says"];
  }
}

/**
 * A confirm card as the terminal shows it: what waits on the yes, the action's name and each flag as text, and how to answer. These are
 * this client's own words around what the card carries (rule 228): nothing of the server's.
 */
export function confirmLines(card: ConfirmCardFrame, changed: boolean): string[] {
  if (card.state !== "open") {
    return [`· confirm card ${card.cardId}: ${card.state}`];
  }
  if (changed) {
    return [`! confirm card ${card.cardId} changed while it was open: no yes goes for it now; /confirm ${card.cardId} no still answers`];
  }
  const head =
    card.what === "routine"
      ? `· your Sylo asks before it runs routine ${card.routine ?? ""} (confirm card ${card.cardId})`
      : `· your Sylo asks before it runs sylo ${card.command ?? ""} (confirm card ${card.cardId})`;
  const flags = Object.entries(card.flags ?? {}).map(([name, value]) => `   --${name}: ${JSON.stringify(value)}`);
  return [head, ...flags, `   /confirm ${card.cardId} yes · /confirm ${card.cardId} no`];
}

/** Answers confirm card `cardId`, or says why this terminal can't. */
export function confirmStep(session: ChatSession, cardId: string, yes: boolean): Step | string {
  if (!session.confirmCards.has(cardId)) {
    return `there's no open confirm card ${cardId}`;
  }
  return session.confirm(cardId, yes);
}
