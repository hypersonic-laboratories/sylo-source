/**
 * What "What Sylo keeps" shows, worked out from a source's state (./source): every word on the screen, which controls take a press,
 * what is on its way, what became of the last change, and what is said aloud. Plain functions, so every state and every sentence can
 * be read here and checked without a screen.
 *
 *   const view = keepingView(state, { name, draft });
 *   view.notice · view.remember · view.say · view.leaveOut · view.again · view.print
 *   keepingSays(said, name)    what a screen reader is told when a change lands, or one arrives from another device
 *   keepsOf(state)             whether your Sylo adds notes, for Mepedia's own sentence (../noted/view)
 *   placesOf(view)             where the controls sit: a press counts only once they have rested there
 *
 * WHAT THESE WORDS MAY SAY, and no more (each is true of how your Sylo keeps the setting and is held to it):
 * - with "Remember new things" off your Sylo adds no new notes, also when asked to; it can still correct or forget one when asked ("Memory is off.");
 * - "Tell me when it remembers" hides the "Remembered" card in Chat and nothing else: it stops no note, and a change or a removal still shows;
 * - Leave out matches the words written, not what they mean, and holds from the moment a topic is added, for notes your Sylo adds
 *   or rewrites and for lines an import brings in;
 * - notes already kept stay, and your Sylo goes on reading them;
 * - a note the person writes or corrects themselves in Mepedia is kept whatever it says;
 * - the topics are sent to the model with your Sylo's instructions;
 * - the list is full, when it is.
 * They never say that your Sylo forgets, stops reading or stops using what it already noted about a topic; that it understands or
 * avoids a subject; that the setting can never revert; that nothing is sent anywhere; or how many topics the list has room for as
 * a number that may be untrue (it fills by its length too).
 *
 * Every sentence is whole per case.
 */
import { plural, t } from "@lingui/core/macro";
import { keptTopic, MAX_LEFT_OUT_TOPIC } from "@sylo/protocol/client/keeping";

import { atStart, heldWords } from "../noted/view";

import { addProblem, isFull } from "./change";
import type { KeepingChange, KeepingSaid, KeepingState, KeepingStatus, KeepingWhy } from "./source";

/** A switch as drawn: what it is called, the line under it, how it reads, and whether it takes a press. */
export type SwitchView = {
  title: string;
  line: string;
  /** As your Sylo last answered it: never what was pressed. */
  value: boolean;
  disabled: boolean;
  /** A change of this very switch is on its way. */
  busy: boolean;
};

/** A topic on the list, as its chip is drawn. */
export type TopicView = {
  topic: string;
  /** What a screen reader hears for the chip. */
  label: string;
  hint: string;
  /** Its removal is on its way. */
  busy: boolean;
  disabled: boolean;
};

export type AddView = {
  placeholder: string;
  label: string;
  /** What a topic may be, said before anything is typed. */
  helper: string;
  /** Why what is typed can't be added, once there is something to say. */
  problem?: string;
  /** Whether Add would ask for anything: there is a topic typed, and nothing wrong with it. */
  ready: boolean;
  /** The field and Add take nothing: a change is on its way, the list is full, or nothing can be changed just now. */
  disabled: boolean;
  /** The topic typed is on its way. */
  busy: boolean;
  /** Add, as it reads now. */
  add: string;
};

export type KeepingNotice = {
  kind: Exclude<KeepingStatus, "ready" | "loading">;
  /** Why nothing here can be changed just now. */
  line: string;
};

export type KeepingView = {
  title: string;
  /** No setting has been read yet and one is on its way: the page's bones. */
  loading: boolean;
  loadingLabel: string;
  notice?: KeepingNotice;
  /** Setting it again, where your Sylo can't read the setting it keeps. */
  again?: { label: string; hint: string; busy: boolean; disabled: boolean };
  remember?: SwitchView;
  say?: SwitchView;
  /** What became of the last change to a switch, or to the whole setting, that wasn't made; or why one on its way waits. */
  switchesSaid?: { words: string; failed: boolean };
  leaveOut?: {
    lede: string;
    /** Under the card, in the sample-data build's own words. */
    note?: string;
    topics: TopicView[];
    /** Said in place of the field when the list is full. */
    full?: string;
    add: AddView;
    /** What became of the last change to the list that wasn't made, or why one on its way waits. */
    said?: { words: string; failed: boolean };
  };
  /** The small print: what the setting does, and what it doesn't. None where the Sylo reached has no setting at all. */
  print: string[];
  /** Who gets the topics, and the way to the list of them. Absent on the sample choices, which go nowhere. */
  disclosure?: { line: string; link: string; hint: string };
};

