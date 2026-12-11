// How a browser's web login (a companion) shows a hand-over that waits on the Vault: the ONE place that decides it (client protocol, rule 915).
// The card (./HandoffCard), the open asks (../../open-asks), the takeover's header (../../browser/takeover/header) and the task's tile all read
// `vaultStep`; none of them works it out again.
//
// The ask is answered on the device the person is using, never handed to another. Nothing asks the person to sign in: the step is a quiet line (the edge's own
// words when they are known), and the edge ends it with the outcome or a plain stop. A payment's hand-over carries `vault` too (rule 915): a run with a
// payment waiting on the person's phone (`pay_waiting`, rule 747), or one that cannot be placed in a run, is never quiet, and its card says the
// person approves it on their phone. A code only the person has is a card too. A `card` or `cvc` request is not a `handoff` and never comes through here.
import { t } from "@lingui/core/macro";
import { useSyncExternalStore } from "react";

export interface VaultStepInput {
  /** The run is in the person's own Chrome (not the cloud's browser). */
  readonly own: boolean;
  /** The computer that Chrome runs on, as the person named it, when known. */
  readonly label: string | undefined;
  /** The site the step is on, when known. */
  readonly site?: string | undefined;
  /**
   * The step is, or may be, a payment waiting on the person's phone (rule 747): the run has an open `pay_waiting`, or it is not known which run this is. A payment
   * asks at every level, so it is never quiet.
   */
  readonly payment?: boolean | undefined;
  /** The words the edge gave for the step (a fixed, plain line); the quiet line is this when it is there. */
  readonly said?: string | undefined;
  /**
   * The sign-in waits on the person to type a code (capability `signin_code_ask`): the site `texted` it to their phone, or every inbox was read and it is `missing`.
   * The one thing only they can give, so it is a card at every level: they type the code in this chat, and your Sylo takes it before any model reads it.
   */
  readonly codeAsk?: "texted" | "missing" | undefined;
}

/**
 * - `signing-in`: quiet, no card, no action: the edge signs in or stops, and says which
 * - `code-here`: the card, no action: the site texted a code to their phone, or no inbox held it; they type it in this chat
 * - `pay-on-phone`: the card at once: a payment waits on the person's phone (rule 747), or it is not known that none does
 */
export type VaultReason = "signing-in" | "code-here" | "pay-on-phone";

export interface VaultStep {
  /** No card, no ask, no badge, no haptic: only the quiet line `text`. */
  readonly quiet: boolean;
  readonly reason: VaultReason;
  /** The card's first line (what the step is); empty while quiet. */
  readonly lead: string;
  /** The card's second line, or, while quiet, the line ("Signing in with your saved login"). */
  readonly text: string;
  /** The card's lead and text as one line (the takeover header's, a screen reader's); while quiet, `text`. */
  readonly line: string;
}

const QUIET_TEXT = () => t`Signing in with your saved login`;
/** What the card says when the person is asked to type a code: in this chat, where your Sylo takes it before any model reads it. */
export const CODE_HERE_TEXT = () => t`If the text came from that site, type the code here and Sylo fills it in.`;
/** The same when no inbox held it: they may not have it. */
export const CODE_MISSING_TEXT = () => t`If you have it, type it here and Sylo fills it in.`;

/** The step's words and whether it stays quiet: pure, from what it is handed. */
export function vaultStep({ own, label, site, payment, said, codeAsk }: VaultStepInput): VaultStep {
  const named = label === undefined || label.trim() === "" ? undefined : label.trim();
  const lead = site ? t`The next step on ${site} uses your Vault.` : t`The next step uses your Vault.`;
  const card = (reason: VaultReason, text: string): VaultStep => ({ quiet: false, reason, lead, text, line: `${lead} ${text}` });
  if (payment === true) {
    return card("pay-on-phone", t`Approve it in Sylo on your phone.`);
  }
  if (codeAsk !== undefined) {
    // A code only the person has (texted to their phone, or in no inbox): on the device they are using.
    const where = site ? site : t`The site`;
    const codeLead =
      codeAsk === "texted"
        ? t`${where} texted a code to your phone.`
        : site === undefined
          ? t`No code from the site came to your inboxes, spam included.`
          : t`No code from ${site} came to your inboxes, spam included.`;
    const text = codeAsk === "texted" ? CODE_HERE_TEXT() : CODE_MISSING_TEXT();
    return { quiet: false, reason: "code-here", lead: codeLead, text, line: `${codeLead} ${text}` };
  }
  const text = said !== undefined && said.trim() !== "" ? said : own && named !== undefined ? t`Signing in with your saved login on ${named}` : QUIET_TEXT();
  return { quiet: true, reason: "signing-in", lead: "", text, line: text };
}

