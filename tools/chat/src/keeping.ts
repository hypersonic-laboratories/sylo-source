// What Sylo keeps, from the terminal (client protocol, rules 155 to 165): the person's one setting, shown as your Sylo sends it and changed
// whole, from the version shown here. Enough to drive every frame without the app.
import { DEFAULT_KEEPING, type KeepingSetting, keptTopic } from "@sylo/protocol/client/keeping";
import type { ChatSession, KeepingView, Step } from "@sylo/protocol/client/session";

/** One change the person typed: a switch, a topic to leave out, or one to leave out no longer. */
export type KeepingChange = { readonly remember: boolean } | { readonly say: boolean } | { readonly leave: string } | { readonly allow: string };

/**
 * The whole setting `change` makes of the one shown, with the version it was changed from, or why this terminal can't make it. Over a
 * setting your Sylo can't read, the change is made over the setting that holds until one is set, and written anew at the version named.
 */
export function changedKeeping(
  view: KeepingView,
  change: KeepingChange,
): { readonly setting: KeepingSetting; readonly version: number; readonly store?: string } | string {
  if (view.state === "offline" || view.state === "waiting") {
    return "the setting hasn't come from your Sylo yet: /keeping shows it once it has";
  }
  if (view.state === "unsupported" || view.version === undefined) {
    return "this Sylo is an older one, where the setting isn't available";
  }
  const before = view.setting ?? DEFAULT_KEEPING;
  // The version and the marker of the store it counts in, as shown here: the change is made from that setting or not at all (rule 176).
  const from = { version: view.version, ...(view.store === undefined ? {} : { store: view.store }) };
  if ("remember" in change) {
    return { setting: { ...before, remember: change.remember }, ...from };
  }
  if ("say" in change) {
    return { setting: { ...before, say: change.say }, ...from };
  }
  if ("leave" in change) {
    return { setting: { ...before, leaveOut: [...before.leaveOut, keptTopic(change.leave)] }, ...from };
  }
  const topic = keptTopic(change.allow);
  if (!before.leaveOut.includes(topic)) {
    return `"${topic}" isn't among the topics left out`;
  }
  return { setting: { ...before, leaveOut: before.leaveOut.filter((kept) => kept !== topic) }, ...from };
}

/**
 * The change a typed `/keeping` line asks for, under an id of its own, or why this terminal can't make it: the whole setting made from
 * the one shown, from the version shown and under the marker of the store that version counts in (rule 176).
 */
export function keepingStep(session: ChatSession, change: KeepingChange): Step | string {
  const changed = changedKeeping(session.keeping, change);
  return typeof changed === "string" ? changed : session.setKeeping(crypto.randomUUID(), changed.setting, changed.version, changed.store);
}

const STATES: { readonly [State in Exclude<KeepingView["state"], "set">]: string } = {
  offline: "not connected, so the setting isn't shown",
  unsupported: "this Sylo is an older one, where the setting isn't available",
  waiting: "the setting hasn't come yet: your Sylo sends it once it is awake",
  unavailable: "your Sylo can't read the setting it keeps, so it adds no notes: any /keeping change writes it anew",
};

/** The setting as your Sylo last sent it, in plain lines; never a setting when none was read. */
export function keepingLines(view: KeepingView): string[] {
  if (view.state !== "set" || view.setting === undefined) {
    return [`· ${STATES[view.state === "set" ? "waiting" : view.state]}`];
  }
  const { remember, say, leaveOut } = view.setting;
  const topics = leaveOut.length === 0 ? "nothing" : leaveOut.map((topic) => `"${topic}"`).join(", ");
  return [
    `· what your Sylo keeps (version ${view.version ?? 0}${view.at === undefined ? ", never set" : ""}${view.store === undefined ? "" : `, store ${view.store}`}):`,
    `   remember new things: ${remember ? "on" : "off, so your Sylo adds no notes"}`,
    `   say what it noted: ${say ? "on" : "off"}`,
    `   leaves out: ${topics}`,
    ...(view.ops.size === 0 ? [] : ["   a change is on its way"]),
  ];
}