export function rememberTitle(): string {
  return t`Remember new things`;
}
export function sayTitle(): string {
  return t`Tell me when it remembers`;
}

export function keepingTitle(name: string): string {
  return t`What ${name} keeps`;
}

/**
 * Whether your Sylo adds notes, as far as this device knows: `on`, `off` ("Remember new things" is off), `unreadable` (your Sylo
 * can't read the setting, so it adds none), or `unknown` (no setting has been read yet, or the one read is from before this device
 * lost its Sylo). An older Sylo has no setting and adds notes as it always did, and so does a source with no setting at all.
 */
export type Keeps = "on" | "off" | "unreadable" | "unknown";

export function keepsOf(state: KeepingState | undefined): Keeps {
  if (state === undefined || state.status === "older") return "on";
  if (state.status === "unavailable") return "unreadable";
  // only the setting as your Sylo keeps it now, or as it was a moment ago while the connection is checked. One last read before
  // this device lost its Sylo, or before it was sealed, may have been changed on another device since: the page of the setting
  // marks it "as this device last read it", and the sentence over the list has no such mark, so it claims nothing
  if (state.shown === undefined || (state.status !== "ready" && state.status !== "checking")) return "unknown";
  return state.shown.setting.remember ? "on" : "off";
}

/** How many characters a person would count in `text`. */
function lengthOf(text: string): number {
  return Array.from(text).length;
}

/** Why what is typed can't be added, in plain words. */
export function topicProblemWords(problem: Exclude<KeepingWhy, "offline" | "busy" | "changed" | "reread" | "unknown" | "refused">, typed: string): string {
  const kept = keptTopic(typed);
  switch (problem) {
    case "topic_empty":
      return t`Write a topic first.`;
    case "topic_too_long": {
      const over = lengthOf(kept) - MAX_LEFT_OUT_TOPIC;
      const most = MAX_LEFT_OUT_TOPIC;
      return plural(over, {
        one: `That’s # character too long. A topic holds ${most} at most.`,
        other: `That’s # characters too long. A topic holds ${most} at most.`,
      });
    }
    case "topic_characters":
      return t`A topic can’t be kept as written here. Use plain letters and numbers, starting with one, with only spaces, hyphens and apostrophes between them.`;
    case "topic_twice":
      return t`“${kept}” is already on the list.`;
    case "too_many":
      return t`The list is full, so “${kept}” wasn’t added. Remove a topic to add another.`;
    case "too_long_together":
      // said as it is typed too, before anything was asked, so it says nothing of an adding; and one character can't be shortened
      // (a letter of several bytes may find no room where a plain one would)
      return lengthOf(kept) === 1
        ? t`The list has no room for “${kept}”. Remove a topic first.`
        : t`The list has no room for a topic this long. Shorten it, or remove a topic first.`;
  }
}

