/**
 * What a guided-start card's taps do (client protocol, rule 293): four fixed things the device already does, as small functions over ports
 * so each is tested without a screen. Nothing here takes a word from a block: the provider is a constant of the app, the text copied is the
 * app's own export prompt, the apps and sites opened are the app's own list, and Not now sends one fixed frame.
 *
 *   const act = cardActions(DEVICE_PORTS);   // ./device
 *   act.connect();               // opens the device's own connect sheet at Gmail: its sign-in and its choice of what your Sylo may do
 *   await act.copyPrompt();      // EXPORT_PROMPT to the clipboard; `copyPrompt("Muse")` Muse's own, which asks for its memory files
 *   await act.openAssistant();   // the installed one of ChatGPT, Claude, Gemini (else ChatGPT); `openAssistant("Muse")` its site
 *   act.notNow("email");         // `onboarding_answer` skip, once; the holder keeps the card spent until the result
 *
 * None approves, sends or pays for anything (rule 273).
 */
import type { OnboardingStep } from "@sylo/protocol/client/frames";
import type { Href } from "expo-router";

import { ASSISTANT_APPS, type AssistantApp, preferredAssistantApp } from "../../mepedia/assistant-apps";
import { ASSISTANTS, EXPORT_PROMPT, FETCHABLE, type ImportFrom, promptFor } from "../../mepedia/assistants";

/** The provider `Connect("email")` connects: Gmail, the one mailbox this build offers (rule 291 takes `email` alone). */
export const EMAIL_PROVIDER = "gmail";
/** The connect sheet's route, under Settings: the sheet itself is the one Settings → Connectors opens. */
export const CONNECT_SHEET: Href = "/settings/connect-sheet";
/** Settings → Connectors, where a card for an app this build does not list takes the person. */
export const CONNECTORS: Href = "/settings/connectors";
/** Where "See in Mepedia" goes. */
export const MEPEDIA: Href = "/mepedia";

/** What the actions do things with: swapped for fakes in tests. */
export type CardPorts = {
  /** Remembers which provider the next connect sheet is for, in memory (never in the address). */
  intend(provider: string, again?: string): void;
  push(href: Href): void;
  /** True only when the text landed on the clipboard (`writeDeviceClipboard`). */
  copy(text: string): Promise<boolean>;
  installed(): Promise<readonly string[]>;
  openApp(word: AssistantApp): Promise<unknown>;
  openSite(url: string): Promise<unknown>;
  /** Remembers which assistant's site was opened, so a paste that comes back is kept as from it. */
  noteSite(from: ImportFrom): void;
  skip(step: OnboardingStep): boolean;
  /** Tells your Sylo where the person is, as words (`place_set`). */
  tellPlace(text: string): boolean;
  /** Enable location: the whole lookup and send, kept in the holder. */
  locatePlace(): Promise<void>;
  /** Opens the typed field, started from `prefill`. */
  typePlace(prefill: string | undefined): void;
};

/** The assistants the card's row lists, in its order: the three with an app, then Muse, which has a site alone. */
export const OTHER_ASSISTANTS: readonly ImportFrom[] = [...FETCHABLE, "Muse"];

/** The assistant whose app a word is, for the label ("Open ChatGPT"). */
export function assistantNamed(word: AssistantApp): ImportFrom {
  return ASSISTANT_APPS.find((app) => app.word === word)?.from ?? "ChatGPT";
}

/** The assistant the card is for, the one its row shows chosen: the one picked from the row, else the installed one (`app`), else ChatGPT. */
export function chosenAssistant(picked: ImportFrom | undefined, app: AssistantApp): ImportFrom {
  return picked ?? assistantNamed(app);
}

/**
 * What a tap on the row leaves picked. The one already chosen changes nothing, so the installed one stays the card's default (its prompt is the
 * one every assistant answers, and Open finds whichever app is there); any other is picked, and the two taps are then for it.
 */
export function pickAssistant(picked: ImportFrom | undefined, app: AssistantApp, from: ImportFrom): ImportFrom | undefined {
  return from === chosenAssistant(picked, app) ? picked : from;
}

export function cardActions(ports: CardPorts) {
  return {
    /** Opens the connect sheet for Gmail. */
    connect(): void {
      ports.intend(EMAIL_PROVIDER);
      ports.push(CONNECT_SHEET);
    },
    /**
     * Opens the connect sheet for the app a `Connect("<app id>")` card names (rule 291, from 1.191): the app's own sign-in and the person's choice of
     * what your Sylo may do, as Settings → Connectors opens it. `again`: the lapsed account being connected again. The id is the block's, but only
     * ever a key into the app's own table of connectors: the sheet shows nothing of it that the table does not hold, and an id it does not hold
     * opens Settings → Connectors instead.
     */
    connectApp(provider: string, known: boolean, again?: string): void {
      if (!known) {
        ports.push(CONNECTORS);
        return;
      }
      ports.intend(provider, again);
      ports.push(CONNECT_SHEET);
    },
    /** Copies the app's own export prompt: the one every assistant answers, or, for an assistant of the app's own list that has its own, that one. */
    copyPrompt(from?: ImportFrom): Promise<boolean> {
      if (from !== undefined) ports.noteSite(from);
      return ports.copy(from === undefined ? EXPORT_PROMPT : promptFor(from));
    },
    /** Opens `from`'s app, or its site: with none named, the installed one of the list, else ChatGPT. */
    async openAssistant(from?: ImportFrom): Promise<void> {
      if (from === undefined) {
        const app = preferredAssistantApp(await ports.installed().catch(() => []));
        await ports.openApp(app);
        return;
      }
      const app = ASSISTANT_APPS.find((each) => each.from === from);
      if (app !== undefined) {
        await ports.openApp(app.word);
        return;
      }
      const url = ASSISTANTS[from].url;
      if (url !== "") {
        ports.noteSite(from);
        await ports.openSite(url);
      }
    },
    /** Not now for a step: one fixed frame, sent once. */
    notNow(step: OnboardingStep): boolean {
      return ports.skip(step);
    },
    /** The place the person typed, or the phone's geocoder named for them: one `place_set`. */
    setPlace(text: string): boolean {
      return ports.tellPlace(text);
    },
    /** Enable location: the permission, a position, the phone's geocoder and one `place_set`, ending saved or in the typed field with a note. */
    locatePlace(): Promise<void> {
      return ports.locatePlace();
    },
    /** Type it in: opens the typed field. */
    typePlace(prefill: string | undefined): void {
      ports.typePlace(prefill);
    },
    /** Opens Mepedia. */
    seeInMepedia(): void {
      ports.push(MEPEDIA);
    },
  };
}
