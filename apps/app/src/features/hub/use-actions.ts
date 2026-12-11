/**
 * What a Hub button does, for every screen of the Hub: Add and Open an app, Try a skill, Use a soul. One place, so a shelf row, a story card and a page
 * agree on what a button says and whether it answers.
 */
import { router } from "expo-router";
import { useAppsRecord } from "@/apps/record";
import { addRemote, removeRemote } from "@/core/device/remote-grant";
import { haptic } from "@/design";
import { useSession } from "@/session/session";

import type { AppPageEntry, HubEntry, SkillEntry, SoulEntry } from "./catalogue";
import { installFromHub, toChat } from "./frame";
import { useHubNotice } from "./notice";
import { notePreviewOnce } from "./preview";
import { useRemoval } from "./removal";
import { type Standing, standingOf, statusOf } from "./standing";
import { type SavedSkills, useSavedSkills } from "./use-saved";
import { useSoulUse } from "./use-soul-use";
import { HUB_LINES } from "./words";

/** Where an added app opens. */
export function appHref(app: string): "/code" | undefined {
  return app === "remote" ? "/code" : undefined;
}

export interface HubActions {
  /**
   * The words on an entry's one button, on every screen of the Hub. What the person has says Remove ("Stop using" for a soul) where Add or Use was, and a waiting
   * update says Update; what they do not have says Add, Try or Use.
   */
  label(entry: HubEntry): string;
  /** Whether the person has it: an app added, a skill saved, a soul in use. */
  has(entry: HubEntry): boolean;
  /** Whether the button answers now: Add and Use wait for the record, and a browser can do neither. */
  enabled(entry: HubEntry): boolean;
  press(entry: HubEntry): void;
  /** The one thing the button takes away: an app, a saved skill, a soul in use (back to the person's own). Said by the toast. */
  remove(entry: HubEntry): void;
  /** Its words ("Remove", "Stop using" for a soul) and whether it answers now, for a page that shows it beside Update. */
  removeLabel(entry: HubEntry): string;
  canRemove(entry: HubEntry): boolean;
  /** Whether an added app has a screen of its own to open from its page, and the press that opens it. */
  canOpen(entry: HubEntry): boolean;
  open(entry: HubEntry): void;
  /** The person's saved skills, which a skill's page adds to and takes from. */
  readonly keeps: SavedSkills;
  /** How an added Hub tool app stands (rule 21): `update` when one tap brings it up to what its page shows, `behind` when this device can only say it waits. */
  standing(entry: HubEntry): Standing;
  /** What the person's Sylo says of an added Hub tool app: how it stands, and the Sparks its work cost. Undefined for any other app, and where it says nothing. */
  status(entry: HubEntry): ReturnType<typeof statusOf>;
  /** Why Add and Use are off here, as a line, when they are. */
  readonly why: string | undefined;
  readonly soul: ReturnType<typeof useSoulUse>;
}

