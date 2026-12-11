// What a "Your turn" card says under its reason, and whether it offers Take control: apart from the card so each case is tested without a screen.
// The browser it names is the one the task runs in (the person's own Chrome by its computer's name, or the cloud's), "the browser" while its place is not
// known (never Sylo's own browser for a task not known to be in it), and a button is offered only
// where pressing it opens a view: a task in the person's own Chrome met from a browser's web login has none to open (client protocol, rule 766).
import { t } from "@lingui/core/macro";
import type { RunPlace } from "@sylo/protocol/client/frames";
import { placeNamed } from "../../../../core/browser/names";
import type { VaultStep } from "./vault-step";

export interface HandoffNote {
  /**
   * The reason in place of the task's, when the card offers no Take control: a step that waits on the Vault is no browser to take over, so the card
   * never asks for one.
   */
  readonly reason?: string;
  /** The line under the reason. */
  readonly text: string;
  /** Whether Take control is offered. */
  readonly take: boolean;
  /** The browser Take control opens, for its hint. */
  readonly opens: string;
}

export function handoffNote({
  live,
  vault,
  place,
  label,
  name,
}: {
  /** The task's browser is still open. */
  live: boolean;
  /** The step waits on the Vault, which a browser's web login cannot finish: how it is shown (./vault-step.ts, the one place that decides it). */
  vault: VaultStep | undefined;
  /** The browser the task runs in, as its updates said it; undefined while they have not. */
  place: RunPlace | undefined;
  /** The computer the person named that Chrome, when known. */
  label: string | undefined;
  /** What the person calls their Sylo. */
  name: string;
}): HandoffNote {
  const opens = placeNamed(place, name, label);
  if (!live) {
    return { text: t`The browser has closed.`, take: false, opens };
  }
  if (vault !== undefined) {
    // The browser in use finishes it, or says it can't (client protocol, rule 915); the words name no other device.
    return { reason: vault.lead, text: vault.text, take: false, opens };
  }
  return { text: t`You’ll get control of ${opens}. ${name} waits, then goes on.`, take: true, opens };
}