/** Why a change wasn't made, in a sentence: whole in every case, since what was not done can't be glued to what came first in each language. */
export function failedWords(failed: NonNullable<KeepingState["failed"]>, name: string): string {
  const { change, why } = failed;
  const Name = atStart(name);
  const added = change.kind === "leave" ? keptTopic(change.topic) : "";
  const removed = change.kind === "allow" ? change.topic : "";
  switch (why) {
    case "offline":
      switch (change.kind) {
        case "leave":
          return t`Not connected, so “${added}” wasn’t added.`;
        case "allow":
          return t`Not connected, so “${removed}” wasn’t removed.`;
        case "again":
          return t`Not connected, so it wasn’t set again.`;
        default:
          return t`Not connected, so this wasn’t changed.`;
      }
    case "busy":
      switch (change.kind) {
        case "leave":
          return t`${Name} is busy just now, so “${added}” wasn’t added. Try again in a moment.`;
        case "allow":
          return t`${Name} is busy just now, so “${removed}” wasn’t removed. Try again in a moment.`;
        case "again":
          return t`${Name} is busy just now, so it wasn’t set again. Try again in a moment.`;
        default:
          return t`${Name} is busy just now, so this wasn’t changed. Try again in a moment.`;
      }
    case "changed":
      switch (change.kind) {
        case "leave":
          return t`The setting was changed on another device first, so “${added}” wasn’t added. It reads as shown now: add it again if you still want it.`;
        case "allow":
          return t`The setting was changed on another device first, so “${removed}” wasn’t removed. It reads as shown now.`;
        case "again":
          return t`The setting was changed on another device first, so it wasn’t set again. It reads as shown now.`;
        default:
          return t`The setting was changed on another device first, so this wasn’t changed. It reads as shown now.`;
      }
    case "reread":
      // the notes' own sentence for a list read again is the model: the change named a setting your Sylo no longer holds as it was
      switch (change.kind) {
        case "leave":
          return t`The setting was read again from ${name}, so “${added}” wasn’t added. Add it again if you still want it.`;
        case "allow":
          return t`The setting was read again from ${name}, so “${removed}” wasn’t removed.`;
        case "again":
          return t`The setting was read again from ${name}, so it wasn’t set again.`;
        default:
          return t`The setting was read again from ${name}, so this wasn’t changed.`;
      }
    case "unknown":
      return t`Couldn’t confirm whether ${name} made this change. The setting shows here as ${name} sends it.`;
    case "refused":
      return t`${Name} didn’t make this change.`;
    default:
      return topicProblemWords(why, change.kind === "leave" ? change.topic : "");
  }
}

/** Why nothing can be changed, for each status that takes no change. */
export function noticeOf(state: Pick<KeepingState, "status" | "shown">, name: string): KeepingNotice | undefined {
  const Name = atStart(name);
  const last = state.shown !== undefined;
  switch (state.status) {
    case "ready":
    case "loading":
      return undefined;
    case "checking":
      return { kind: "checking", line: t`Checking with ${name}… This is the setting as this device last read it.` };
    case "offline":
      return {
        kind: "offline",
        line: last
          ? t`This device isn’t connected to ${name}, so nothing can be changed here just now. This is the setting as this device last read it.`
          : t`This device isn’t connected to ${name}, so its setting can’t be read or changed just now. It shows here once it is.`,
      };
    case "locked":
      return {
        kind: "locked",
        line: last
          ? t`${Name} is sealed, so nothing can be changed here just now. This is the setting as this device last read it.`
          : t`${Name} is sealed, so this device can’t read or change its setting yet. It shows here once it can.`,
      };
    case "older":
      return {
        kind: "older",
        line: t`${Name} is running a version that can’t take this yet. Until it can there is no setting to show: ${name} adds facts as it judges, and leaves nothing out.`,
      };
    case "silent":
      return {
        kind: "silent",
        line: last
          ? t`${Name} hasn’t sent this setting yet, so nothing can be changed here just now. This is the setting as this device last read it.`
          : t`${Name} hasn’t sent this setting yet, so nothing can be changed here just now. It shows here once it comes.`,
      };
    case "unavailable": {
      const cant = t`${Name} can’t read this setting as it is kept, so it is adding no facts until the setting is set again.`;
      const remember = rememberTitle();
      const say = sayTitle();
      // what "Set it again" writes, said before it is pressed: one of three things (./live), each shown by the controls under this
      const writes =
        state.shown?.anew === "last"
          ? t`“Set it again” writes the setting as this device last read it, shown here. Change what you want afterwards.`
          : state.shown?.anew === "older"
            ? t`It may have been changed on another device since this device last read it, so “Set it again” writes the topics and “${say}” as last read here, with “${remember}” off, as shown. Turn on what you want afterwards.`
            : t`“Set it again” starts it over as shown here, with “${remember}” off and nothing left out. Turn on what you want afterwards.`;
      return { kind: "unavailable", line: `${cant} ${writes}` };
    }
  }
}

