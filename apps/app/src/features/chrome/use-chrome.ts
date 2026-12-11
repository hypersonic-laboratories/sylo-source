/**
 * Sylo in your Chrome, as a hook the setup step and the Settings card share. It joins what the app already knows (the Mac's apps for "is
 * Chrome here", the chat's hosts and Devices' Chrome links for "is it paired and online") and says the stage (model.ts). It reads nothing
 * from the person's Chrome.
 *
 * "I added it" is the person's own word and lasts until the app closes: a restart asks again, which costs one tap.
 *
 * Dev: `?chrome=none|add|waiting|found|asking|away|connected|elsewhere` stands in for the account and the Mac (`elsewhere`: a Chrome connected on another computer only), so each stage can be looked at (never in a release).
 */
import { useGlobalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";
import { create } from "zustand";

import { useLinkedHosts } from "@/core/chat/use-chat";
import { useDevices } from "@/core/devices/use-devices";
import { refreshHands, useHands } from "@/features/hands/store";
import { useSession } from "@/session/session";

import { type ChromeFacts, type ChromeStage, chromeIsHere, connectedName, elsewhereOf, publishStage, stageOf } from "./model";

const useSaid = create<{ said: boolean; have: boolean }>(() => ({ said: false, have: false }));
/** The person says they added the extension: the page then waits for its code. */
export const saidAdded = (said = true) => useSaid.setState({ said });
/** The person says Chrome is here (a Chrome the Mac's list doesn't know, like Beta): the page goes on to add the extension. */
export const haveChrome = () => useSaid.setState({ have: true });

const LOOKS = ["none", "add", "waiting", "found", "asking", "away", "connected", "elsewhere"] as const;
export type Look = (typeof LOOKS)[number];

/** The sample computer this window stands for, and a Chrome of the account on another one. */
const HERE = "dev-here";
const HOST = { hostId: "chrome-1", platform: "chrome", label: "Studio Mac", machine: HERE } as const;
const OTHER = { hostId: "chrome-2", platform: "chrome", label: "MacBook Air", machine: "dev-other" } as const;
function lookFacts(look: Look): ChromeFacts {
  const none = { hosts: [], links: [] as ChromeFacts["links"], said: false, chromeInstalled: true, machine: HERE };
  switch (look) {
    case "none":
      return { ...none, chromeInstalled: false };
    case "add":
      return none;
    case "waiting":
      return { ...none, said: true };
    case "found":
      // the extension is in this Chrome and has not asked yet
      return { ...none, found: true };
    case "asking":
      return { ...none, found: true };
    case "away":
      return { ...none, hosts: [{ ...HOST, state: "offline" }], links: [{ label: "Studio Mac" }] } as ChromeFacts;
    case "connected":
      return { ...none, hosts: [{ ...HOST, state: "ready" }], links: [{ label: "Studio Mac" }] } as ChromeFacts;
    case "elsewhere":
      // the account's Chrome is connected, on another computer: this one is still to set up
      return { ...none, hosts: [{ ...OTHER, state: "ready" }], links: [{ label: "MacBook Air", id: OTHER.hostId, machine: OTHER.machine }] } as ChromeFacts;
  }
}

export interface ChromeLink {
  readonly stage: ChromeStage;
  /** "Chrome on Work laptop", once there is one. */
  readonly name: string;
  readonly chromeInstalled: boolean | undefined;
  /** Dev only: the stage is pinned by ?chrome=, on sample data. */
  readonly forced: boolean;
  /** Dev only: which look is pinned, so the ask's sheet can be drawn on sample words. */
  readonly look: Look | undefined;
  /** The Mac found the Sylo extension in this Chrome (it is added, and it asks by itself). */
  readonly found: boolean;
  /** This computer can start the extension's ask by itself (its app is linked, so the browser is told the app's name): else Chrome shows a code, typed here. */
  readonly asks: boolean;
  /** The Chrome that is connected (or away) is on this computer, not another of the account's: a stage of connected or away is always this one's. */
  readonly here: boolean;
  /** An online Chrome of the account on another computer, when this one has none: its name, said quietly beside the row's Add. */
  readonly elsewhere: { readonly name: string | undefined } | undefined;
  /** Where the app keeps the extension for adding it by hand (in `~` form), once it has made the folder; undefined for the store route and an app without one. */
  readonly folder: string | undefined;
}

/** How often the Mac is asked whether the extension is in Chrome while the page waits for it: the Mac's version moves for nothing else here. */
const LOOK_EVERY_MS = 2500;

/** While `active`, reads the Mac's state again every few seconds, so an extension added in Chrome shows as added without the person saying so. */
export function useLookForExtension(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refreshHands(), LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [active]);
}

export function useChromeLink(): ChromeLink {
  const handsState = useHands((s) => s.state);
  const hosts = useLinkedHosts(useSession((s) => s.chat));
  const logins = useDevices(useSession((s) => s.devices)).logins;
  const said = useSaid((s) => s.said);
  const have = useSaid((s) => s.have);
  const { chrome: dev } = useGlobalSearchParams<{ chrome?: string }>();
  const link = useMemo(() => {
    const look = __DEV__ ? LOOKS.find((each) => each === dev) : undefined;
    const facts: ChromeFacts = look
      ? lookFacts(look)
      : {
          // the person's word, or the extension seen in Chrome, or the Mac's answer; undefined where the host did not say
          chromeInstalled: have || handsState?.chromeExtension === true ? true : handsState?.chromeInstalled,
          hosts,
          links: logins
            .filter((each) => each.isChrome === true && each.ended === undefined)
            .map((each) => ({ label: each.label, id: each.grant, ...(each.machine === undefined ? {} : { machine: each.machine }) })),
          said,
          ...(handsState?.linked === true && handsState.machine !== undefined ? { machine: handsState.machine } : {}),
          found: handsState?.chromeExtension === true,
        };
    return {
      stage: stageOf(facts),
      name: connectedName(facts),
      chromeInstalled: facts.chromeInstalled,
      forced: look !== undefined,
      look,
      found: facts.found === true,
      // a sample (dev look) stands in for a linked Mac that asks by itself
      asks: look !== undefined || handsState?.linked === true,
      here: chromeIsHere(facts),
      elsewhere: elsewhereOf(facts),
      folder: handsState?.extensionFolder,
    };
  }, [handsState, hosts, logins, said, have, dev]);
  // the stage this page is at, for where a code the extension hands the app is shown (model.ts `routeForCode`)
  useEffect(() => {
    publishStage(link.stage);
    return () => publishStage(undefined);
  }, [link.stage]);
  return link;
}
