// What "Remove and lock out" needs of this device (crypto objects spec, rules 330 to 343): core/device/app-device.ts implements it on this
// device's keys, every signature and seal the crypto core's. A rotation is made by a phone's native core alone: the WebAssembly module leaves
// the calls out, so the tests stand in for this interface. This module only names what is asked.

import type { OnLine } from "../people/own-line.ts";

/** What this device's chain and keys say of who can sign a rotation here (rule 340, steps 2 and 3). */
export interface RotationSigners {
  /** The chain commits a recovery signing key (rule 330): the recovery words sign, and are asked for. */
  readonly committed: boolean;
  /** This device's own `biometric` key is in the chain's trusted set (rule 331) and the phone's biometrics open it now. */
  readonly biometric: boolean;
  /** The chain's last head names another device as the home (rule 340, step 3): the rotation is made from that computer. */
  readonly homeElsewhere: boolean;
  /** The last head names a recovery wrap. */
  readonly wrapNamed: boolean;
}

/** What the person chose for a rotation: who signs it, and the words (typed, or new ones made in the same head). */
export interface RotationPlan {
  readonly authority: "biometric" | "words";
  /** The recovery words as typed, already read as words (core/recovery/words.ts). */
  readonly words?: string;
  /** The account's wrap, which typed words must open where the chain commits no key yet (rule 340, step 5). */
  readonly wrap?: Uint8Array;
  /** New words made in the rotation head: under a `biometric` authority alone. */
  readonly newWords?: boolean;
  /**
   * The account's served line, checked, where the build reads one: the rotation is then made with its handoff and the new card (crypto
   * objects spec, rule 357). Left out or empty, the rotation is made as on an account with no line.
   */
  readonly line?: OnLine;
  /**
   * The account has a talk card and this build keeps its talk keys up: the rotation makes the next ones too, kept with the new root key until they
   * are stored (rule 383). They hold up nothing: a rotation that can't make them is made without.
   */
  readonly talk?: true;
}

/**
 * A rotation head made, signed and kept (rule 340, steps 4 to 7): the new root key is sealed on this device beside the old one, and the head
 * and its wrap are kept to post, before anything is sent. Or why there is none: the person dismissed the check (`cancelled`), the key
 * didn't open (`unavailable`, `failed`, `invalidated`), or the crypto core's code.
 */
export type RotationMade =
  | {
      readonly ok: true;
      readonly head: Uint8Array;
      readonly wrap: Uint8Array | undefined;
      readonly words: string | undefined;
      /** On an account that has a line: the handoff, signed by the same trusted signer, and the card of the new identity. */
      readonly handoff?: Uint8Array;
      readonly card?: Uint8Array;
    }
  | { readonly ok: false; readonly code: string };

/** A rotation this device made and hasn't seen through: `made` until the backend is known to hold its head, `stored` from then on. */
export interface PendingRotation {
  readonly head: Uint8Array;
  readonly wrap: Uint8Array | undefined;
  readonly stage: "made" | "stored";
  /** The rotation's handoff and the new card, kept with the new root key: they go with the head in the one request (rule 340, step 7). */
  readonly handoff?: Uint8Array;
  readonly card?: Uint8Array;
  /** The rotation made new recovery words (never the words): if this run of the app loses them before they are shown, they are made again. */
  readonly newWords?: true;
}

export interface RotatingDevice {
  /** Who can sign a rotation here, or why this device signs none now (`keys_moving`, `unavailable`). */
  signers(): RotationSigners | { readonly blocked: string };
  /** Makes, signs and keeps a rotation head after this device's last, after the check the signer needs, which shows `prompt`. Nothing is sent. */
  begin(plan: RotationPlan, prompt: string): Promise<RotationMade>;
  /** The rotation this device keeps and hasn't seen through, if any. */
  pending(): Promise<PendingRotation | undefined>;
  /**
   * The backend's chain holds the kept rotation's head: this device takes the new root key as its own, pins the head, and wipes the old root
   * key and what derived from it (rule 340, step 7). False when nothing was changed: nothing was kept, this device's chain doesn't hold
   * the head, or the phone's store wouldn't take the note the swap begins with. A throw is a swap that stopped part way, which the next
   * open takes up. This device is opened again afterwards, under its new id.
   */
  complete(): Promise<boolean>;
  /** Drops the kept rotation and the new root key it made. Only once this device's verified chain holds another head at its head's place. */
  abandon(): Promise<void>;
}