// ── what the app reads: whether this is a browser's web login ──

/** The app's side of the decision, bound once at start (./vault-bind): kept out of this module so it needs no screen, no session and no store. */
export interface VaultSource {
  /** This is a browser's web login (a companion), which holds no key. */
  companion(): boolean;
  /** Read by no step now (no quiet window is counted); kept so the binder stays as it is. */
  now?(): number;
  /** Whether a payment request of this run waits on the person's phone (a companion's `pay_waiting`, rule 747). */
  payWaiting(run: string): boolean;
  /** Read by no step now: whether a device is connected does not change what the device in use says. Kept so the binder stays as it is. */
  noHolder?(run: string): boolean;
  /** Read by no step now, as `noHolder`. */
  hold?(run: string): unknown;
  /** The words the edge gave for this run's step (`label` on the task's update) when it is known; the quiet line. */
  said?(run: string): string | undefined;
  /** Why this run's sign-in waits on the person to type a code (`codeAsk` on the task's update, capability `signin_code_ask`), when it does. */
  codeAsk?(run: string): "texted" | "missing" | undefined;
  /** Calls `listener` when a payment starts or stops waiting. */
  onChange(listener: () => void): () => void;
}

let source: VaultSource | undefined;
let unlevel: (() => void) | undefined;
const listeners = new Set<() => void>();
let version = 0;

/** Binds the app's side (and unbinds with `undefined`). */
export function bindVaultSource(next: VaultSource | undefined): void {
  unlevel?.();
  unlevel = undefined;
  source = next;
  if (next !== undefined) unlevel = next.onChange(changed);
  changed();
}

function changed(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** Calls `listener` when a hand-over's step may have changed. Returns the way to stop. */
export function onVaultChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The request `vaultStepOf` reads: what a hand-over carries. */
export interface VaultRequest {
  readonly id: string;
  /** It waits on the Vault (`HandoffRequest.vault`). */
  readonly vault?: true | undefined;
  readonly site?: { readonly domain: string } | undefined;
  /** The task's run, which says whether a payment waits on it; without it the step may be a payment and is never quiet. */
  readonly run?: string | undefined;
  /** Read by no step now (no quiet window is counted from when a hand-over arrived); kept so the callers stay as they are. */
  readonly at?: number | undefined;
}

/**
 * The step for a hand-over that waits on the Vault, as the app shows it now; `undefined` where this is no such thing (a hand-over that waits on no
 * Vault, a device that holds a key, nothing bound): the caller shows what it always did. This is the call every surface makes.
 */
export function vaultStepOf(request: VaultRequest, facts: { own: boolean; label?: string | undefined } = { own: false }): VaultStep | undefined {
  if (request.vault !== true || source === undefined || !source.companion()) return undefined;
  return vaultStep({
    own: facts.own,
    label: facts.label,
    site: request.site?.domain,
    payment: request.run === undefined || source.payWaiting(request.run),
    said: request.run === undefined ? undefined : source.said?.(request.run),
    codeAsk: request.run === undefined ? undefined : source.codeAsk?.(request.run),
  });
}

/**
 * The quiet line of a task whose open hand-over waits on the Vault, when it is quiet; `undefined` otherwise. This is how the run book's screens (the Tasks
 * button and its sheet, Things, the journal) learn a wait is no wait on the person: they read `waitsOnPerson` (core/browser/tasks.ts), which asks this.
 */
export function quietWaitText(
  task:
    | {
        readonly runId: string;
        readonly ended?: unknown;
        readonly hostId?: string | undefined;
        readonly asks: readonly {
          readonly id: string;
          readonly since: number;
          readonly site?: string | undefined;
          readonly vault?: true | undefined;
          readonly answer?: unknown;
        }[];
      }
    | undefined,
  facts: { readonly own: boolean; readonly label?: string | undefined },
): string | undefined {
  const ask = task?.asks.at(-1);
  if (task === undefined || task.ended !== undefined || ask === undefined || ask.answer !== undefined || ask.vault !== true) return undefined;
  const step = vaultStepOf({ id: ask.id, vault: true, site: ask.site === undefined ? undefined : { domain: ask.site }, at: ask.since, run: task.runId }, facts);
  return step?.quiet === true ? step.text : undefined;
}

/** The same, kept current in a screen: it draws again when the level moves and when this browser's key page changes. */
export function useVaultStep(request: VaultRequest | undefined, facts: { own: boolean; label?: string | undefined } = { own: false }): VaultStep | undefined {
  useSyncExternalStore(
    onVaultChange,
    () => version,
    () => 0,
  );
  return request === undefined ? undefined : vaultStepOf(request, facts);
}
