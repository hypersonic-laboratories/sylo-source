// Whether the sign-in screen offers "Use your own server": a build whose switch lists its environment (release.ts `ownServer`), on a phone or in
// the desktop app's window, on an install with no pin, whose crypto core has the operations a check runs on. A JavaScript update that reaches
// an older binary never offers it, and a browser tab never does.
import type { Environment, SyloCrypto } from "@sylo/crypto";
import { useEffect, useState } from "react";
import { coreSpeaksServer } from "./core.ts";

export interface EntryFacts {
  /** The build's switch (release.ts `ownServer`). */
  readonly switchOn: boolean;
  /** The install can keep a pin: a phone, or the desktop window (core/platform/storage.ts `keepsPin`); a browser tab never. */
  readonly keepsPin: boolean;
  /** The install has a pin already: it changes its server's address or leaves it, from the label under the heading. */
  readonly pinned: boolean;
  readonly environment: Environment;
  /** The platform's crypto opener, asked only once the rest allow it, for the core's version. */
  readonly open: (environment: Environment) => Promise<SyloCrypto>;
}

/** Whether the entry is offered: everything else first, and only then the device's core asked for its version. */
export async function entryOffered(facts: EntryFacts): Promise<boolean> {
  if (!facts.switchOn || !facts.keepsPin || facts.pinned) {
    return false;
  }
  const crypto = await facts.open(facts.environment).catch(() => undefined);
  if (crypto === undefined) {
    return false;
  }
  const speaks = coreSpeaksServer(crypto.coreVersion);
  crypto.dropAll();
  return speaks;
}

/** `entryOffered` for a screen: false until it is known, and false for good if anything in it fails. */
export function useEntryOffered(facts: EntryFacts | undefined): boolean {
  const [offered, setOffered] = useState(false);
  const key = facts === undefined ? "" : `${facts.switchOn}|${facts.keepsPin}|${facts.pinned}|${facts.environment}`;
  useEffect(() => {
    if (facts === undefined) {
      setOffered(false);
      return;
    }
    let live = true;
    void entryOffered(facts).then(
      (answer) => live && setOffered(answer),
      () => live && setOffered(false),
    );
    return () => {
      live = false;
    };
    // `key` is the facts that decide it, by value: the opener is the platform's own and never changes
  }, [key]);
  return offered;
}

/**
 * How the person opened the server screen, in this process: the hidden entry, Change under the pinned label, the sign-in screen's watch of the
 * pinned gate (the stop screen), Leave anyway on the sign-in screen's word that a leave stopped (its confirmation), or Leave under the pinned
 * label in the desktop window, whose web build has no system alert (the leave step). A link, a scheme, a notification or the web build's
 * address carries none, so none of them opens the screen.
 */
export type ServerOpening = "entry" | "change" | "stop" | "leave-anyway" | "leave";

let opening: ServerOpening | undefined;
let given = 0;

/**
 * How long an opening waits for the screen's mount: the navigation that follows it mounts the screen well within it. One not taken by then
 * is dropped, so a control that set it and then didn't navigate leaves nothing a later mount could take.
 */
export const OPENING_WAITS_MS = 5000;

/** Set by those openers just before they navigate to the screen. */
export function openServerScreen(kind: ServerOpening): void {
  opening = kind;
  given += 1;
  const mine = given;
  setTimeout(() => {
    if (given === mine) {
      opening = undefined;
    }
  }, OPENING_WAITS_MS);
}

/**
 * What the screen opens as, taken once at its mount: the opening it was given, when the build offers a server of the person's own and the opening
 * fits the install (the entry only with no pin; Change, the stop screen and the leave step only with one; Leave anyway only with one whose leave
 * stopped on this run for a cause that offers leaving anyway, `leaveAnyway`). Undefined otherwise, and the screen goes to sign-in.
 */
export function takeServerOpening(switchOn: boolean, pinned: boolean, leaveAnyway = false): ServerOpening | undefined {
  const kind = opening;
  opening = undefined;
  if (kind === undefined || !switchOn) {
    return undefined;
  }
  if (kind === "leave-anyway") {
    return pinned && leaveAnyway ? kind : undefined;
  }
  return (kind === "entry") === !pinned ? kind : undefined;
}
