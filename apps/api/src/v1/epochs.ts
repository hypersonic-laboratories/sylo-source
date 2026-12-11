// A scope's epochs as the newest head lists them: which ones take new envelopes (rule 33), and the epoch an envelope is sealed to (Terms).
import { type RotationEpoch, sameValue, type WritableEpoch, writableEpochs } from "@sylo/protocol/api/rules";
import type { EpochEntry } from "../core.ts";
import type { StoredChain } from "./chains.ts";

/** A chain's newest rotation as rule 201 reads it: each scope's rotation epoch, and when the backend stored the head that lists them. */
export interface Rotated {
  readonly floors: ReadonlyMap<string, number>;
  readonly stored: number;
}

/**
 * The newest rotation of a chain as stored, or undefined for a chain no rotation changed. A rotation with no stored time (none is ever
 * stored so) counts as stored long ago, so an older epoch takes no write.
 */
export function rotatedOf(chain: StoredChain): Rotated | undefined {
  const rotation = chain.trust().rotation;
  if (rotation === null) {
    return undefined;
  }
  return { floors: new Map(rotation.floors.map((floor) => [floor.scope, floor.epoch])), stored: chain.rotatedAt ?? Number.NEGATIVE_INFINITY };
}

function rotationEpoch(rotated: Rotated | undefined, scope: string): RotationEpoch | undefined {
  const epoch = rotated?.floors.get(scope);
  return rotated === undefined || epoch === undefined ? undefined : { epoch, stored: rotated.stored };
}

/** Rules 33 and 201: the writable epochs of `scope` now, each with its entry's key id and KEM, newest first. */
export function writableOf(entries: readonly EpochEntry[], scope: string, now: number, rotated: Rotated | undefined): WritableEpoch[] {
  return writableEpochs(entries, scope, now, rotationEpoch(rotated, scope)).flatMap((epoch) =>
    entries.filter((entry) => entry.scope === scope && entry.epoch === epoch).map(({ kid, kem }) => ({ kid, epoch, kem })),
  );
}

/**
 * The epoch of an envelope (Terms): the epoch of the entry in the newest head whose key id is the envelope's, when that entry is of `scope`,
 * the scope the envelope is stored under. Null for an envelope sealed to an epoch the head no longer lists, or none at all.
 */
export function epochOf(entries: readonly EpochEntry[], scope: string, kid: Uint8Array | null): number | null {
  if (kid === null) {
    return null;
  }
  return entries.find((entry) => entry.scope === scope && sameValue(entry.kid, kid))?.epoch ?? null;
}

/** The entry whose key id is `kid`, in any scope, as `get_epochs` names it (rule 54). */
export function entryOf(entries: readonly EpochEntry[], kid: Uint8Array): EpochEntry | undefined {
  return entries.find((entry) => sameValue(entry.kid, kid));
}
