// Obsidian vaults on this Mac, from what the Mac says to what Settings → Connectors shows. A vault is a folder the person chose with the
// Mac's own picker, as a vault, that holds a `.obsidian` folder; the page never names a path of its own. The Mac reads and writes nothing
// here: it adds the vault the person picked (and refuses a folder that holds none), lists the vaults it has and takes a folder away.
import { t } from "@lingui/core/macro";
import type { HandsState } from "@/core/desktop/hands-commands";

import { PC_HERE } from "./here";

export const VAULTS = {
  get group() {
    return t`Obsidian`;
  },
  get add() {
    return t`Add a vault`;
  },
  get addHint() {
    return PC_HERE ? t`Opens your PC’s own picker` : t`Opens your Mac’s own picker`;
  },
  get remove() {
    return t`Remove`;
  },
  get none() {
    return t`Choose the folder that holds your Obsidian notes. Sylo then finds your notes, reads them and adds to them.`;
  },
  get needsDisk() {
    return t`Needs Full Disk Access`;
  },
  get needsDiskNote() {
    return t`Sylo needs Full Disk Access to look inside that folder. The folder is kept, and shows as a vault once you allow Full Disk Access under Computer use.`;
  },
  get elsewhere() {
    return t`Set up from the Sylo app on your Mac`;
  },
  get elsewhereLine() {
    return t`Obsidian notes live on your Mac. Download Sylo for Mac, then add a vault there.`;
  },
  get download() {
    return t`Get Sylo for Mac`;
  },
  get needsSetup() {
    return PC_HERE ? t`Finish setting up this PC first, then add a vault here.` : t`Finish setting up this Mac first, then add a vault here.`;
  },
  get paused() {
    return t`Computer use is paused.`;
  },
};

export type VaultRow = { readonly id: string; readonly title: string; readonly line: string; readonly needsDisk: boolean };

/** The last part of a folder's `~` form: what Obsidian itself calls the vault. */
export function vaultName(folder: string): string {
  const parts = folder.split("/").filter((part) => part !== "" && part !== "~");
  return parts.at(-1) ?? folder;
}

/**
 * The vaults in the Mac's status, in the order it keeps them. A folder the Mac can't look into without Full Disk Access (`vault: null`) is
 * kept in the list, with a line that says so, rather than dropped as "not a vault".
 */
export function vaultRows(state: Pick<HandsState, "folders">): VaultRow[] {
  return state.folders
    .filter((folder) => folder.vault === true || folder.vault === null)
    .map((folder) => {
      const needsDisk = folder.vault === null;
      return { id: folder.folder, title: vaultName(folder.folder), line: needsDisk ? `${folder.folder} · ${VAULTS.needsDisk}` : folder.folder, needsDisk };
    });
}

/** Whether this Mac can take a vault now: linked to the person's Sylo and not paused. */
export function canAdd(state: Pick<HandsState, "linked" | "paused">): boolean {
  return state.linked && !state.paused;
}

/**
 * Whether Connectors says nothing is connected: no account, and no vault on this Mac. A vault is a connection too, so the line goes once one is
 * linked. Only a Mac knows its vaults (`state` is nothing on a phone or in a browser tab, and then the line is about the accounts alone).
 */
export function nothingConnected(noAccounts: boolean, state: Pick<HandsState, "folders"> | null | undefined): boolean {
  return noAccounts && (state === null || state === undefined || vaultRows(state).length === 0);
}