const isOfTopic = (why: KeepingWhy): boolean =>
  why !== "offline" && why !== "busy" && why !== "changed" && why !== "reread" && why !== "unknown" && why !== "refused";
const isSwitchy = (change: KeepingChange): boolean => change.kind === "remember" || change.kind === "say" || change.kind === "again";

export type KeepingViewOptions = {
  name: string;
  /** What is typed in the topic field. */
  draft?: string;
  /** Add was pressed on what is typed: an empty field is told so only then. */
  asked?: boolean;
  /**
   * The sample-data build's sample choices: no Sylo reads them, so the page keeps the words it was designed with, which speak of the
   * sample chat, and says nothing of devices or of who is sent what.
   */
  preview?: boolean;
};

export function keepingView(state: KeepingState, { name, draft = "", asked = false, preview = false }: KeepingViewOptions): KeepingView {
  const title = keepingTitle(name);
  // an older Sylo has no setting: what the small print says of one is true of none there, so the page says only that
  const none = state.status === "older";
  const base = {
    title,
    loadingLabel: t`Reading what ${name} keeps`,
    print: none ? [] : preview ? previewWords(name) : printWords(name),
    ...(preview || none
      ? {}
      : {
          disclosure: {
            line: t`These topics are sent to the model ${name} uses.`,
            link: t`See who gets them`,
            hint: t`Opens the list of who receives what you write`,
          },
        }),
  };
  const notice = noticeOf(state, name);
  const shown = state.shown;
  if (shown === undefined) return { ...base, loading: state.status === "loading", ...(notice === undefined ? {} : { notice }) };

  const { setting } = shown;
  const doing = state.doing;
  const failed = state.failed;
  // a change takes a press only on the setting as your Sylo keeps it now, and only one at a time
  const can = state.status === "ready" && doing === undefined;
  const waits = doing?.held === undefined ? undefined : heldWords(doing.held, name, "");
  const full = isFull(setting.leaveOut);
  const adding = doing?.change.kind === "leave";
  const typed = draft.trim() !== "";
  const problem = full || !typed ? (asked && !typed && !full ? "topic_empty" : undefined) : addProblem(setting.leaveOut, draft);
  const said = (mine: boolean): { words: string; failed: boolean } | undefined => {
    if (doing !== undefined) return mine === isSwitchy(doing.change) && waits !== undefined && waits !== "" ? { words: waits, failed: false } : undefined;
    if (failed === undefined || mine !== isSwitchy(failed.change)) return undefined;
    // a topic that can't be added as typed is said once, under the field, while it is still what is typed
    if (!mine && problem !== undefined && isOfTopic(failed.why)) return undefined;
    return { words: failedWords(failed, name), failed: true };
  };
  const turning = (kind: "remember" | "say"): string | undefined =>
    doing?.change.kind === kind ? (doing.change.on ? t`Turning on…` : t`Turning off…`) : undefined;
  // a setting your Sylo can't read: what is drawn is no state of your Sylo's, only what setting it again would write. The sentence
  // over the page says so, and so does each control itself, since a switch is heard alone ("Remember new things, on") by whoever
  // can't see the sentence above it
  const unread = state.status === "unavailable";
  const writes = unread ? t`This is what “Set it again” writes, not what ${name} keeps now.` : undefined;

  const remember: SwitchView = {
    title: rememberTitle(),
    line: writes ?? turning("remember") ?? (setting.remember ? t`${name} remembers facts; you can edit or delete anything.` : t`Memory is off.`),
    value: setting.remember,
    disabled: !can,
    busy: doing?.change.kind === "remember",
  };
  const say: SwitchView = {
    title: sayTitle(),
    line: writes ?? turning("say") ?? t`Shows a “Remembered” card in chat.`,
    value: setting.say,
    disabled: !can,
    busy: doing?.change.kind === "say",
  };

  const switchesSaid = said(true);
  const listSaid = said(false);
  const again =
    state.status === "unavailable"
      ? {
          label: doing?.change.kind === "again" ? t`Setting it again…` : t`Set it again`,
          hint: t`Writes the setting shown here over the setting ${name} can’t read`,
          busy: doing?.change.kind === "again",
          disabled: doing !== undefined,
        }
      : undefined;
  return {
    ...base,
    loading: false,
    ...(notice === undefined ? {} : { notice }),
    ...(again === undefined ? {} : { again }),
    remember,
    say,
    ...(switchesSaid === undefined ? {} : { switchesSaid }),
    leaveOut: {
      lede: preview
        ? t`Topics ${name} should never keep, like “my health” or “work gossip”.`
        : unread
          ? setting.leaveOut.length === 0
            ? t`“Set it again” writes no topics here. Until then ${name} adds no facts at all.`
            : t`The topics “Set it again” writes. Until then ${name} adds no facts at all.`
          : t`Facts with these words won’t be kept.`,
      ...(preview ? { note: t`Not from Chat, not from an import.` } : {}),
      topics: setting.leaveOut.map((topic) => {
        const going = doing?.change.kind === "allow" && doing.change.topic === topic;
        return {
          topic,
          label: unread ? t`${topic}. On the list “Set it again” writes` : going ? t`${topic}. Removing…` : t`${topic}. Remove`,
          hint: unread ? "" : t`Takes it off the list. New facts may hold it again.`,
          busy: going,
          disabled: !can,
        };
      }),
      ...(full ? { full: t`The list is full. Remove a topic to add another.` } : {}),
      add: {
        placeholder: t`Add a topic`,
        label: t`A topic to leave out`,
        helper: t`A word or a few, up to ${MAX_LEFT_OUT_TOPIC} characters.`,
        ...(problem === undefined ? {} : { problem: topicProblemWords(problem, draft) }),
        ready: can && typed && problem === undefined && !full,
        disabled: !can || full,
        busy: adding,
        add: adding ? t`Adding…` : t`Add`,
      },
      ...(listSaid === undefined ? {} : { said: listSaid }),
    },
  };
}

