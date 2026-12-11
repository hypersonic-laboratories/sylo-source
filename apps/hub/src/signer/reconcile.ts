// One pass of the signer for one environment: read both `main`s, apply the publish check, build, and, when the live Hub is not what the build makes (or its head runs out within 10
// days), sign the next head and upload the publication in order. Every trigger (the bot's ping, a change of the monorepo's `main`, the daily check) comes here, so there is one
// way to publish. Nothing here knows where a key, a bucket or a repository lives: they are passed in.

import type { SyloCrypto } from "@sylo/crypto";
import type { Built } from "../build.ts";
import { type Checked, checkHead, DAY_MS } from "../head.ts";
import { type CoreKey, type Environment, hex, type SigningKey } from "../keys.ts";
import { signNext } from "../sign.ts";
import { type AssembleInput, type Assembly, assemble, primariesOf } from "./assemble.ts";
import type { Community } from "./community.ts";
import type { Event } from "./log.ts";
import { checkCommunity, type Forge, type History } from "./publish.ts";
import { acquire, admit, nextSeq, readState, type SignerState, writeState } from "./seq.ts";
import { type Bucket, upload } from "./upload.ts";

/** Heads that run out within this many days are signed again, for the same index. */
export const RESIGN_WITHIN_DAYS = 10;

export interface ReconcileInput {
  readonly env: Environment;
  readonly crypto: SyloCrypto;
  readonly keys: readonly CoreKey[];
  readonly now: number;
  /** The key of a generation whose private half this host holds, or nothing. */
  readonly keyOf: (generation: number) => SigningKey | undefined;
  /** The head the Hub serves now: nothing for a 404, a throw for any other failure (the signer does not sign blind). */
  readonly live: () => Promise<Uint8Array | undefined>;
  readonly firstParty: AssembleInput["first"];
  readonly community: Community;
  readonly maintainers: ReadonlySet<number>;
  readonly forge: Forge;
  readonly history: History;
  /** `HUB_COMMUNITY_PRODUCTION=off` for production until the audit before it (SIGNING.md): its index carries no community entry. */
  readonly communityOn: boolean;
  readonly commits: { readonly monorepo: string; readonly community: string };
  readonly stateFile: string;
  readonly lockFile: string;
  readonly bucket: Bucket;
  readonly log: (event: Event) => void;
}

export type Outcome = "signed" | "unchanged" | "refused" | "busy" | "halted";

function publicationOf(built: Built, head: Uint8Array) {
  const bytes = (text: string) => new TextEncoder().encode(text);
  return { indexHash: built.indexHash, index: bytes(built.index), blobs: built.blobs, head };
}

export async function reconcile(input: ReconcileInput): Promise<Outcome> {
  const { env, log } = input;
  const lock = acquire(input.lockFile);
  if (lock === undefined) {
    log({ event: "refused", env, code: "busy" });
    return "busy";
  }
  try {
    return await pass(input);
  } finally {
    lock.release();
  }
}

/** The head the Hub serves now, as a reader would take it: nothing for no head yet, `"halted"` when it cannot be read or is refused. */
async function liveHead(input: ReconcileInput): Promise<{ bytes: Uint8Array; checked: Checked } | undefined | "halted"> {
  const { env, crypto, keys, log } = input;
  let bytes: Uint8Array | undefined;
  try {
    bytes = await input.live();
  } catch {
    log({ event: "halt", env, code: "live-unreachable" });
    return "halted";
  }
  if (bytes === undefined) {
    return undefined;
  }
  const checked = checkHead(crypto, { head: bytes, keys, env, now: input.now, expiryAside: true });
  if (typeof checked === "string") {
    log({ event: "halt", env, code: "live-head-refused" });
    return "halted";
  }
  return { bytes, checked };
}

/** What both `main`s make: the publish check, then the build; each version or entry left out is logged. */
async function assembled(input: ReconcileInput): Promise<Assembly | undefined> {
  const { env, log } = input;
  const community: Community = input.communityOn ? input.community : { entries: [], withdrawn: undefined, problems: [] };
  const checked = await checkCommunity({ entries: community.entries, maintainers: input.maintainers, forge: input.forge, history: input.history });
  for (const each of checked.refused) {
    log({ event: "left-out", env, entry: each.entry, version: each.version, code: "publish-check" });
  }
  for (const _ of checked.unverifiedWithdrawalCommits) {
    log({ event: "refused", env, code: "withdrawal-not-by-maintainer" });
  }
  const assembly = assemble({
    first: input.firstParty,
    accepted: checked.accepted,
    withdrawals: checked.withdrawals,
    primaries: primariesOf(community.entries),
  });
  if ("problems" in assembly) {
    log({ event: "halt", env, code: "build-refused", count: assembly.problems.length });
    return undefined;
  }
  for (const each of assembly.left) {
    log({ event: "left-out", env, entry: each.entry, code: "build-refused" });
  }
  return assembly;
}

async function pass(input: ReconcileInput): Promise<Outcome> {
  const { env, keys, log } = input;
  const live = await liveHead(input);
  if (live === "halted") {
    return "halted";
  }
  const assembly = await assembled(input);
  if (assembly === undefined) {
    return "halted";
  }
  const { built } = assembly;
  const days = live === undefined ? 0 : (live.checked.expires - input.now) / DAY_MS;
  if (live !== undefined && hex(live.checked.index) === built.indexHash && days > RESIGN_WITHIN_DAYS) {
    log({ event: "unchanged", env, seq: live.checked.seq, index: built.indexHash });
    return "unchanged";
  }
  const state = readState(input.stateFile);
  const allowed = admit(state, input.now);
  if (!allowed.ok) {
    log({ event: "refused", env, code: "rate" });
    return "refused";
  }
  const generation = Math.max(0, ...keys.map((each) => each.generation).filter((each) => input.keyOf(each) !== undefined));
  const key = input.keyOf(generation);
  if (key === undefined) {
    log({ event: "halt", env, code: "no-key" });
    return "halted";
  }
  return signAndUpload(input, { built, key, live, state, kept: allowed.kept });
}

async function signAndUpload(
  input: ReconcileInput,
  now: { built: Built; key: SigningKey; live: { bytes: Uint8Array; checked: Checked } | undefined; state: SignerState; kept: number[] },
): Promise<Outcome> {
  const { env, log } = input;
  const { built, live, state } = now;
  let signed: ReturnType<typeof signNext>;
  try {
    signed = signNext({
      env,
      crypto: input.crypto,
      key: now.key,
      keys: input.keys,
      indexHash: built.indexHash,
      seeded: live === undefined ? undefined : { generation: live.checked.generation, seq: live.checked.seq, held: live.bytes },
      recorded: state.seq,
      seq: nextSeq({ recorded: state.seq, live: live?.checked.seq ?? 0 }),
      days: 30,
      now: input.now,
    });
  } catch {
    log({ event: "halt", env, code: "sign-refused" });
    return "halted";
  }
  // The counter is written before the head leaves this process: a head that was signed and lost is a number skipped, never one used twice.
  writeState(input.stateFile, { seq: signed.seq, signed: [...now.kept, input.now] });
  try {
    const wrote = await upload(input.bucket, publicationOf(built, signed.head));
    log({ event: "upload", env, count: wrote });
  } catch {
    log({ event: "halt", env, code: "upload-failed", seq: signed.seq });
    return "halted";
  }
  log({ event: "signed", env, seq: signed.seq, generation: signed.checked.generation, index: built.indexHash, ...input.commits });
  return "signed";
}
