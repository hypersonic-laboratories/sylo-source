// The hooks the vault's screens and the sign-in card use: the vault on this device for the signed-in session, and the sign-in requests your
// Sylo opens, each as a card's state. The cores keep, seal and send; a screen only calls them and shows the snapshot. What a screen holds of
// a password (shown, or typed in a form) stays in that screen's state and goes when it does.
import { useSyncExternalStore } from "react";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { AppPresence } from "../app-presence.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { ChatStore } from "../chat/store.ts";
import type { ThisDevice } from "../device/this-device.ts";
import { vaultAudit } from "./audit.ts";
import { flushCopyInBackground } from "./background-flush.ts";
import { type ImportOutcome, importPicked } from "./import-file.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes import-platform.native.ts on phones and import-platform.ts on the web.
import { phoneImportPlatform } from "./import-platform";
import { pageCheck } from "./page-check.ts";
import { PodCopy } from "./pod-copy.ts";
import { type SigninCard, SigninCore } from "./signin-core.ts";
import { type ImportOptions, VaultCore, type VaultCoreInput, type VaultSnapshot } from "./vault-core.ts";

export interface VaultInput {
  readonly device: ThisDevice | undefined;
  /** The session's tokens: the backend token reads and writes the vault's records. */
  readonly sessions: SessionTokenSource | undefined;
  /** The app's presence: the vault's copy is written as the app goes to the background. */
  readonly presence?: Pick<AppPresence, "subscribe">;
}

/**
 * The vault on this device for a session: the person's own never-fill sites keep no login, offer none and seal none, whatever a sign-in request names.
 */
export function deviceVault(input: Pick<VaultCoreInput, "keys" | "records" | "target" | "store" | "copy">): VaultCore {
  return new VaultCore({
    ...input,
    audit: vaultAudit,
    pageCheck,
  });
}

/** The vault for the signed-in session, read once it starts; undefined where this build has no backend or nobody is signed in. */
export function vaultCore(h: Hooks, { device, sessions, presence }: VaultInput): VaultCore | undefined {
  const core = h.memo(() => {
    const vault = sessions === undefined ? undefined : device?.vault(() => sessions.backendToken());
    return vault === undefined ? undefined : deviceVault(vault);
  }, [device, sessions]);
  h.effect(() => {
    if (core === undefined) {
      return;
    }
    void core.refresh();
    // what the copy waits to keep is written as the app goes to the background: a system may end it there without another word
    const stop = presence === undefined ? undefined : flushCopyInBackground(core, presence);
    return () => {
      stop?.();
      core.dispose();
    };
  }, [core, presence]);
  return core;
}

export const useVaultCore = (...rest: Rest<typeof vaultCore>): ReturnType<typeof vaultCore> => vaultCore(reactHooks, ...rest);

/** The sign-in requests of the chat, as cards, while both the chat and the vault are up; a companion's chat gets none (rule 599). */
export function signinCore(h: Hooks, chat: ChatStore | undefined, vault: VaultCore | undefined): SigninCore | undefined {
  const core = h.memo(() => {
    if (chat === undefined || vault === undefined) {
      return undefined;
    }
    return new SigninCore({ chat, vault });
  }, [chat, vault]);
  h.effect(() => (core === undefined ? undefined : () => core.dispose()), [core]);
  return core;
}

export const useSigninCore = (...rest: Rest<typeof signinCore>): ReturnType<typeof signinCore> => signinCore(reactHooks, ...rest);

/**
 * The copies of "On its own" logins your Sylo keeps, kept in step with the Vault (./pod-copy.ts, client protocol rule 1092), while both the chat and the vault are up.
 * A companion's chat gets none (it holds no Vault).
 */
export function podCopy(h: Hooks, chat: ChatStore | undefined, vault: VaultCore | undefined): void {
  h.effect(() => {
    if (chat === undefined || vault === undefined) {
      return;
    }
    const copy = new PodCopy({ chat, vault });
    return () => copy.dispose();
  }, [chat, vault]);
}

export const usePodCopy = (...rest: Rest<typeof podCopy>): ReturnType<typeof podCopy> => podCopy(reactHooks, ...rest);

const NOTHING: VaultSnapshot = Object.freeze({ status: "unavailable", logins: [], seeds: [], neverFill: [], presence: "none" });
const NO_CARDS: readonly SigninCard[] = Object.freeze([]);
const NO_CORE = (): (() => void) => () => undefined;

/**
 * What the vault's screens show: `status`, the logins (where each fills, the username, title and allowance, never a password), the
 * authenticators' seeds (where each fills and its labels, never its secret), the person's never-fill sites, and which check this device has.
 * Add with `core.addLogin`, show a password with `core.reveal` (the biometric check first), delete with `core.remove`, and add or remove a
 * never-fill site with `core.addNeverFill` and `core.remove`. A seed: `core.previewSeed(text)` to show what a scanned or typed key says, then
 * `core.addSeed(where, text)`, after which the screen drops `text`; `core.remove(id)` deletes it. An import: `importExport(core)`.
 */
export function useVault(core: VaultCore | undefined): VaultSnapshot {
  const snapshot = () => core?.getSnapshot() ?? NOTHING;
  return useSyncExternalStore(core?.subscribe ?? NO_CORE, snapshot, snapshot);
}

/** Every sign-in card this device holds, in the order their requests opened. */
export function useSigninCards(core: SigninCore | undefined): readonly SigninCard[] {
  const snapshot = () => core?.getSnapshot() ?? NO_CARDS;
  return useSyncExternalStore(core?.subscribe ?? NO_CORE, snapshot, snapshot);
}

/**
 * One sign-in card, re-drawn when it changes: `offers` (the saved logins, the seeds, the allowance prompt, the emailed code, the form,
 * taking over), `phase`, `mail` once the emailed code was asked for, `parts` for a code split over single fields, and after a typed login
 * fills, `keep`. Act with `core.useSaved(requestId, loginId)`, `core.fillSeed(requestId, seedId)`, `core.allowAndUse(requestId, itemId)`, `core.askMail(requestId)`, `core.submit(requestId, typed)`, `core.keep(requestId, yes)` and `core.decline(requestId)`.
 */
export function useSigninCard(core: SigninCore | undefined, requestId: string): SigninCard | undefined {
  const snapshot = () => core?.card(requestId);
  return useSyncExternalStore(core?.subscribe ?? NO_CORE, snapshot, snapshot);
}

/**
 * "Import from another password manager": the system's chooser, then the vault's core given only the picked copy's path, which the crypto
 * core reads, then that copy deleted. The counts come back for the screen to show; nothing of the file does.
 */
export function importExport(core: VaultCore, options?: ImportOptions): Promise<ImportOutcome> {
  return importPicked(core, phoneImportPlatform(), options);
}