/**
 * Where the controls sit, as a word to compare between two draws: it differs when a sentence came, went or changed above a control
 * (the one over the page, and the one between the switches and the list), which moves every control under it. What is written under
 * the list's field moves none, and neither does a change on its way, which is said on its own control. The setting itself reading
 * otherwise is the screen's to notice (it is handed a new `shown`). No word of a topic is in it.
 */
export function placesOf(view: Pick<KeepingView, "notice" | "switchesSaid">): string {
  return `${view.notice?.line ?? ""}\n${view.switchesSaid?.words ?? ""}`;
}

/** The small print under the controls: the two things worth knowing about Leave out, in the words this stack makes true. */
export function printWords(_name: string): string[] {
  return [t`Matches words, not meaning. Facts you write yourself are kept.`];
}

/** The sample-data build's small print, as the page was designed: its choices are the sample chat's, and it says so. */
export function previewWords(name: string): string[] {
  return [t`In this preview, ${name} keeps something new only when you ask: start a message in Chat with “Remember that”.`];
}

/** What a screen reader is told when a change from here lands, or one arrives from another device. */
export function keepingSays(said: KeepingSaid): string {
  // read again by your Sylo, under another store's marker: no device changed it, so none is said to have
  if (said.kind === "moved" && said.reread) return t`This setting was read again. It reads as shown now.`;
  if (said.kind === "moved") return t`This setting was changed on another device. It reads as shown now.`;
  const { change } = said;
  const remember = rememberTitle();
  const say = sayTitle();
  switch (change.kind) {
    case "remember":
      return change.on ? t`“${remember}” is on.` : t`“${remember}” is off.`;
    case "say":
      return change.on ? t`“${say}” is on.` : t`“${say}” is off.`;
    case "leave": {
      const topic = keptTopic(change.topic);
      return t`“${topic}” is left out from now on.`;
    }
    case "allow": {
      const { topic } = change;
      return t`“${topic}” is no longer left out.`;
    }
    case "again":
      return t`The setting is set again, as shown.`;
  }
}
