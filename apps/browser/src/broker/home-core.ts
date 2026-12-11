// The crypto core's backup operations for the home (the browser-box spec, rules 171 to 176; the crypto objects spec, rules 231 to 236): a
// backup sealed with the `workspace` scope's public key alone, and a restore key whose secret stays in the core. The broker runs no keyed
// operation itself: every key here lives in the core's instance, behind a handle, until it is dropped.
import type { SyloCrypto } from "@sylo/crypto";

/** The core refused: its code, which a status may carry as `detail` (rule 177). */
export class CoreRefused extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`the core refused: ${code}`);
    this.name = "CoreRefused";
    this.code = code;
  }
}

/** One backup being sealed: its id and header, then each stretch as a segment in order. Each call throws `CoreRefused` on a refusal. */
export interface HomeSealing {
  readonly backup: Uint8Array;
  readonly header: Uint8Array;
  /** A stretch of 1 to 1048576 bytes as the next segment that isn't the last. */
  seal(data: Uint8Array): Uint8Array;
  /** The rest, 0 to 1048576 bytes, as the last segment, marked; the content key goes with it. */
  finish(data: Uint8Array): Uint8Array;
  drop(): void;
}

/** A backup opening as its bytes come: what each segment holds as it opens, and at the end whether they were the whole backup. */
export interface HomeOpening {
  readonly backup: Uint8Array;
  push(bytes: Uint8Array): Uint8Array;
  /** Throws `CoreRefused` unless the bytes pushed were the whole backup. */
  finish(): void;
  drop(): void;
}

/** A restore key (rule 175): its public half, and the opening of the one header your Sylo wrapped to it. */
export interface HomeRestoreKey {
  readonly kem: number;
  readonly pk: Uint8Array;
  open(header: Uint8Array): HomeOpening;
  drop(): void;
}

/** The core's backup operations: the seam the home reaches the core through. */
export interface HomeCore {
  beginBackup(kem: number, pk: Uint8Array): HomeSealing;
  makeRestoreKey(): HomeRestoreKey;
}

function must<T extends object>(result: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): T {
  if (!result.ok) {
    throw new CoreRefused(result.code);
  }
  return result;
}

/** The home's core over an instance of the core. */
export function homeCoreOf(crypto: SyloCrypto): HomeCore {
  return {
    beginBackup: (kem, pk) => {
      const { backupSealer, backup, header } = must(crypto.beginBackup({ kem, pk }));
      return {
        backup,
        header,
        seal: (data) => must(backupSealer.seal(data)).segment,
        finish: (data) => must(backupSealer.finish(data)).segment,
        drop: () => backupSealer.drop(),
      };
    },
    makeRestoreKey: () => {
      const key = crypto.createRestoreKey();
      return {
        kem: key.kem,
        pk: key.pk,
        open: (header) => {
          const { backupOpener, backup } = must(key.openBackup({ header }));
          return {
            backup,
            push: (bytes) => must(backupOpener.push(bytes)).data,
            finish: () => void must(backupOpener.finish()),
            drop: () => backupOpener.drop(),
          };
        },
        drop: () => key.drop(),
      };
    },
  };
}