export function useHubActions(souls: readonly SoulEntry[]): HubActions {
  const soul = useSoulUse(souls);
  const apps = useAppsRecord();
  const keeps = useSavedSkills();
  const chat = useSession((s) => s.chat);
  const addWhy =
    chat === undefined
      ? HUB_LINES.signedOutApp
      : chat.getSnapshot().isCompanion === true
        ? HUB_LINES.phoneOnlyApp
        : !apps.ready || !chat.takesApps
          ? HUB_LINES.waiting
          : undefined;

  const has = (entry: HubEntry) =>
    entry.kind === "app" ? apps.added(entry.app) : entry.kind === "soul" ? soul.isInUse(entry) : keeps.saved.includes(entry.id);
  // An app from the Hub that runs in a sandbox has no screen to open: once added it only says so.
  const tool = (entry: HubEntry) => entry.kind === "app" && entry.isolate !== undefined;
  const standing = (entry: HubEntry): Standing => (entry.kind === "app" && apps.added(entry.app) ? standingOf(entry, apps.hub) : "ok");
  const updates = (entry: HubEntry) => tool(entry) && has(entry) && standing(entry) === "update";
  const removeLabel = (entry: HubEntry) => (entry.kind === "soul" ? HUB_LINES.stopUsing : entry.kind === "skill" ? HUB_LINES.uninstall : HUB_LINES.remove);
  const canRemove = (entry: HubEntry) => (entry.kind === "soul" ? soul.why === undefined : entry.kind === "skill" ? keeps.can : true);
  const remove = (entry: HubEntry) => {
    if (entry.kind === "app") {
      if (tool(entry)) {
        // a tool app keeps files and saved items: ask once, with the size and the offer to save its files (its permission goes with it: the apps spec, rule 21)
        useRemoval.getState().open({ app: entry.app, title: entry.title });
      } else if (entry.app === "remote") {
        void removeRemote(() => apps.uninstall(entry.app)).then((removed) => said(removed, HUB_LINES.removedNow(entry.title)));
      } else {
        said(apps.uninstall(entry.app), HUB_LINES.removedNow(entry.title));
      }
    } else if (entry.kind === "skill") {
      keeps.toggle(entry.id);
      tell(HUB_LINES.removedSkill(entry.title));
    } else {
      said(soul.goBack(), HUB_LINES.wentBack);
    }
  };
  return {
    soul,
    keeps,
    standing,
    status: (entry) => (entry.kind === "app" && apps.added(entry.app) ? statusOf(entry, apps.hub) : undefined),
    why: addWhy,
    label: (entry) =>
      updates(entry)
        ? HUB_LINES.update
        : has(entry)
          ? removeLabel(entry)
          : entry.kind === "app"
            ? HUB_LINES.add
            : entry.kind === "skill"
              ? HUB_LINES.try
              : HUB_LINES.use,
    has,
    removeLabel,
    canRemove,
    enabled: (entry) =>
      updates(entry)
        ? addWhy === undefined
        : has(entry)
          ? canRemove(entry)
          : entry.kind === "app"
            ? addWhy === undefined
            : entry.kind === "soul"
              ? soul.why === undefined
              : true,
    remove,
    canOpen: (entry) => entry.kind === "app" && entry.isolate === undefined && apps.added(entry.app) && appHref(entry.app) !== undefined,
    open: (entry) => {
      const href = entry.kind === "app" ? appHref(entry.app) : undefined;
      if (href !== undefined) router.push(href);
    },
    press: (entry) => {
      if (entry.kind === "app" && updates(entry)) {
        pressApp(entry, apps);
      } else if (has(entry)) {
        remove(entry);
      } else if (entry.kind === "app") {
        pressApp(entry, apps);
      } else if (entry.kind === "skill") {
        toChat((entry as SkillEntry).asks[0] ?? entry.title);
      } else {
        if (soul.use(entry)) {
          haptic("success");
          tell(HUB_LINES.inUseNow(entry.title));
        } else {
          tell(HUB_LINES.failed, true);
        }
      }
    },
  };
}

export function pressApp(entry: AppPageEntry, apps: ReturnType<typeof useAppsRecord>): void {
  if (entry.pod) {
    // A pod app installs from the Hub page's link: the words go into the composer for the person to send, and the edge reads the link and installs from the signed index it carries.
    installFromHub(entry);
    return;
  }
  if (entry.isolate !== undefined) {
    if (!apps.added(entry.app)) {
      const added = apps.addHub(entry.app, entry.isolate.manifestHash);
      said(added, HUB_LINES.addedNow(entry.title));
      if (added) notePreviewOnce();
    } else if (standingOf(entry, apps.hub) === "update") {
      said(apps.refreshHub(entry.app, entry.isolate.manifestHash), HUB_LINES.updatedNow(entry.title));
    }
    return;
  }
  if (apps.added(entry.app)) {
    const href = appHref(entry.app);
    if (href !== undefined) router.push(href);
    return;
  }
  if (entry.app === "remote") {
    void addRemote(() => apps.add(entry.app)).then((why) => {
      if (why !== undefined) return tell(why, true);
      said(true, HUB_LINES.addedNow(entry.title));
      notePreviewOnce();
    });
    return;
  }
  if (apps.add(entry.app)) {
    haptic("success");
    tell(HUB_LINES.addedNow(entry.title));
    notePreviewOnce();
  } else {
    tell(HUB_LINES.failed, true);
  }
}

/**
 * The one short line the Hub shows after a press whose result the page alone does not say (an app removed, a soul put back): drawn as the frame's toast, which a
 * screen reader reads out as well, so what is seen and what is heard are the same words. A failure is `assertive`: heard at once, as it was before it became a toast.
 */
export function tell(line: string, assertive = false): void {
  useHubNotice.getState().say(line, assertive);
}

/** What a press of a Hub control tells the person: a haptic and the line when it went through, the failure line when it did not. */
export function said(ok: boolean, line: string): void {
  if (ok) {
    haptic("success");
    tell(line);
  } else {
    tell(HUB_LINES.failed, true);
  }
}
