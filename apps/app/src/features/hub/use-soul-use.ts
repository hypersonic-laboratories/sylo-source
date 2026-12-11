/**
 * Use on a soul's page (client protocol, rule 840): the device's own act. It sends the personality (the soul's body, exactly) and then the record's soul, with the
 * text it replaced as `before` (none when the person was on the default). Going back sends the `before` text, or the default, and `soulOff`.
 *
 * A soul changes the personality and nothing else: not the name, the look or the memory. Only a full device may do it (rule 836): a browser's companion
 * is told so rather than refused after the tap.
 */
import { useEffect } from "react";

import { useAppsRecord } from "@/apps/record";
import { useSoulSource, useSoulState } from "@/features/sylo/customize/soul/use-soul";
import { useSession } from "@/session/session";

import type { SoulEntry } from "./catalogue";
import { isSoulText, soulEndedByEditHere, soulFits, soulFor, textAfterGoingBack, type WhyUseIsOff, whyUseIsOff } from "./soul-use";

/** How long a personality has to stay unlike the soul's body before the record is told: another device's Use arrives as two messages, a moment apart. */
const SETTLE_MS = 2000;

export type SoulUse = {
  /** Why Use can't be done here, or undefined when it can. */
  readonly why: WhyUseIsOff;
  /** The soul in use, by entry id: it may be one the Hub no longer lists. */
  readonly inUse: string | undefined;
  /** Whether this entry, as the Hub lists it now, is the soul in use. A soul used in an older version is in use by id but not this. */
  isInUse(entry: SoulEntry): boolean;
  /** Whether the soul in use is an older version of this entry (the Hub has a newer body). */
  isOlder(entry: SoulEntry): boolean;
  use(entry: SoulEntry): boolean;
  goBack(): boolean;
};

export function useSoulUse(souls: readonly SoulEntry[]): SoulUse {
  const chat = useSession((s) => s.chat);
  const source = useSoulSource();
  const state = useSoulState(source);
  const apps = useAppsRecord();
  const soul = apps.soul;

  // A personality the person edited here is no longer the soul: the record says so and keeps their text (rule 840). Only this device's own edit, never a text
  // another device brought, and not in a browser, whose change the record refuses (rule 836).
  useEffect(() => {
    // not before the Hub's list is read: with no list, the soul can't be seen
    if (chat === undefined || soul === undefined || souls.length === 0 || !apps.ready || state.status !== "ready" || state.waiting) {
      return;
    }
    // asked again when the wait is over: the connection may have dropped meanwhile, and a soulOff the session kept would be sent after a later sync, over a soul
    // another device used in between
    const endedHere = () => {
      const now = source.getState();
      return (
        now.status === "ready" &&
        !now.waiting &&
        soulEndedByEditHere({
          soul,
          souls,
          text: now.text,
          defaultText: now.defaultText,
          savedHere: source.savedHere(),
          isCompanion: chat.getSnapshot().isCompanion === true,
        })
      );
    };
    if (!endedHere()) {
      return;
    }
    const timer = setTimeout(() => {
      // synced: before the sync has brought the record, `soul` may be older than the one the server holds
      if (chat.takesApps && chat.getSnapshot().isSynced && endedHere()) {
        chat.setApps({ soulOff: true });
      }
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [chat, source, soul, souls, apps.ready, state.status, state.text, state.defaultText, state.waiting]);

  // not before the record has come: a soul already in use would not be known, and the text it replaced would be lost
  const why = whyUseIsOff({
    signedIn: chat !== undefined,
    isCompanion: chat?.getSnapshot().isCompanion === true,
    ready: state.editable && chat?.takesApps === true && apps.ready,
  });
  return {
    why,
    inUse: soul?.entry,
    isInUse: (entry) => soul !== undefined && soul.entry === entry.id && soul.hash === entry.hash,
    isOlder: (entry) => soul !== undefined && soul.entry === entry.id && soul.hash !== entry.hash,
    use: (entry) => {
      if (why !== undefined || chat === undefined) {
        return false;
      }
      const next = soulFor(entry, { text: state.text, edited: state.edited, soul });
      // the record is checked before the personality changes, so a record that could not be sent never leaves the person's own text overwritten
      if (!soulFits(next) || !source.save(entry.body)) {
        return false;
      }
      chat.setApps({ soul: next });
      return true;
    },
    goBack: () => {
      if (why !== undefined || chat === undefined || soul === undefined) {
        return false;
      }
      // A text the person changed since stays theirs: the record is told and nothing is put back (rule 840).
      // (a text that is a listed soul's body is not the person's: another device's Use is arriving)
      if ((isSoulText(soul, state.text) || souls.some((each) => each.body === state.text)) && !source.save(textAfterGoingBack(soul))) {
        return false;
      }
      chat.setApps({ soulOff: true });
      return true;
    },
  };
}
